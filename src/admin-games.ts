// Admin: list every game and delete one, with everything that came from it (RULES.md §2.4).
//
// Deleting a game removes: the game and its seats, its game chat, the System messages
// about it, direct chats started from it while it was anonymous, its live state and
// timers (GameRoom), its dice rolls from the site-wide dice stats, and, if it had
// finished, the games played / won / lost it added to each player's stats, and its effect on ratings
// (every rating is worked out again without it).
//
// Also: Recalculate ratings (FR-7), which finds the finishing places of any finished game that doesn't
// have them yet (games from before ratings existed) and works out every rating again.

import { HttpError, json, readBody, requireAdmin, type AuthEnv } from "./auth";
import { recalculateRatings } from "./ratings";

export interface AdminGamesEnv extends AuthEnv {
  GAME: DurableObjectNamespace;
}

/** GET /api/admin/games — every game, newest first. */
async function listGames(env: AdminGamesEnv) {
  const { results } = await env.DB.prepare(
    `SELECT g.id, g.name, g.status, g.created_at, g.started_at, g.finished_at,
            c.name AS creator, w.name AS winner,
            (SELECT json_group_array(p.name) FROM game_players gp JOIN players p ON p.id = gp.player_id
              WHERE gp.game_id = g.id ORDER BY gp.slot) AS players,
            (SELECT COUNT(*) FROM chat_messages m JOIN chat_channels ch ON ch.id = m.channel_id WHERE ch.game_id = g.id) AS messages
     FROM games g JOIN players c ON c.id = g.creator_id LEFT JOIN players w ON w.id = g.winner_id
     ORDER BY g.created_at DESC`,
  ).all<{ id: string; name: string; status: string; created_at: string; started_at: string | null; finished_at: string | null;
    creator: string; winner: string | null; players: string; messages: number }>();
  return json({
    games: results.map((g) => ({
      id: g.id, name: g.name, status: g.status, createdAt: g.created_at, startedAt: g.started_at, finishedAt: g.finished_at,
      creator: g.creator, winner: g.winner, players: JSON.parse(g.players) as string[], messages: g.messages,
    })),
  });
}

type DiceDelta = { faces: [number, number, number][]; rolls: [number, number, number, number, number, string, string, number][] };

/** POST /api/admin/games/:id/delete {confirm: "<game name>"} */
async function deleteGame(env: AdminGamesEnv, id: string, request: Request) {
  const g = await env.DB.prepare("SELECT id, name, status FROM games WHERE id = ?").bind(id).first<{ id: string; name: string; status: string }>();
  if (!g) throw new HttpError(404, "No such game.");
  const body = await readBody(request);
  if (body.confirm !== g.name) throw new HttpError(400, "Confirm with the game's name.");

  // 1. The live game: stop its timers, take back its dice stats, wipe its state.
  //    Safe to repeat: a second call finds nothing and returns no dice.
  const res = await env.GAME.get(env.GAME.idFromName(id)).fetch("https://game/delete", { method: "POST" });
  if (!res.ok) throw new HttpError(502, "Couldn't stop the live game. Nothing was deleted; try again.");
  const dice = (await res.json()) as DiceDelta;

  // 2. Everything in D1, in one batch.
  const db = env.DB;
  await db.batch([
    // Stats: only finished games added to them (result is set when the game ends).
    db.prepare(
      `UPDATE players SET
         games_played = MAX(0, games_played - 1),
         wins   = MAX(0, wins   - (SELECT CASE WHEN gp.result = 'won' THEN 1 ELSE 0 END FROM game_players gp WHERE gp.game_id = ?1 AND gp.player_id = players.id)),
         losses = MAX(0, losses - (SELECT CASE WHEN gp.result = 'won' THEN 0 ELSE 1 END FROM game_players gp WHERE gp.game_id = ?1 AND gp.player_id = players.id))
       WHERE id IN (SELECT player_id FROM game_players WHERE game_id = ?1 AND result IS NOT NULL)`,
    ).bind(id),
    ...dice.faces.map(([sides, face, n]) =>
      db.prepare("UPDATE dice_faces SET count = MAX(0, count - ?) WHERE sides = ? AND face = ?").bind(n, sides, face)),
    ...dice.rolls.map(([sides, a, d, al, dl, ap, dp, n]) =>
      db.prepare(
        `UPDATE dice_rolls SET count = MAX(0, count - ?)
         WHERE sides = ? AND att_dice = ? AND def_dice = ? AND att_lost = ? AND def_lost = ? AND att_pattern = ? AND def_pattern = ?`,
      ).bind(n, sides, a, d, al, dl, ap, dp)),
    // System messages about the game (turn, start, end, round, inactivity notices).
    db.prepare("DELETE FROM chat_messages WHERE game_id = ? AND author_id IS NULL").bind(id),
    // Its game chat and anonymous direct chats; members and messages go with them (ON DELETE CASCADE).
    db.prepare("DELETE FROM chat_channels WHERE game_id = ?").bind(id),
    // The game; its seats go with it (ON DELETE CASCADE).
    db.prepare("DELETE FROM games WHERE id = ?").bind(id),
  ]);
  // A finished game counted toward ratings: work them all out again without it.
  if (g.status === "finished") await recalculateRatings(env);
  return json({ ok: true, deleted: { id: g.id, name: g.name } });
}

/** POST /api/admin/ratings/recalculate — places for finished games that lack them, then every rating again. */
async function recalculate(env: AdminGamesEnv) {
  const { results } = await env.DB.prepare(
    `SELECT DISTINCT g.id FROM games g JOIN game_players gp ON gp.game_id = g.id
      WHERE g.status = 'finished' AND g.winner_id IS NOT NULL AND gp.place IS NULL`,
  ).all<{ id: string }>();
  let found = 0;
  const unknown: string[] = [];
  for (const { id } of results) {
    const res = await env.GAME.get(env.GAME.idFromName(id)).fetch("https://game/places");
    const { places } = res.ok ? ((await res.json()) as { places: Record<string, number> | null }) : { places: null };
    if (!places) { unknown.push(id); continue; }
    await env.DB.batch(Object.entries(places).map(([pid, place]) =>
      env.DB.prepare("UPDATE game_players SET place = ? WHERE game_id = ? AND player_id = ?").bind(place, id, Number(pid))));
    found++;
  }
  const done = await recalculateRatings(env);
  return json({ ok: true, placesFound: found, placesUnknown: unknown, ...done });
}

/** Handles /api/admin/games*. Returns null for other paths. */
export async function handleAdminGames(request: Request, env: AdminGamesEnv): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (!path.startsWith("/api/admin/games") && path !== "/api/admin/ratings/recalculate") return null;
  try {
    const origin = request.headers.get("origin");
    if (origin && origin !== new URL(request.url).origin) throw new HttpError(403, "Cross-site request blocked.");
    await requireAdmin(request, env);
    if (request.method === "GET" && path === "/api/admin/games") return await listGames(env);
    if (request.method === "POST" && path === "/api/admin/ratings/recalculate") return await recalculate(env);
    const m = path.match(/^\/api\/admin\/games\/([a-z0-9]{6,16})\/delete$/);
    if (request.method === "POST" && m) return await deleteGame(env, m[1], request);
    return json({ error: "not found" }, 404);
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error("admin games error", err);
    return json({ error: "Something went wrong." }, 500);
  }
}
