// Who's active (RULES.md §2.5): a player is active if they did something on the site
// (page load, click, key press, a move or a message) within the last N minutes.
// N is a site setting admins change on the admin page (default 15).
// Also the public players list (GET /api/players).

import { currentPlayer, HttpError, json, type AuthEnv } from "./auth";
import { LEADERBOARD_ACTIVE_DAYS, LEADERBOARD_MIN_GAMES } from "./ratings";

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
    `SELECT id, name, last_active_at, games_played, wins, losses, rating, rated_games,
            (SELECT COUNT(*) FROM tournaments t WHERE t.winner_id = players.id) AS trophies FROM players WHERE banned_at IS NULL AND deleted_at IS NULL
     ORDER BY (last_active_at > ?1) DESC, last_active_at DESC, name COLLATE NOCASE`,
  ).bind(since).all<{ id: number; name: string; last_active_at: string | null; games_played: number; wins: number; losses: number; rating: number; rated_games: number; trophies: number }>();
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
      rating: Math.round(p.rating),
      provisional: p.rated_games < LEADERBOARD_MIN_GAMES, // FR-7: shown with a "?"
      trophies: p.trophies, // FR-3: tournaments won
    })),
  });
}

/**
 * GET /api/leaderboard — FR-7: players with at least 5 rated games and one in the last 60 days, best first,
 * each with their last 10 ratings (for the trend). Also where you stand if you're not on it.
 */
async function leaderboard(request: Request, env: AuthEnv) {
  const me = await currentPlayer(request, env);
  if (!me) throw new HttpError(401, "Log in first.");
  const since = new Date(Date.now() - LEADERBOARD_ACTIVE_DAYS * 86_400_000).toISOString();
  const { results } = await env.DB.prepare(
    `SELECT id, name, rating, rated_games, games_played, wins, last_rated_at,
            (SELECT COUNT(*) FROM tournaments t WHERE t.winner_id = players.id) AS trophies FROM players
      WHERE banned_at IS NULL AND deleted_at IS NULL AND rated_games >= ? AND last_rated_at >= ?
      ORDER BY rating DESC, name COLLATE NOCASE`,
  ).bind(LEADERBOARD_MIN_GAMES, since).all<{ id: number; name: string; rating: number; rated_games: number; games_played: number; wins: number; last_rated_at: string; trophies: number }>();
  const ids = results.map((r) => r.id);
  const { results: hist } = ids.length ? await env.DB.prepare(
    `SELECT player_id, after FROM (
       SELECT player_id, after, at, ROW_NUMBER() OVER (PARTITION BY player_id ORDER BY at DESC) AS n
         FROM rating_changes WHERE player_id IN (SELECT value FROM json_each(?))) WHERE n <= 10 ORDER BY at`,
  ).bind(JSON.stringify(ids)).all<{ player_id: number; after: number }>() : { results: [] };
  const history = new Map<number, number[]>();
  for (const h of hist) history.set(h.player_id, [...(history.get(h.player_id) ?? []), Math.round(h.after)]);
  const mine = await env.DB.prepare("SELECT rating, rated_games, last_rated_at FROM players WHERE id = ?").bind(me.id)
    .first<{ rating: number; rated_games: number; last_rated_at: string | null }>();
  return json({
    minGames: LEADERBOARD_MIN_GAMES,
    activeDays: LEADERBOARD_ACTIVE_DAYS,
    players: results.map((p, i) => ({
      rank: i + 1, id: p.id, name: p.name, me: p.id === me.id, rating: Math.round(p.rating),
      ratedGames: p.rated_games, played: p.games_played, won: p.wins, history: history.get(p.id) ?? [], trophies: p.trophies,
    })),
    you: mine ? { rating: Math.round(mine.rating), ratedGames: mine.rated_games, lastRatedAt: mine.last_rated_at } : null,
  });
}

/** Handles /api/players and /api/leaderboard. Returns null for other paths. */
export async function handlePlayers(request: Request, env: AuthEnv): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (path !== "/api/players" && path !== "/api/leaderboard") return null;
  try {
    if (request.method === "GET" && path === "/api/leaderboard") return await leaderboard(request, env);
    if (request.method === "GET") return await listPlayers(request, env);
    return json({ error: "not found" }, 404);
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error("players error", err);
    return json({ error: "Something went wrong." }, 500);
  }
}
