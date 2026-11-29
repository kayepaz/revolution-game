// Who's active (RULES.md §2.5): a player is active if they did something on the site
// (page load, click, key press, a move or a message) within the last N minutes.
// N is a site setting admins change on the admin page (default 15).
// Also the public players list (GET /api/players).

import { currentPlayer, HttpError, json, type AuthEnv } from "./auth";

export const DEFAULT_ACTIVE_MINUTES = 15;
/** Don't rewrite last_active_at more often than this (saves D1 writes). */
const TOUCH_EVERY_MS = 60_000;

// Per database, so tests (each with their own database) don't share it.
const cache = new WeakMap<object, { minutes: number; at: number }>();

/** The active window in minutes (cached for a minute per Worker instance). */
export async function activeMinutes(env: { DB: D1Database }): Promise<number> {
  const cached = cache.get(env.DB);
  if (cached && Date.now() - cached.at < 60_000) return cached.minutes;
  let minutes = DEFAULT_ACTIVE_MINUTES;
  try {
    const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'active_minutes'").first<{ value: string }>();
    if (row && Number(row.value) > 0) minutes = Number(row.value);
  } catch { /* table missing before the migration: use the default */ }
  cache.set(env.DB, { minutes, at: Date.now() });
  return minutes;
}

export function forgetSettingsCache(env: { DB: D1Database }) { cache.delete(env.DB); }

/** The cut-off: players active after this are active now. */
export async function activeSince(env: { DB: D1Database }) {
  return new Date(Date.now() - (await activeMinutes(env)) * 60_000).toISOString();
}

/** Records that the player just did something. */
export async function touch(env: { DB: D1Database }, playerId: number) {
  const now = Date.now();
  await env.DB.prepare("UPDATE players SET last_active_at = ? WHERE id = ? AND (last_active_at IS NULL OR last_active_at < ?)")
    .bind(new Date(now).toISOString(), playerId, new Date(now - TOUCH_EVERY_MS).toISOString())
    .run();
}

/** GET /api/players — everyone (except banned players), for the players page. */
async function listPlayers(request: Request, env: AuthEnv) {
  const me = await currentPlayer(request, env);
  if (!me) throw new HttpError(401, "Log in first.");
  const since = await activeSince(env);
  const { results } = await env.DB.prepare(
    `SELECT id, name, last_active_at, games_played, wins, losses FROM players WHERE banned_at IS NULL
     ORDER BY (last_active_at > ?1) DESC, last_active_at DESC, name COLLATE NOCASE`,
  ).bind(since).all<{ id: number; name: string; last_active_at: string | null; games_played: number; wins: number; losses: number }>();
  return json({
    activeMinutes: await activeMinutes(env),
    players: results.map((p) => ({
      id: p.id,
      name: p.name,
      me: p.id === me.id,
      // Opening this page is itself an action, so you're always active here.
      active: p.id === me.id || (!!p.last_active_at && p.last_active_at > since),
      lastActiveAt: p.last_active_at,
      played: p.games_played,
      won: p.wins,
      lost: p.losses,
    })),
  });
}

/** Handles /api/players. Returns null for other paths. */
export async function handlePlayers(request: Request, env: AuthEnv): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (path !== "/api/players") return null;
  try {
    if (request.method === "GET") return await listPlayers(request, env);
    return json({ error: "not found" }, 404);
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error("players error", err);
    return json({ error: "Something went wrong." }, 500);
  }
}
