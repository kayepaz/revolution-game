// ntfy push alerts (RULES.md §13): ntfy.sh by default, or the player's own ntfy server,
// with an optional access token for servers that need one. Every ntfy message goes through ntfyPublish.

/** A setting the player typed that can't be used; auth.ts turns it into a 400 (or the given status). */
export class NtfyError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export const DEFAULT_NTFY_SERVER = "https://ntfy.sh";

export interface NtfyEnv {
  /** Cloudflare secret: any long random text. Access tokens are encrypted with a key made from it. */
  NTFY_KEY?: string;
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
