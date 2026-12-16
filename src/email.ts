// Outgoing email through Cloudflare Email Service (INFRASTRUCTURE.md → Email setup).

export interface EmailEnv {
  EMAIL: SendEmail;
  /** Set to "1" in .dev.vars to print emails to the console instead of sending them. */
  DEV_LOG_EMAIL?: string;
  /** When present, sends are counted per day against the daily quota (email_days, settings.email_daily_limit). */
  DB?: D1Database;
}

export const FROM = { email: "noreply@revolutiongame.com", name: "Revolution Game" };

export class EmailError extends Error {
  /** True when Cloudflare refused this recipient (e.g. not a verified address on the Free plan). */
  constructor(message: string, readonly recipientRefused: boolean, readonly dailyLimit = false) {
    super(message);
  }
}

const REFUSED_CODES = new Set(["E_RECIPIENT_NOT_ALLOWED", "E_RECIPIENT_PLAN_RESTRICTED", "E_RECIPIENT_SUPPRESSED"]);
const DAILY_LIMIT_CODE = "E_DAILY_LIMIT_EXCEEDED";

/** Cloudflare's daily sending quota for this account, unless an admin set another (admin page). */
export const DEFAULT_EMAIL_DAILY_LIMIT = 200;
/** The last tenth of the day's quota is kept for login codes: alert emails stop there. */
const RESERVE_SHARE = 0.1;

export const utcDay = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);

export async function emailDailyLimit(db: D1Database) {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'email_daily_limit'").first<{ value: string }>();
  const n = Number(row?.value);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_EMAIL_DAILY_LIMIT;
}

export interface EmailDay { day: string; sent: number; skipped: number; refused: number; limitHitAt: string | null; limit: number }

export async function emailsToday(db: D1Database, day = utcDay()): Promise<EmailDay> {
  const [row, limit] = await Promise.all([
    db.prepare("SELECT sent, skipped, refused, limit_hit_at FROM email_days WHERE day = ?").bind(day)
      .first<{ sent: number; skipped: number; refused: number; limit_hit_at: string | null }>(),
    emailDailyLimit(db),
  ]);
  return { day, sent: row?.sent ?? 0, skipped: row?.skipped ?? 0, refused: row?.refused ?? 0, limitHitAt: row?.limit_hit_at ?? null, limit };
}

function bump(db: D1Database, day: string, column: "sent" | "skipped" | "refused") {
  return db.prepare(`INSERT INTO email_days (day, ${column}) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET ${column} = ${column} + 1`).bind(day).run()
    .catch((e) => console.error("email count", e));
}

/**
 * Sends one email. `essential` emails (login and confirmation codes) may use the whole daily quota; others
 * (alerts, admin notices) stop when only the last tenth is left, and are skipped (returns false) rather
 * than failing. Once Cloudflare refuses for the daily quota, the admins are told in their System messages.
 */
export async function sendEmail(env: EmailEnv, to: string, subject: string, text: string, html: string, { essential = false } = {}) {
  if (env.DEV_LOG_EMAIL === "1") {
    console.log(`[dev email] to=${to} subject=${subject}\n${text}`);
    return true;
  }
  const day = utcDay();
  if (env.DB && !essential) {
    const today = await emailsToday(env.DB, day).catch(() => null);
    if (today && (today.limitHitAt || today.sent >= today.limit - Math.ceil(today.limit * RESERVE_SHARE))) {
      console.warn("email skipped: keeping the rest of today's quota for login codes", subject);
      await bump(env.DB, day, "skipped");
      return false;
    }
  }
  try {
    await env.EMAIL.send({ to, from: FROM, subject, text, html });
  } catch (err) {
    const code = (err as { code?: string }).code ?? "";
    console.error("email send failed", code, (err as Error).message);
    if (code === DAILY_LIMIT_CODE && env.DB) await dailyLimitHit(env, day);
    throw new EmailError(code || (err as Error).message, REFUSED_CODES.has(code), code === DAILY_LIMIT_CODE);
  }
  if (env.DB) await bump(env.DB, day, "sent");
  return true;
}

/** The first refusal of the day: record it, and tell the admins in-app (email can't reach them now). */
async function dailyLimitHit(env: EmailEnv, day: string) {
  const db = env.DB!;
  await bump(db, day, "refused");
  const first = await db.prepare("UPDATE email_days SET limit_hit_at = ? WHERE day = ? AND limit_hit_at IS NULL")
    .bind(new Date().toISOString(), day).run().catch(() => null);
  if (first?.meta.changes !== 1 || !("HUB" in env)) return;
  try {
    const { results } = await db.prepare("SELECT id FROM players WHERE is_admin = 1 AND banned_at IS NULL AND deleted_at IS NULL").all<{ id: number }>();
    const { sent } = await emailsToday(db, day);
    const { postSystem } = await import("./chat");
    await postSystem(env as unknown as Parameters<typeof postSystem>[0], [{
      players: results.map((r) => r.id),
      text: `Email limit reached: Cloudflare refused an email after ${sent} were sent today (UTC ${day}). No more login codes or email alerts can go out until 00:00 UTC. See /admin.html`,
    }]);
  } catch (e) {
    console.error("email limit notice", e);
  }
}

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The one-time code email. `intro` is a short plain sentence, e.g. "Here is your login code." */
export function codeEmail(code: string, intro: string) {
  const text = `${intro}\n\n${code}\n\nIt expires in 10 minutes. If you didn't ask for this, you can ignore this email.\n\nRevolution Game\nhttps://revolutiongame.com`;
  const html = `<!doctype html><html><body style="font-family:Georgia,serif;color:#222;max-width:32rem">
<p>${escape(intro)}</p>
<p style="font:700 2rem/1.2 ui-monospace,monospace;letter-spacing:.25em">${code}</p>
<p>It expires in 10 minutes. If you didn't ask for this, you can ignore this email.</p>
<p style="color:#777">Revolution Game · <a href="https://revolutiongame.com">revolutiongame.com</a></p>
</body></html>`;
  return { text, html };
}
