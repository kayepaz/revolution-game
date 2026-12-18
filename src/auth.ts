// Passwordless accounts: sign-up, login by emailed code, sessions, email change,
// and admin rename/ban. Rules: RULES.md §2.

import { activeMinutes, forgetSettingsCache, touch } from "./activity";
import { codeEmail, emailDailyLimit, EmailError, sendEmail, type EmailEnv } from "./email";
import { isLimitError, limitResponse } from "./limits";
import { checkNtfyServer, checkNtfyToken, encryptNtfyToken, NtfyError, NtfyFailure, ntfySend, type NtfyEnv } from "./ntfy";
import { usageReport, type UsageEnv } from "./usage";

export interface AuthEnv extends EmailEnv, UsageEnv, NtfyEnv {
  DB: D1Database;
  /**
   * Cloudflare Turnstile on the sign-up form (RULES.md §2.2). Both are secrets; when the secret key is unset
   * (local dev, tests) the check is skipped. Previews use Cloudflare's always-pass test keys.
   */
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET?: string;
  /** Set by the Worker: takes a newly banned player out of their games and lobbies (§2.4). */
  onBanned?: (playerId: number) => Promise<void>;
  /** Set by the Worker: a player's new name, in every game they've played (§2.4). */
  onRenamed?: (playerId: number, name: string) => Promise<void>;
  /** Set by the Worker: takes a player who is deleting their account out of everything (§2.6). */
  onDeleting?: (playerId: number) => Promise<void>;
}

// ---------------------------------------------------------------- settings

const CODE_TTL_MS = 10 * 60 * 1000; // §2.2: codes last 10 minutes
const MAX_ATTEMPTS = 5; // §2.2: cancelled after 5 wrong tries
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // §2.2: 30 days since last visit
const SESSION_TOUCH_MS = 60 * 60 * 1000; // refresh the expiry at most once an hour
const MAX_CODES_PER_EMAIL_PER_HOUR = 5;
const MAX_CODES_PER_IP_PER_HOUR = 20;
const MAX_ACCOUNTS_PER_IP_PER_DAY = 3; // §2.2: new accounts from one network a day
export const SESSION_COOKIE = "rg_session";
// The cookie itself lives long; the server-side expiry (30 days, sliding) decides.
const COOKIE_MAX_AGE_S = 400 * 24 * 60 * 60;

// ---------------------------------------------------------------- helpers

export class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });

const nowIso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function sha256(text: string) {
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

function randomToken(bytes = 32) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Uniform 6-digit code, 000000–999999, from a CSPRNG (RULES.md §16). */
function randomCode() {
  const limit = Math.floor(0x1_0000_0000 / 1_000_000) * 1_000_000;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf);
  while (buf[0] >= limit);
  return String(buf[0] % 1_000_000).padStart(6, "0");
}

export function sameString(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function readBody(request: Request): Promise<Record<string, unknown>> {
  if (!(request.headers.get("content-type") ?? "").includes("application/json")) {
    throw new HttpError(415, "Send JSON.");
  }
  try {
    const body = await request.json();
    if (body && typeof body === "object" && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch {}
  throw new HttpError(400, "Invalid JSON.");
}

export const str = (v: unknown) => (typeof v === "string" ? v : "");

// ---------------------------------------------------------------- validation (§2.1)

export function checkName(raw: unknown): string {
  const name = str(raw);
  if (name.length < 3 || name.length > 20) throw new HttpError(400, "Names must be 3–20 characters.");
  if (!/^[A-Za-z0-9 _-]+$/.test(name)) {
    throw new HttpError(400, "Names can only use letters, numbers, spaces, - and _.");
  }
  if (name !== name.trim() || name.includes("  ")) {
    throw new HttpError(400, "Names can't start or end with a space, or have two spaces in a row.");
  }
  if (/^player[ _-]*\d+$/i.test(name)) {
    throw new HttpError(400, "Names like \"Player 3\" are reserved for anonymous games.");
  }
  if (/^deleted[ _-]*player/i.test(name)) {
    throw new HttpError(400, "Names starting \"Deleted player\" are reserved for deleted accounts.");
  }
  return name;
}

export function checkEmail(raw: unknown): string {
  const email = str(raw).trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new HttpError(400, "Enter a valid email address.");
  }
  return email;
}

function checkCode(raw: unknown): string {
  const code = str(raw).replace(/\s+/g, "");
  if (!/^\d{6}$/.test(code)) throw new HttpError(400, "The code is 6 digits.");
  return code;
}

// ---------------------------------------------------------------- players and sessions

export interface Player {
  id: number;
  name: string;
  email: string;
  ntfy_topic: string | null;
  /** Own ntfy server (null = ntfy.sh) and its access token, encrypted (src/ntfy.ts). */
  ntfy_server: string | null;
  ntfy_token_enc: string | null;
  /** How the last ntfy alert went (§13): when it last got through, and the last failure. */
  ntfy_last_ok_at: string | null;
  ntfy_last_error: string | null;
  ntfy_last_error_at: string | null;
  is_admin: number;
  banned_at: string | null;
  ban_reason: string | null;
  alert_email_turn: number;
  alert_email_game_start: number;
  alert_email_game_end: number;
  alert_dm: number;
  alert_ntfy_turn: number;
  alert_ntfy_game_start: number;
  alert_ntfy_game_end: number;
  alert_ntfy_dm: number;
  alert_email_inactivity: number;
  alert_ntfy_inactivity: number;
  alert_browser_turn: number;
  alert_browser_game_start: number;
  alert_browser_game_end: number;
  alert_browser_dm: number;
  alert_browser_inactivity: number;
  alert_email_join: number;
  alert_ntfy_join: number;
  alert_browser_join: number;
  alert_quiet_when_active: number;
  inactivity_alert_minutes: number;
  /** FR-24: map colours (§13.3). */
  palette: string;
  patterns: number;
  ntfy_test_at: string | null;
}

/** FR-24: the map colour palettes a player can choose (public/js/board.js has the colours). */
export const PALETTES = ["default", "protanopia", "deuteranopia", "tritanopia", "mono"];

const PLAYER_COLS =
  "p.id, p.name, p.email, p.ntfy_topic, p.ntfy_server, p.ntfy_token_enc, p.ntfy_last_ok_at, p.ntfy_last_error, p.ntfy_last_error_at, p.is_admin, p.banned_at, p.ban_reason, " +
  "p.alert_email_turn, p.alert_email_game_start, p.alert_email_game_end, p.alert_dm, " +
  "p.alert_ntfy_turn, p.alert_ntfy_game_start, p.alert_ntfy_game_end, p.alert_ntfy_dm, p.alert_email_inactivity, p.alert_ntfy_inactivity, " +
  "p.alert_browser_turn, p.alert_browser_game_start, p.alert_browser_game_end, p.alert_browser_dm, p.alert_browser_inactivity, " +
  "p.alert_email_join, p.alert_ntfy_join, p.alert_browser_join, " +
  "p.alert_quiet_when_active, p.inactivity_alert_minutes, p.ntfy_test_at, p.palette, p.patterns";

/**
 * Which alert goes by which method (RULES.md §13): one on/off column per cell of the
 * grid on the preferences page. alert_dm is the direct-message email switch.
 */
export const ALERT_GRID = {
  turn: { email: "alert_email_turn", ntfy: "alert_ntfy_turn", browser: "alert_browser_turn" },
  gameStart: { email: "alert_email_game_start", ntfy: "alert_ntfy_game_start", browser: "alert_browser_game_start" },
  gameEnd: { email: "alert_email_game_end", ntfy: "alert_ntfy_game_end", browser: "alert_browser_game_end" },
  join: { email: "alert_email_join", ntfy: "alert_ntfy_join", browser: "alert_browser_join" },
  dm: { email: "alert_dm", ntfy: "alert_ntfy_dm", browser: "alert_browser_dm" },
  inactivity: { email: "alert_email_inactivity", ntfy: "alert_ntfy_inactivity", browser: "alert_browser_inactivity" },
} as const satisfies Record<string, Record<AlertMethod, keyof Player>>;
export type AlertType = keyof typeof ALERT_GRID;
/** Browser notifications are shown by the site's own pages while one is open (public/js/notify.js). */
export const ALERT_METHODS = ["email", "ntfy", "browser"] as const;
type AlertMethod = (typeof ALERT_METHODS)[number];

export const publicPlayer = (p: Player) => ({
  id: p.id,
  name: p.name,
  email: p.email,
  ntfyTopic: p.ntfy_topic,
  /** "" = ntfy.sh. The access token itself never leaves the server: only whether there is one. */
  ntfyServer: p.ntfy_server ?? "",
  ntfyHasToken: !!p.ntfy_token_enc,
  /** The last ntfy alert failed (and nothing has got through since): when, and why. */
  ntfyProblem: p.ntfy_last_error_at && (!p.ntfy_last_ok_at || p.ntfy_last_error_at > p.ntfy_last_ok_at)
    ? { at: p.ntfy_last_error_at, reason: p.ntfy_last_error } : null,
  isAdmin: p.is_admin === 1,
  emailAlerts: {
    turn: p.alert_email_turn === 1,
    gameStart: p.alert_email_game_start === 1,
    gameEnd: p.alert_email_game_end === 1,
  },
  /** Email and ntfy alert for a new direct message (§13.1). */
  dmAlerts: p.alert_dm === 1,
  /** The whole grid: alerts[type][method] (§13). */
  alerts: Object.fromEntries(Object.entries(ALERT_GRID).map(([type, cols]) =>
    [type, Object.fromEntries(ALERT_METHODS.map((m) => [m, p[cols[m]] === 1]))])) as Record<AlertType, Record<AlertMethod, boolean>>,
  /** No email/ntfy alerts while active on the site (§13). */
  quietWhenActive: p.alert_quiet_when_active === 1,
  /** In-game inactivity alert: minutes before a timeout in your turn, 0 = off (§13). */
  inactivityAlertMinutes: p.inactivity_alert_minutes,
  /** Map colours (§13.3): palette, and patterns and shapes (always on with "mono"). */
  palette: p.palette,
  patterns: p.patterns === 1,
});

function getCookie(request: Request, name: string) {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

function sessionCookie(token: string, maxAgeSeconds: number, secure: boolean) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

const isSecure = (request: Request) => new URL(request.url).protocol === "https:";

/** The logged-in player for this request, or null. Extends the 30-day expiry on use. */
export async function currentPlayer(request: Request, env: AuthEnv): Promise<(Player & { token_hash: string }) | null> {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const tokenHash = await sha256(token);
  const now = nowIso();
  const row = await env.DB.prepare(
    `SELECT ${PLAYER_COLS}, s.token_hash, s.last_seen_at FROM sessions s JOIN players p ON p.id = s.player_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND p.banned_at IS NULL AND p.deleted_at IS NULL`,
  )
    .bind(tokenHash, now)
    .first<Player & { token_hash: string; last_seen_at: string | null }>();
  if (!row) return null;

  if (!row.last_seen_at || Date.parse(row.last_seen_at) < Date.now() - SESSION_TOUCH_MS) {
    await env.DB.prepare("UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?")
      .bind(now, nowIso(SESSION_TTL_MS), tokenHash)
      .run();
  }
  return row;
}

async function requirePlayer(request: Request, env: AuthEnv) {
  const player = await currentPlayer(request, env);
  if (!player) throw new HttpError(401, "Log in first.");
  return player;
}

async function startSession(request: Request, env: AuthEnv, playerId: number) {
  const token = randomToken();
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO sessions (token_hash, player_id, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?)")
      .bind(await sha256(token), playerId, now, now, nowIso(SESSION_TTL_MS)),
    env.DB.prepare("UPDATE players SET last_login_at = ?, login_count = login_count + 1 WHERE id = ?").bind(now, playerId),
    // Tidy up: expired sessions for this player.
    env.DB.prepare("DELETE FROM sessions WHERE player_id = ? AND expires_at <= ?").bind(playerId, now),
  ]);
  return sessionCookie(token, COOKIE_MAX_AGE_S, isSecure(request));
}

// ---------------------------------------------------------------- one-time codes

type Purpose = "signup" | "login" | "change_email" | "delete_account";

interface CodeRow {
  id: string;
  purpose: Purpose;
  email: string;
  name: string | null;
  player_id: number | null;
  code_hash: string;
  attempts: number;
}

async function rateLimit(env: AuthEnv, email: string, ip: string) {
  const since = nowIso(-60 * 60 * 1000);
  const row = await env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM login_codes WHERE email = ? AND created_at > ?) AS by_email,
            (SELECT COUNT(*) FROM login_codes WHERE ip = ? AND created_at > ?) AS by_ip`,
  )
    .bind(email, since, ip, since)
    .first<{ by_email: number; by_ip: number }>();
  if ((row?.by_email ?? 0) >= MAX_CODES_PER_EMAIL_PER_HOUR || (row?.by_ip ?? 0) >= MAX_CODES_PER_IP_PER_HOUR) {
    throw new HttpError(429, "Too many codes requested. Try again in an hour.");
  }
}

/** Creates a code, cancels earlier unused ones in the same context, and emails it. */
async function issueCode(
  request: Request,
  env: AuthEnv,
  opts: { purpose: Purpose; email: string; name?: string; playerId?: number; intro: string },
) {
  const ip = request.headers.get("cf-connecting-ip") ?? "";
  await rateLimit(env, opts.email, ip);

  const id = randomToken(16);
  const code = randomCode();
  const now = nowIso();
  const cancel =
    opts.purpose === "change_email" || opts.purpose === "delete_account"
      ? env.DB.prepare("UPDATE login_codes SET used_at = ? WHERE purpose = ? AND player_id = ? AND used_at IS NULL")
          .bind(now, opts.purpose, opts.playerId!)
      : env.DB.prepare("UPDATE login_codes SET used_at = ? WHERE purpose IN ('signup','login') AND email = ? AND used_at IS NULL")
          .bind(now, opts.email);
  await env.DB.batch([
    cancel,
    env.DB.prepare(
      `INSERT INTO login_codes (id, purpose, email, name, player_id, code_hash, ip, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(id, opts.purpose, opts.email, opts.name ?? null, opts.playerId ?? null, await sha256(`${id}:${code}`), ip, now, nowIso(CODE_TTL_MS)),
    // Tidy up: codes older than a day are no use, even for rate limiting.
    env.DB.prepare("DELETE FROM login_codes WHERE created_at < ?").bind(nowIso(-24 * 60 * 60 * 1000)),
  ]);

  const { text, html } = codeEmail(code, opts.intro);
  try {
    await sendEmail(env, opts.email, `Your Revolution Game code: ${code}`, text, html, { essential: true });
  } catch (err) {
    await env.DB.prepare("UPDATE login_codes SET used_at = ? WHERE id = ?").bind(nowIso(), id).run();
    if (err instanceof EmailError && err.dailyLimit) {
      throw new HttpError(503, `We've sent as many emails as we can today, so we can't send your code right now. Please try again after ${resetTime()}.`);
    }
    if (err instanceof EmailError && err.recipientRefused) {
      throw new HttpError(422, "We couldn't send email to that address. Check it's typed correctly.");
    }
    throw new HttpError(502, "We couldn't send the email. Please try again in a few minutes.");
  }
}

/** Checks a code against the newest live code matching `where`. Spends it on success. */
async function redeemCode(env: AuthEnv, code: string, where: string, ...params: unknown[]): Promise<CodeRow> {
  const row = await env.DB.prepare(
    `SELECT id, purpose, email, name, player_id, code_hash, attempts FROM login_codes
     WHERE ${where} AND used_at IS NULL AND expires_at > ? AND attempts < ?
     ORDER BY created_at DESC LIMIT 1`,
  )
    .bind(...params, nowIso(), MAX_ATTEMPTS)
    .first<CodeRow>();
  if (!row) throw new HttpError(400, "That code has expired or been used. Ask for a new one.");

  if (!sameString(await sha256(`${row.id}:${code}`), row.code_hash)) {
    await env.DB.prepare("UPDATE login_codes SET attempts = attempts + 1 WHERE id = ?").bind(row.id).run();
    const left = MAX_ATTEMPTS - row.attempts - 1;
    throw new HttpError(400, left > 0 ? `Wrong code. ${left} ${left === 1 ? "try" : "tries"} left.` : "Wrong code. Ask for a new one.");
  }

  // Spend it. The used_at check stops the same code being redeemed twice at once.
  const spent = await env.DB.prepare("UPDATE login_codes SET used_at = ? WHERE id = ? AND used_at IS NULL")
    .bind(nowIso(), row.id)
    .run();
  if (spent.meta.changes !== 1) throw new HttpError(400, "That code has already been used.");
  return row;
}

const isUniqueError = (err: unknown, column: string) =>
  /UNIQUE constraint failed/i.test((err as Error).message ?? "") && (err as Error).message.includes(column);

const CHECK_EMAIL = { ok: true, message: "Check your email for a 6-digit code." };

// ---------------------------------------------------------------- route handlers

/**
 * Whether Turnstile is set up: it needs BOTH secrets, the site key for the form to show the check and the
 * secret to verify it. With only one, the form can't show a check the server would demand, so it's off
 * (and the admin page says which one is missing).
 */
export function turnstileStatus(env: Pick<AuthEnv, "TURNSTILE_SITE_KEY" | "TURNSTILE_SECRET">) {
  const key = Boolean(env.TURNSTILE_SITE_KEY?.trim()), secret = Boolean(env.TURNSTILE_SECRET?.trim());
  return key && secret ? "on" : key ? "secret missing" : secret ? "site key missing" : "off";
}

/** §2.2: Cloudflare Turnstile, the "are you a person?" check on the sign-up form. Skipped if not set up. */
async function checkTurnstile(request: Request, env: AuthEnv, token: unknown) {
  const status = turnstileStatus(env);
  if (status !== "on") {
    if (status !== "off") console.error(`Turnstile is half set up (${status}); sign-up runs without the check`);
    return;
  }
  if (!str(token)) throw new HttpError(403, "Please complete the \"are you a person?\" check above the Email me a code button, then try again.");
  const form = new FormData();
  form.append("secret", env.TURNSTILE_SECRET!.trim());
  form.append("response", str(token));
  const ip = request.headers.get("cf-connecting-ip");
  if (ip) form.append("remoteip", ip);
  let ok = false;
  try {
    const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: form });
    const res = (await r.json()) as { success?: boolean; "error-codes"?: string[] };
    ok = res.success === true;
    // Our own mistakes (a wrong secret, say) are logged so they can be found in the Worker's logs.
    if (!ok) console.warn("turnstile refused", JSON.stringify(res["error-codes"] ?? []));
  } catch (err) {
    console.error("turnstile", err);
    throw new HttpError(503, "We couldn't check the sign-up form just now. Please try again in a minute.");
  }
  if (!ok) throw new HttpError(403, "The \"are you a person?\" check didn't go through. Please wait for it to finish (or tick it), then press Email me a code again.");
}

/** §2.2: at most 3 new accounts a day from one network (IP address). */
async function accountsFromIp(env: AuthEnv, ip: string) {
  if (!ip) return;
  const row = await env.DB.prepare(
    // A sign-up code that was used is an account that was made (unused or cancelled ones have used_at set
    // too, so only count codes whose name now belongs to a player).
    "SELECT COUNT(*) AS n FROM login_codes c WHERE c.purpose = 'signup' AND c.ip = ? AND c.created_at > ? AND EXISTS (SELECT 1 FROM players p WHERE p.name = c.name)",
  ).bind(ip, nowIso(-24 * 60 * 60 * 1000)).first<{ n: number }>();
  if ((row?.n ?? 0) >= MAX_ACCOUNTS_PER_IP_PER_DAY) {
    throw new HttpError(429, "Too many new accounts have been made from your network today. Please try again tomorrow.");
  }
}

/**
 * Emails the address(es) in settings.signup_alert_email (admin page) when a new player signs up.
 * Not essential, so it's skipped when the day's email quota is nearly used up (src/email.ts).
 */
async function signupAlert(env: AuthEnv, id: number, name: string, origin: string) {
  try {
    const to = await signupAlertEmails(env);
    if (!to.length) return;
    const total = await env.DB.prepare("SELECT COUNT(*) AS n FROM players WHERE deleted_at IS NULL").first<{ n: number }>();
    const subject = `New Revolution Game player: ${name}`;
    const text = `${name} just signed up (player ${id}). There are now ${total?.n ?? "?"} players.\n\nAdmin page: ${origin}/admin.html`;
    const html = `<!doctype html><html><body style="font-family:Georgia,serif;color:#222;max-width:32rem">
<p><strong>${escapeHtml(name)}</strong> just signed up (player ${id}). There are now ${total?.n ?? "?"} players.</p>
<p><a href="${origin}/admin.html">Admin page</a></p></body></html>`;
    for (const addr of to) await sendEmail(env, addr, subject, text, html);
  } catch (err) {
    console.error("sign-up alert", err);
  }
}

async function signupAlertEmails(env: AuthEnv): Promise<string[]> {
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'signup_alert_email'").first<{ value: string }>();
  return (row?.value ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** When the email quota resets (00:00 UTC), in words. */
function resetTime() {
  const ms = Date.now(), d = new Date(ms);
  const left = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - ms;
  const h = Math.floor(left / 3_600_000), m = Math.ceil((left % 3_600_000) / 60_000);
  return `midnight UTC (in ${h ? `${h} h ` : ""}${m} min)`;
}

/** GET /api/auth/config — what the sign-up form needs (the Turnstile site key, if it's set up). */
function authConfig(env: AuthEnv) {
  return json({ turnstileSiteKey: turnstileStatus(env) === "on" ? env.TURNSTILE_SITE_KEY!.trim() : null });
}

async function signup(request: Request, env: AuthEnv) {
  const body = await readBody(request);
  // §2.2: the person check first, so the form can't be used to probe names or emails by script.
  await checkTurnstile(request, env, body.turnstileToken);
  const name = checkName(body.name);
  const email = checkEmail(body.email);

  const existing = await env.DB.prepare("SELECT id, name FROM players WHERE email = ?").bind(email).first<{ id: number; name: string }>();
  if (existing) {
    // §2.2: don't reveal that the email is registered. Send them a login code instead.
    await issueCode(request, env, {
      purpose: "login",
      email,
      playerId: existing.id,
      intro: `You already have a Revolution Game account, named ${existing.name}. Here is a code to log in.`,
    });
    return json(CHECK_EMAIL);
  }

  const taken = await env.DB.prepare("SELECT 1 FROM players WHERE name = ?").bind(name).first();
  if (taken) throw new HttpError(409, "That name is already taken.");
  await accountsFromIp(env, request.headers.get("cf-connecting-ip") ?? "");

  await issueCode(request, env, { purpose: "signup", email, name, intro: `Here is your code to finish signing up as ${name}.` });
  return json(CHECK_EMAIL);
}

async function login(request: Request, env: AuthEnv) {
  const body = await readBody(request);
  const email = checkEmail(body.email);
  const player = await env.DB.prepare("SELECT id FROM players WHERE email = ?").bind(email).first<{ id: number }>();
  // §2.2: unknown emails get the same answer, and no email.
  if (player) await issueCode(request, env, { purpose: "login", email, playerId: player.id, intro: "Here is your Revolution Game login code." });
  return json(CHECK_EMAIL);
}

/**
 * FR-23: a welcome System message for a new player, pointing to Getting Started (RULES.md §13.1).
 * Written straight to D1: they have no tabs open yet, so there's nothing to push live.
 */
async function welcome(env: AuthEnv, playerId: number, name: string, origin: string) {
  const at = nowIso();
  const body = `Welcome to Revolution Game, ${name}! New to games like this? Getting Started explains how to play: ${origin}/getting-started.html`;
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO chat_channels (kind, owner_id, created_at) VALUES ('system', ?, ?)").bind(playerId, at),
    env.DB.prepare(
      `INSERT OR IGNORE INTO chat_members (channel_id, player_id, joined_at, last_read_id)
       SELECT id, owner_id, ?2, 0 FROM chat_channels WHERE kind = 'system' AND owner_id = ?1`,
    ).bind(playerId, at),
    env.DB.prepare(
      `INSERT INTO chat_messages (channel_id, author_id, body, created_at)
       SELECT id, NULL, ?2, ?3 FROM chat_channels WHERE kind = 'system' AND owner_id = ?1`,
    ).bind(playerId, body, at),
  ]);
}

async function verify(request: Request, env: AuthEnv) {
  const body = await readBody(request);
  const email = checkEmail(body.email);
  const code = checkCode(body.code);
  const row = await redeemCode(env, code, "email = ? AND purpose IN ('signup','login')", email);

  let playerId: number;
  if (row.purpose === "signup") {
    // Checked again here, so requesting many codes before entering any doesn't get round the cap.
    await accountsFromIp(env, request.headers.get("cf-connecting-ip") ?? "");
    try {
      const created = await env.DB.prepare("INSERT INTO players (name, email) VALUES (?, ?) RETURNING id")
        .bind(row.name, row.email)
        .first<{ id: number }>();
      playerId = created!.id;
      await welcome(env, playerId, row.name!, new URL(request.url).origin);
      await signupAlert(env, playerId, row.name!, new URL(request.url).origin); // never fails the sign-up
    } catch (err) {
      if (isUniqueError(err, "name")) throw new HttpError(409, "Someone took that name while you were signing up. Please pick another.");
      if (isUniqueError(err, "email")) throw new HttpError(409, "That email already has an account. Log in instead.");
      throw err;
    }
  } else {
    playerId = row.player_id!;
  }

  const player = await env.DB.prepare(`SELECT ${PLAYER_COLS} FROM players p WHERE p.id = ?`).bind(playerId).first<Player>();
  if (!player) throw new HttpError(400, "That account no longer exists.");
  if (player.banned_at) throw new HttpError(403, `This account is banned${player.ban_reason ? `: ${player.ban_reason}` : "."}`);

  const cookie = await startSession(request, env, player.id);
  return json({ ok: true, player: publicPlayer(player) }, 200, { "set-cookie": cookie });
}

async function logout(request: Request, env: AuthEnv) {
  const token = getCookie(request, SESSION_COOKIE);
  if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
  return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0, isSecure(request)) });
}

async function me(request: Request, env: AuthEnv) {
  const player = await requirePlayer(request, env);
  return json({ player: publicPlayer(player) });
}

// ---------------------------------------------------------------- deleting your account (§2.6)

/** POST /api/me/delete — emails a code to confirm deleting the account. */
async function deleteStart(request: Request, env: AuthEnv) {
  const player = await requirePlayer(request, env);
  await issueCode(request, env, {
    purpose: "delete_account",
    email: player.email,
    playerId: player.id,
    intro: `Here is your code to DELETE ${player.name}'s Revolution Game account. If you didn't ask for this, ignore this email: nothing happens without the code.`,
  });
  return json(CHECK_EMAIL);
}

/**
 * POST /api/me/delete/verify {code} — deletes the account: the player leaves everything (onDeleting), then
 * their private data is erased and the account becomes "Deleted player <id>" everywhere. Can't be undone.
 */
async function deleteVerify(request: Request, env: AuthEnv) {
  const player = await requirePlayer(request, env);
  const code = checkCode((await readBody(request)).code);
  await redeemCode(env, code, "purpose = 'delete_account' AND player_id = ?", player.id);
  await env.onDeleting?.(player.id);
  const name = `Deleted player ${player.id}`;
  const db = env.DB;
  await db.batch([
    // The row stays (games, results and ratings point at it); everything personal goes.
    db.prepare(
      `UPDATE players SET name = ?2, email = ?3, deleted_at = ?4, ntfy_topic = NULL, ntfy_server = NULL, ntfy_token_enc = NULL,
         ntfy_last_ok_at = NULL, ntfy_last_error = NULL, ntfy_last_error_at = NULL, last_login_at = NULL, last_active_at = NULL,
         alert_email_turn = 0, alert_email_game_start = 0, alert_email_game_end = 0, alert_email_join = 0, alert_email_inactivity = 0, alert_dm = 0,
         alert_ntfy_turn = 0, alert_ntfy_game_start = 0, alert_ntfy_game_end = 0, alert_ntfy_join = 0, alert_ntfy_inactivity = 0, alert_ntfy_dm = 0,
         alert_browser_turn = 0, alert_browser_game_start = 0, alert_browser_game_end = 0, alert_browser_join = 0, alert_browser_inactivity = 0,
         alert_browser_dm = 0, is_admin = 0
       WHERE id = ?1`,
    ).bind(player.id, name, `deleted-${player.id}@deleted.invalid`, nowIso()),
    db.prepare("DELETE FROM sessions WHERE player_id = ?").bind(player.id),
    db.prepare("DELETE FROM login_codes WHERE player_id = ? OR email = ?").bind(player.id, player.email),
    db.prepare("DELETE FROM chat_blocks WHERE player_id = ?1 OR blocked_id = ?1").bind(player.id),
    db.prepare("DELETE FROM chat_reads WHERE player_id = ?").bind(player.id),
    // Their messages are removed, as if they'd deleted each one; their System messages go with their channel.
    db.prepare("UPDATE chat_messages SET body = '', deleted_at = ?2, deleted_by = ?1 WHERE author_id = ?1 AND deleted_at IS NULL").bind(player.id, nowIso()),
    db.prepare("DELETE FROM chat_channels WHERE kind = 'system' AND owner_id = ?").bind(player.id),
  ]);
  await env.onRenamed?.(player.id, name);
  return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0, isSecure(request)) });
}

async function changeEmailStart(request: Request, env: AuthEnv) {
  const player = await requirePlayer(request, env);
  const email = checkEmail((await readBody(request)).email);
  if (email === player.email.toLowerCase()) throw new HttpError(400, "That's already your email.");
  const other = await env.DB.prepare("SELECT 1 FROM players WHERE email = ?").bind(email).first();
  if (other) throw new HttpError(409, "That email belongs to another account.");
  await issueCode(request, env, {
    purpose: "change_email",
    email,
    playerId: player.id,
    intro: `Here is your code to change the email for ${player.name}'s Revolution Game account to this address.`,
  });
  return json(CHECK_EMAIL);
}

async function changeEmailVerify(request: Request, env: AuthEnv) {
  const player = await requirePlayer(request, env);
  const code = checkCode((await readBody(request)).code);
  const row = await redeemCode(env, code, "purpose = 'change_email' AND player_id = ?", player.id);
  try {
    await env.DB.prepare("UPDATE players SET email = ? WHERE id = ?").bind(row.email, player.id).run();
  } catch (err) {
    if (isUniqueError(err, "email")) throw new HttpError(409, "That email belongs to another account.");
    throw err;
  }
  return json({ ok: true, player: publicPlayer({ ...player, email: row.email }) });
}

// ---------------------------------------------------------------- preferences (§13)

const NTFY_TEST_GAP_MS = 30 * 1000;

/** ntfy topics: 1–64 letters, digits, - and _. Empty means "no ntfy alerts". */
export function checkNtfyTopic(raw: unknown): string | null {
  const topic = str(raw).trim();
  if (topic === "") return null;
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(topic)) {
    throw new HttpError(400, "ntfy topics can only use letters, numbers, - and _ (up to 64).");
  }
  return topic;
}

async function savePreferences(request: Request, env: AuthEnv) {
  const player = await requirePlayer(request, env);
  const body = await readBody(request);
  const updated = { ...player };

  if ("ntfyTopic" in body) updated.ntfy_topic = checkNtfyTopic(body.ntfyTopic);
  try {
    // Own ntfy server: "" = ntfy.sh. Changing it forgets the saved token (it was for the old server),
    // unless a new one comes with it. ntfyToken: a string saves it, null removes it, missing keeps it.
    if ("ntfyServer" in body) {
      updated.ntfy_server = checkNtfyServer(body.ntfyServer);
      if (updated.ntfy_server !== player.ntfy_server) updated.ntfy_token_enc = null;
    }
    if (body.ntfyToken === null || body.ntfyToken === "") updated.ntfy_token_enc = null;
    else if (body.ntfyToken !== undefined) updated.ntfy_token_enc = await encryptNtfyToken(env, checkNtfyToken(body.ntfyToken));
  } catch (err) {
    if (err instanceof NtfyError) throw new HttpError(err.status, err.message);
    throw err;
  }
  const alerts = body.emailAlerts;
  if (alerts && typeof alerts === "object") {
    const a = alerts as Record<string, unknown>;
    const flag = (v: unknown, current: number) => (typeof v === "boolean" ? (v ? 1 : 0) : current);
    updated.alert_email_turn = flag(a.turn, player.alert_email_turn);
    updated.alert_email_game_start = flag(a.gameStart, player.alert_email_game_start);
    updated.alert_email_game_end = flag(a.gameEnd, player.alert_email_game_end);
  }
  if (typeof body.dmAlerts === "boolean") updated.alert_dm = updated.alert_ntfy_dm = body.dmAlerts ? 1 : 0;
  // The alerts grid: { alerts: { turn: { email: true, ntfy: false }, ... } }. Missing cells stay as they are.
  if (body.alerts && typeof body.alerts === "object") {
    const grid = body.alerts as Record<string, Record<string, unknown>>;
    for (const [type, cols] of Object.entries(ALERT_GRID)) {
      for (const method of ALERT_METHODS) {
        const v = grid[type]?.[method];
        if (typeof v === "boolean") (updated as Record<string, unknown>)[cols[method]] = v ? 1 : 0;
      }
    }
  }
  if (typeof body.quietWhenActive === "boolean") updated.alert_quiet_when_active = body.quietWhenActive ? 1 : 0;
  if ("palette" in body) {
    if (typeof body.palette !== "string" || !PALETTES.includes(body.palette)) throw new HttpError(400, "That colour palette doesn't exist.");
    updated.palette = body.palette;
  }
  if (typeof body.patterns === "boolean") updated.patterns = body.patterns ? 1 : 0;
  if ("inactivityAlertMinutes" in body) {
    const m = Number(body.inactivityAlertMinutes);
    if (!Number.isInteger(m) || m < 0 || m > 60) throw new HttpError(400, "The inactivity alert is 1–60 minutes before.");
    // 0 was the old way of turning it off.
    if (m === 0) updated.alert_email_inactivity = updated.alert_ntfy_inactivity = 0;
    else updated.inactivity_alert_minutes = m;
  }

  // New ntfy settings: an old failure no longer says anything about them.
  if (["ntfy_topic", "ntfy_server", "ntfy_token_enc"].some((k) => k in updated && (updated as Record<string, unknown>)[k] !== (player as unknown as Record<string, unknown>)[k])) {
    updated.ntfy_last_error = null; updated.ntfy_last_error_at = null;
  }
  const cols = ["ntfy_last_error", "ntfy_last_error_at", "ntfy_topic", "ntfy_server", "ntfy_token_enc", "alert_quiet_when_active", "inactivity_alert_minutes", "palette", "patterns",
    ...Object.values(ALERT_GRID).flatMap((c) => ALERT_METHODS.map((m) => c[m]))] as (keyof Player)[];
  await env.DB.prepare(`UPDATE players SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`)
    .bind(...cols.map((c) => updated[c]), player.id)
    .run();
  return json({ ok: true, player: publicPlayer(updated) });
}

/** POST /api/me/active — a page was loaded (§2.5). */
async function markActive(request: Request, env: AuthEnv) {
  const player = await requirePlayer(request, env);
  await touch(env, player.id);
  return json({ ok: true });
}

async function ntfyTest(request: Request, env: AuthEnv) {
  const player = await requirePlayer(request, env);
  if (!player.ntfy_topic) throw new HttpError(400, "Save an ntfy topic first.");
  if (player.ntfy_test_at && Date.parse(player.ntfy_test_at) > Date.now() - NTFY_TEST_GAP_MS) {
    throw new HttpError(429, "Wait half a minute before sending another test.");
  }
  await env.DB.prepare("UPDATE players SET ntfy_test_at = ? WHERE id = ?").bind(nowIso(), player.id).run();

  // The same path as real alerts (retry and all), so the test shows what alerts will do.
  try {
    await ntfySend(env, player,
      { Title: "Revolution Game", Tags: "crossed_swords", Click: "https://revolutiongame.com/preferences.html" },
      `Test alert for ${player.name}. Turn alerts will arrive like this.`);
  } catch (err) {
    if (err instanceof NtfyFailure) throw new HttpError(502, `The test didn't go through: ${err.reason}.`);
    throw err;
  }
  return json({ ok: true, message: "Test sent. Check the ntfy app." });
}

// ---------------------------------------------------------------- admin (§2.4)

export async function requireAdmin(request: Request, env: AuthEnv) {
  const player = await requirePlayer(request, env);
  if (player.is_admin !== 1) throw new HttpError(403, "Admins only.");
  return player;
}

async function adminFind(request: Request, env: AuthEnv) {
  await requireAdmin(request, env);
  const q = new URL(request.url).searchParams.get("q")?.trim() ?? "";
  const { results } = await env.DB.prepare(
    `SELECT id, name, email, is_admin, banned_at, ban_reason, created_at, last_login_at, login_count FROM players
     WHERE name LIKE ?1 OR email LIKE ?1 ORDER BY name LIMIT 50`,
  )
    .bind(`%${q.replace(/[%_]/g, "")}%`)
    .all();
  return json({ players: results });
}

async function adminRename(request: Request, env: AuthEnv, id: number) {
  await requireAdmin(request, env);
  const name = checkName((await readBody(request)).name);
  try {
    const res = await env.DB.prepare("UPDATE players SET name = ? WHERE id = ? AND deleted_at IS NULL").bind(name, id).run();
    if (res.meta.changes !== 1) throw new HttpError(404, "No such player (or the account was deleted).");
  } catch (err) {
    if (isUniqueError(err, "name")) throw new HttpError(409, "That name is already taken.");
    throw err;
  }
  await env.onRenamed?.(id, name); // the new name in every game they've played, too
  return json({ ok: true, id, name });
}

async function adminBan(request: Request, env: AuthEnv, id: number, ban: boolean) {
  const admin = await requireAdmin(request, env);
  if (ban && id === admin.id) throw new HttpError(400, "You can't ban yourself.");
  const reason = ban ? str((await readBody(request)).reason).trim().slice(0, 200) || null : null;
  const res = await env.DB.prepare("UPDATE players SET banned_at = ?, ban_reason = ? WHERE id = ?")
    .bind(ban ? nowIso() : null, reason, id)
    .run();
  if (res.meta.changes !== 1) throw new HttpError(404, "No such player.");
  if (ban) {
    await env.DB.prepare("DELETE FROM sessions WHERE player_id = ?").bind(id).run();
    await env.onBanned?.(id);
  }
  return json({ ok: true, id, banned: ban });
}

/** Cloudflare free-plan usage for the admin page (src/usage.ts). */
async function adminUsage(request: Request, env: AuthEnv) {
  await requireAdmin(request, env);
  const fresh = new URL(request.url).searchParams.get("fresh") === "1";
  return json(await usageReport(env, { fresh }));
}

/**
 * GET/POST /api/admin/settings — site settings: the active window (§2.5), the daily email quota
 * (INFRASTRUCTURE.md → Email limits) and who is emailed about new sign-ups. A POST sets only the fields it has.
 */
async function adminSettings(request: Request, env: AuthEnv) {
  await requireAdmin(request, env);
  const put = (key: string, value: string) =>
    env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(key, value).run();
  if (request.method === "POST") {
    const body = await readBody(request);
    if (body.activeMinutes !== undefined) {
      const m = Number(body.activeMinutes);
      if (!Number.isInteger(m) || m < 1 || m > 1440) throw new HttpError(400, "The active window is 1–1440 minutes.");
      await put("active_minutes", String(m));
      forgetSettingsCache(env);
    }
    if (body.emailDailyLimit !== undefined) {
      const n = Number(body.emailDailyLimit);
      if (!Number.isInteger(n) || n < 1 || n > 1_000_000) throw new HttpError(400, "The daily email limit is a whole number from 1 up.");
      await put("email_daily_limit", String(n));
    }
    if (body.signupAlertEmail !== undefined) {
      const list = str(body.signupAlertEmail).split(",").map((s) => s.trim()).filter(Boolean);
      if (list.length > 5) throw new HttpError(400, "At most 5 addresses for sign-up alerts.");
      await put("signup_alert_email", list.map((e) => checkEmail(e)).join(", "));
    }
  }
  return json({
    activeMinutes: await activeMinutes(env),
    emailDailyLimit: await emailDailyLimit(env.DB),
    signupAlertEmail: (await signupAlertEmails(env)).join(", "),
    turnstile: turnstileStatus(env),
  });
}

// ---------------------------------------------------------------- router

/** Handles /api/auth/*, /api/me* and /api/admin/*. Returns null for other paths. */
export async function handleAuth(request: Request, env: AuthEnv): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (!/^\/api\/(auth|me|admin)(\/|$)/.test(path)) return null;

  try {
    // Block cross-site form posts (CSRF). Browsers always send Origin on POST.
    if (method !== "GET") {
      const origin = request.headers.get("origin");
      if (origin && origin !== url.origin) throw new HttpError(403, "Cross-site request blocked.");
    }

    if (method === "GET" && path === "/api/auth/config") return authConfig(env);
    if (method === "POST" && path === "/api/auth/signup") return await signup(request, env);
    if (method === "POST" && path === "/api/auth/login") return await login(request, env);
    if (method === "POST" && path === "/api/auth/verify") return await verify(request, env);
    if (method === "POST" && path === "/api/auth/logout") return await logout(request, env);
    if (method === "GET" && path === "/api/me") return await me(request, env);
    if (method === "POST" && path === "/api/me/email") return await changeEmailStart(request, env);
    if (method === "POST" && path === "/api/me/email/verify") return await changeEmailVerify(request, env);
    if (method === "POST" && path === "/api/me/delete") return await deleteStart(request, env);
    if (method === "POST" && path === "/api/me/delete/verify") return await deleteVerify(request, env);
    if (method === "POST" && path === "/api/me/preferences") return await savePreferences(request, env);
    if (method === "POST" && path === "/api/me/ntfy/test") return await ntfyTest(request, env);
    if (method === "POST" && path === "/api/me/active") return await markActive(request, env);
    if (path === "/api/admin/settings" && (method === "GET" || method === "POST")) return await adminSettings(request, env);
    if (method === "GET" && path === "/api/admin/players") return await adminFind(request, env);
    if (method === "GET" && path === "/api/admin/usage") return await adminUsage(request, env);

    const m = path.match(/^\/api\/admin\/players\/(\d+)\/(rename|ban|unban)$/);
    if (method === "POST" && m) {
      const id = Number(m[1]);
      if (m[2] === "rename") return await adminRename(request, env, id);
      return await adminBan(request, env, id, m[2] === "ban");
    }

    return json({ error: "not found" }, 404);
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    if (isLimitError(err)) return limitResponse();
    console.error("auth error", err);
    return json({ error: "Something went wrong." }, 500);
  }
}
