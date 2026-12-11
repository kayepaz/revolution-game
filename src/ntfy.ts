// ntfy push alerts (RULES.md §13): ntfy.sh by default, or the player's own ntfy server,
// with an optional access token for servers that need one. Every ntfy message goes through ntfySend (which uses ntfyPublish).

/** A setting the player typed that can't be used; auth.ts turns it into a 400 (or the given status). */
export class NtfyError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export const DEFAULT_NTFY_SERVER = "https://ntfy.sh";

export interface NtfyEnv {
  /** Cloudflare secret: any long random text. Access tokens are encrypted with a key made from it. */
  NTFY_KEY?: string;
  /** Tests only: how long to wait before retrying a failed ntfy message (default 3 s). */
  NTFY_RETRY_MS?: string;
}

/** What a player has saved for ntfy. */
export interface NtfyTarget {
  ntfy_topic: string | null;
  /** null = ntfy.sh */
  ntfy_server: string | null;
  /** The access token, encrypted (see encryptNtfyToken). */
  ntfy_token_enc: string | null;
}

/**
 * The player's own ntfy server: an https:// address on the public internet, like https://ntfy.example.com
 * (a path is allowed, for servers under one). Empty or ntfy.sh means ntfy.sh, stored as null.
 */
export function checkNtfyServer(raw: unknown): string | null {
  const text = (typeof raw === "string" ? raw : "").trim();
  if (text === "") return null;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw new NtfyError("That ntfy server address isn't a web address, e.g. https://ntfy.example.com.");
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:") throw new NtfyError("Your ntfy server needs an https:// address.");
  if (url.username || url.password || url.search || url.hash) {
    throw new NtfyError("Just the server's address, please: no login, ? or # in it. Put an access token in its own box.");
  }
  // It has to be reachable from the internet: no local names or private addresses.
  if (!host.includes(".") || /\.(local|localhost|internal|lan|home|test|invalid)$/.test(host) || isPrivateIp(host)) {
    throw new NtfyError("Your ntfy server has to be reachable from the internet.");
  }
  const address = `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  if (address.length > 200) throw new NtfyError("That ntfy server address is too long.");
  return address === DEFAULT_NTFY_SERVER ? null : address;
}

function isPrivateIp(host: string) {
  if (host.startsWith("[")) return true; // IPv6 literals: almost always local; use a name
  const m = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

/** An ntfy access token: up to 200 visible characters with no spaces (ntfy's own start with tk_). */
export function checkNtfyToken(raw: unknown): string {
  const token = (typeof raw === "string" ? raw : "").trim();
  if (!/^[\x21-\x7e]{1,200}$/.test(token)) throw new NtfyError("That access token doesn't look right: no spaces, up to 200 characters.");
  return token;
}

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function tokenKey(env: NtfyEnv) {
  if (!env.NTFY_KEY || env.NTFY_KEY.length < 32) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`ntfy-token:${env.NTFY_KEY}`));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/** Whether access tokens can be saved (the NTFY_KEY secret is set). */
export const ntfyTokensEnabled = (env: NtfyEnv) => !!env.NTFY_KEY && env.NTFY_KEY.length >= 32;

/** AES-GCM with a fresh IV: "v1.<iv>.<ciphertext>", both base64. */
export async function encryptNtfyToken(env: NtfyEnv, token: string): Promise<string> {
  const key = await tokenKey(env);
  if (!key) throw new NtfyError("Access tokens can't be saved right now. Ask an admin.", 503);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(token)));
  return `v1.${b64(iv)}.${b64(sealed)}`;
}

export async function decryptNtfyToken(env: NtfyEnv, enc: string): Promise<string | null> {
  const key = await tokenKey(env);
  const [v, iv, sealed] = enc.split(".");
  if (!key || v !== "v1" || !iv || !sealed) return null;
  try {
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, key, unb64(sealed)));
  } catch {
    return null;
  }
}

/**
 * Send one ntfy message to the player's topic, on their server, with their token if they saved one.
 * Rejects if the token can't be read, so the caller logs it like any other failed alert.
 */
export async function ntfyPublish(env: NtfyEnv, to: NtfyTarget, headers: Record<string, string>, body: string): Promise<Response> {
  if (!to.ntfy_topic) throw new Error("no ntfy topic");
  const h: Record<string, string> = { ...headers };
  if (to.ntfy_token_enc) {
    const token = await decryptNtfyToken(env, to.ntfy_token_enc);
    if (!token) throw new Error("ntfy access token can't be decrypted (is NTFY_KEY set?)");
    h.Authorization = `Bearer ${token}`;
  }
  // No redirects: the token is only for the server the player named.
  return fetch(`${to.ntfy_server ?? DEFAULT_NTFY_SERVER}/${to.ntfy_topic}`, { method: "POST", headers: h, body, redirect: "manual" });
}

/** Why an ntfy message didn't go through, in words a player understands. status 0 = never reached the server. */
export function ntfyProblem(status: number, hasToken: boolean, server: string | null): string {
  const where = server ?? "ntfy.sh";
  if (status === 0) return `couldn't reach ${where}`;
  // ntfy.sh only gives an account its own allowance on a paid tier: a free account's token is still limited by the
  // sending server's address (ntfy's visitorID), which Cloudflare shares with many sites.
  if (status === 429) {
    return `${where} is limiting messages from Revolution Game's server (too many requests)` +
      (server ? "" : ". A paid ntfy Pro account's access token, or your own ntfy server, avoids this");
  }
  if (status === 401 || status === 403) {
    return hasToken ? `${where} turned down your access token (it can't post to this topic)` : `${where} needs an access token to post to this topic`;
  }
  if (status >= 300 && status < 400) return `${where} redirects somewhere else`;
  if (status >= 500) return `${where} had a problem`;
  return `${where} refused it`;
}

export class NtfyFailure extends Error {
  constructor(readonly status: number, readonly reason: string) { super(`ntfy failed (HTTP ${status}): ${reason}`); }
}

/**
 * Send one ntfy message to a player and keep track of how it went (RULES.md §13):
 * a refused message (any answer but 2xx) is a failure, not a success. Too many requests (429),
 * a server error (5xx) or no answer at all is retried once after a short wait (Retry-After, at most 10 s).
 * The result is saved on the player (shown on their preferences page); a failure also throws, so callers log it.
 */
export async function ntfySend(env: NtfyEnv & { DB: D1Database }, to: NtfyTarget & { id: number },
  headers: Record<string, string>, body: string): Promise<void> {
  const attempt = async (): Promise<{ status: number; retryAfter: number | null; tokenBroken?: boolean }> => {
    try {
      const res = await ntfyPublish(env, to, headers, body);
      const ra = Number(res.headers.get("Retry-After"));
      return { status: res.status, retryAfter: Number.isFinite(ra) && ra > 0 ? ra : null };
    } catch (err) {
      return { status: 0, retryAfter: null, tokenBroken: /decrypt/.test(String(err)) };
    }
  };
  let r = await attempt();
  const ok = (x: typeof r) => x.status >= 200 && x.status < 300;
  if (!ok(r) && !r.tokenBroken && (r.status === 0 || r.status === 429 || r.status >= 500)) {
    const wait = env.NTFY_RETRY_MS !== undefined ? Number(env.NTFY_RETRY_MS) : Math.min((r.retryAfter ?? 3) * 1000, 10_000);
    await new Promise((done) => setTimeout(done, wait));
    r = await attempt();
  }
  const at = new Date().toISOString();
  if (ok(r)) {
    await env.DB.prepare("UPDATE players SET ntfy_last_ok_at = ? WHERE id = ?").bind(at, to.id).run();
    return;
  }
  const reason = r.tokenBroken ? "your access token can't be used right now (ask an admin)" : ntfyProblem(r.status, !!to.ntfy_token_enc, to.ntfy_server);
  const shown = r.status ? `${reason} (HTTP ${r.status})` : reason;
  await env.DB.prepare("UPDATE players SET ntfy_last_error = ?, ntfy_last_error_at = ? WHERE id = ?").bind(shown, at, to.id).run();
  throw new NtfyFailure(r.status, shown);
}
