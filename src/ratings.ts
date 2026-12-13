// Player ratings (FR-7, RULES.md §13.4): pairwise Elo over finished games.
//
// Each finished game with a winner counts as head-to-head results between every pair of its players:
// the winner beat everyone, and a player who went out later beat everyone who went out earlier. Going
// out means being knocked out, resigning, or being removed (or banned): whichever came first.
// A player's K is 40 for their first 10 rated games, then 20, and is shared across their opponents.

export const START_RATING = 1500;
export const LEADERBOARD_MIN_GAMES = 5;
export const LEADERBOARD_ACTIVE_DAYS = 60;
const NEW_PLAYER_GAMES = 10;
const K_NEW = 40;
const K = 20;

export interface RatingsEnv {
  DB: D1Database;
}

interface OutEntry {
  type: string;
  players?: number[];
}

/**
 * Finishing places (1 = winner) from a game's log, oldest entry first. Whoever went out first is last.
 * Returns null if the game has no winner (it isn't rated) or a player's place can't be told.
 */
export function placesFromLog(log: OutEntry[], playerIds: number[], winner: number | null): Map<number, number> | null {
  if (winner === null) return null;
  const outOrder: number[] = [];
  for (const e of log) {
    const who = e.type === "eliminated" || e.type === "resigned" || e.type === "removed" || e.type === "banned" ? e.players?.[0] : undefined;
    if (who !== undefined && who !== winner && !outOrder.includes(who)) outOrder.push(who);
  }
  if (outOrder.length !== playerIds.length - 1 || playerIds.some((id) => id !== winner && !outOrder.includes(id))) return null;
  const places = new Map<number, number>([[winner, 1]]);
  outOrder.forEach((id, i) => places.set(id, playerIds.length - i));
  return places;
}

export interface Rated {
  id: number;
  rating: number;
  /** Rated games played before this one. */
  games: number;
  place: number;
}

/** New ratings after one game: pairwise Elo, K shared across the player's opponents. */
export function rateGame(players: Rated[]): Map<number, number> {
  const out = new Map<number, number>();
  const n = players.length;
  for (const p of players) {
    let score = 0;
    for (const q of players) {
      if (q === p) continue;
      const expected = 1 / (1 + 10 ** ((q.rating - p.rating) / 400));
      score += (p.place < q.place ? 1 : 0) - expected;
    }
    const k = p.games < NEW_PLAYER_GAMES ? K_NEW : K;
    out.set(p.id, p.rating + (n > 1 ? (k / (n - 1)) * score : 0));
  }
  return out;
}

export interface RatingChange {
  before: number;
  after: number;
}

/**
 * Rates one game that has just finished: saves its places, each player's new rating, and the change.
 * `places` from placesFromLog; nothing happens if it's null (no winner).
 */
export async function rateFinishedGame(env: RatingsEnv, gameId: string, places: Map<number, number> | null, at: string) {
  const changes = new Map<number, RatingChange>();
  if (!places) return changes;
  const ids = [...places.keys()];
  const { results } = await env.DB.prepare(
    `SELECT id, rating, rated_games FROM players WHERE id IN (SELECT value FROM json_each(?))`,
  ).bind(JSON.stringify(ids)).all<{ id: number; rating: number; rated_games: number }>();
  const players = results.map((r) => ({ id: r.id, rating: r.rating, games: r.rated_games, place: places.get(r.id)! }));
  const next = rateGame(players);
  const db = env.DB;
  await db.batch([
    ...players.flatMap((p) => [
      db.prepare("UPDATE game_players SET place = ? WHERE game_id = ? AND player_id = ?").bind(p.place, gameId, p.id),
      db.prepare("UPDATE players SET rating = ?, rated_games = rated_games + 1, last_rated_at = ? WHERE id = ?").bind(next.get(p.id)!, at, p.id),
      db.prepare("INSERT OR REPLACE INTO rating_changes (game_id, player_id, before, after, at) VALUES (?, ?, ?, ?, ?)")
        .bind(gameId, p.id, p.rating, next.get(p.id)!, at),
    ]),
  ]);
  for (const p of players) changes.set(p.id, { before: p.rating, after: next.get(p.id)! });
  return changes;
}

/**
 * Works out every rating again from scratch, replaying all rated games in the order they finished
 * (from the places saved for each game). Used after an admin deletes a game, and by "Recalculate ratings".
 */
export async function recalculateRatings(env: RatingsEnv) {
  const { results: rows } = await env.DB.prepare(
    `SELECT g.id AS game_id, g.finished_at AS at, gp.player_id AS player_id, gp.place AS place
       FROM games g JOIN game_players gp ON gp.game_id = g.id
      WHERE g.status = 'finished' AND g.winner_id IS NOT NULL
      ORDER BY g.finished_at, g.id`,
  ).all<{ game_id: string; at: string; player_id: number; place: number | null }>();
  const games = new Map<string, { at: string; seats: { id: number; place: number | null }[] }>();
  for (const r of rows) {
    if (!games.has(r.game_id)) games.set(r.game_id, { at: r.at, seats: [] });
    games.get(r.game_id)!.seats.push({ id: r.player_id, place: r.place });
  }
  const rating = new Map<number, number>(), count = new Map<number, number>(), last = new Map<number, string>();
  const changes: { game: string; id: number; before: number; after: number; at: string }[] = [];
  let skipped = 0;
  for (const [gameId, g] of games) {
    if (g.seats.some((s) => s.place === null)) { skipped++; continue; } // places not known yet
    const players = g.seats.map((s) => ({ id: s.id, rating: rating.get(s.id) ?? START_RATING, games: count.get(s.id) ?? 0, place: s.place! }));
    const next = rateGame(players);
    for (const p of players) {
      changes.push({ game: gameId, id: p.id, before: p.rating, after: next.get(p.id)!, at: g.at });
      rating.set(p.id, next.get(p.id)!);
      count.set(p.id, p.games + 1);
      last.set(p.id, g.at);
    }
  }
  const db = env.DB;
  const stmts = [
    db.prepare("DELETE FROM rating_changes"),
    db.prepare("UPDATE players SET rating = ?, rated_games = 0, last_rated_at = NULL").bind(START_RATING),
    ...[...rating.keys()].map((id) => db.prepare("UPDATE players SET rating = ?, rated_games = ?, last_rated_at = ? WHERE id = ?")
      .bind(rating.get(id)!, count.get(id)!, last.get(id)!, id)),
    ...changes.map((c) => db.prepare("INSERT INTO rating_changes (game_id, player_id, before, after, at) VALUES (?, ?, ?, ?, ?)")
      .bind(c.game, c.id, c.before, c.after, c.at)),
  ];
  // D1 batches run as one transaction; keep each one a reasonable size.
  for (let i = 0; i < stmts.length; i += 500) await db.batch(stmts.slice(i, i + 500));
  return { games: games.size - skipped, skipped, players: rating.size };
}

/** "+18", "−7" or "±0", for a rating change. */
export function signed(delta: number) {
  const d = Math.round(delta);
  return d > 0 ? `+${d}` : d < 0 ? `−${-d}` : "±0";
}
