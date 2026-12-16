// Lobbies: create, list, join, leave, start, cancel (RULES.md §3, §4).
// Lobby data lives in D1. When a game starts, its state moves into its
// GameRoom Durable Object, which is only reached through this Worker.

import { touch } from "./activity";
import { sendAlerts } from "./alerts";
import { postSystem, type ChatEnv } from "./chat";
import { currentPlayer, HttpError, json, readBody, type AuthEnv, type Player } from "./auth";
import { isLimitError, limitResponse } from "./limits";
import { ConfigError, defaultConfig, validateConfig, type GameConfig } from "./config";
import { createInitialState, type LobbyPlayer } from "./engine/setup";
import { LEADERBOARD_MIN_GAMES } from "./ratings";
import { mapById, mapJsonBySlug, mapSummaries } from "./maps";
import { randomId } from "./rng";

export interface LobbyEnv extends AuthEnv {
  GAME: DurableObjectNamespace;
}

const DAY_MS = 24 * 60 * 60 * 1000;
export const LOBBY_LIFETIME_MS = 30 * DAY_MS; // §4.7
const MAX_OPEN_LOBBIES_PER_CREATOR = 10;

const nowIso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
const lobbyCutoff = () => nowIso(-LOBBY_LIFETIME_MS);

export interface GameRow {
  id: string;
  name: string;
  creator_id: number;
  status: "lobby" | "active" | "finished" | "cancelled";
  config_json: string;
  map_id: string | null;
  min_players: number;
  max_players: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  celebrate: number;
  winner_id: number | null;
  /** JSON array of player ids who can act now (kept up to date by the game). */
  waiting_json: string | null;
}

export interface SeatRow {
  game_id: string;
  player_id: number;
  slot: number;
  name: string;
  /** FR-7: the player's current rating, rated games, and how this game changed it (once rated). */
  rating: number;
  rated_games: number;
  before: number | null;
  after: number | null;
}

/** §3: 3–40 characters, spaces tidied, no control characters. Names needn't be unique. */
export function checkGameName(raw: unknown): string {
  const name = (typeof raw === "string" ? raw : "").replace(/\s+/g, " ").trim();
  if (/[\u0000-\u001f\u007f]/.test(name)) throw new HttpError(400, "Game names can't contain control characters.");
  if (name.length < 3 || name.length > 40) throw new HttpError(400, "Give the game a name of 3–40 characters.");
  return name;
}

const isOpenLobby = (g: GameRow) => g.status === "lobby" && !g.started_at && g.created_at > lobbyCutoff();

/** The public description of a game, as one viewer sees it. */
/** FR-3: the tournament a game belongs to (§17.5): shown in the games menu and on the game page. */
export interface GameTournament { id: string; name: string; label: string }

/** Tournament info for games that belong to one, by game id. */
export async function tournamentsFor(env: LobbyEnv, gameIds: string[]): Promise<Map<string, GameTournament>> {
  const out = new Map<string, GameTournament>();
  if (!gameIds.length) return out;
  const { results } = await env.DB.prepare(
    `SELECT s.game_id, t.id, t.name, g.name AS game_name FROM tournament_slots s
       JOIN tournaments t ON t.id = s.tournament_id JOIN games g ON g.id = s.game_id
      WHERE s.game_id IN (SELECT value FROM json_each(?))`,
  ).bind(JSON.stringify(gameIds)).all<{ game_id: string; id: string; name: string; game_name: string }>();
  // The game's name is "<tournament> · <label>".
  for (const r of results) out.set(r.game_id, { id: r.id, name: r.name, label: r.game_name.slice(r.name.length).replace(/^ · /, "") });
  return out;
}

function describe(g: GameRow, seats: SeatRow[], viewer: Player, celebrate = false, tournament: GameTournament | null = null) {
  const config = JSON.parse(g.config_json) as GameConfig;
  const hideNames = config.anonymous && g.status !== "finished";
  const mapId = g.map_id !== null ? Number(g.map_id) : config.map === "random" ? null : config.map;
  const players = seats
    .sort((a, b) => a.slot - b.slot)
    .map((s) => ({
      slot: s.slot,
      name: hideNames ? `Player ${s.slot}` : s.name,
      isMe: s.player_id === viewer.id,
      isCreator: s.player_id === g.creator_id,
      // FR-7: ratings beside names, except in anonymous games until they end (they'd give players away).
      ...(hideNames ? {} : {
        id: s.player_id,
        rating: Math.round(s.rating),
        provisional: s.rated_games < LEADERBOARD_MIN_GAMES,
        change: s.before !== null && s.after !== null ? Math.round(s.after) - Math.round(s.before) : null,
      }),
    }));
  const joined = seats.some((s) => s.player_id === viewer.id);
  const isCreator = g.creator_id === viewer.id;
  const open = isOpenLobby(g);
  const canSpectate = !config.noSpectatorsUntilFinished || g.status === "finished";
  // Whose turn: names follow the same anonymity as the player list.
  const waiting: number[] = g.status === "active" && g.waiting_json ? JSON.parse(g.waiting_json) : [];
  const shown = (pid: number) => { const st = seats.find((x) => x.player_id === pid); return st ? (hideNames ? `Player ${st.slot}` : st.name) : "Someone"; };
  const turn = g.status !== "active" ? null : {
    waitingOn: waiting.map((pid) => ({ name: shown(pid), isMe: pid === viewer.id })),
    label: waiting.includes(viewer.id) ? "Your turn"
      : waiting.length === 1 ? `${shown(waiting[0])}'s turn`
      : waiting.length > 1 ? `${waiting.length} players to play` : "Playing",
  };
  return {
    id: g.id,
    name: g.name,
    status: g.status === "lobby" && g.started_at ? "starting" : g.status,
    map: mapId === null ? { id: null, name: "Random" } : { id: mapId, name: mapById(mapId)?.name ?? "Unknown", slug: mapById(mapId)?.slug },
    config,
    players,
    playerCount: seats.length,
    createdAt: g.created_at,
    startedAt: g.started_at,
    finishedAt: g.finished_at,
    expiresAt: g.status === "lobby" ? new Date(Date.parse(g.created_at) + LOBBY_LIFETIME_MS).toISOString() : null,
    turn,
    tournament,
    you: {
      myTurn: waiting.includes(viewer.id),
      joined,
      isCreator,
      canJoin: open && !joined && seats.length < g.max_players,
      canLeave: open && joined && !isCreator,
      canStart: open && isCreator && seats.length >= g.min_players,
      canCancel: open && isCreator,
      canView: g.status !== "lobby" && (joined || canSpectate),
      // FR-21: this player hasn't seen the celebration of this won game yet.
      celebrate,
    },
  };
}

export async function seatsFor(env: LobbyEnv, gameIds: string[]): Promise<Map<string, SeatRow[]>> {
  const out = new Map<string, SeatRow[]>(gameIds.map((id) => [id, []]));
  if (gameIds.length === 0) return out;
  const { results } = await env.DB.prepare(
    `SELECT gp.game_id, gp.player_id, gp.slot, p.name, p.rating, p.rated_games, rc.before, rc.after
       FROM game_players gp JOIN players p ON p.id = gp.player_id
       LEFT JOIN rating_changes rc ON rc.game_id = gp.game_id AND rc.player_id = gp.player_id
     WHERE gp.game_id IN (SELECT value FROM json_each(?))`,
  )
    .bind(JSON.stringify(gameIds))
    .all<SeatRow>();
  for (const r of results) out.get(r.game_id)?.push(r);
  return out;
}

export async function loadGame(env: LobbyEnv, id: string): Promise<GameRow> {
  const g = await env.DB.prepare("SELECT * FROM games WHERE id = ?").bind(id).first<GameRow>();
  // Expired lobbies count as gone (§4.7), even before the daily clean-up deletes them.
  if (!g || g.status === "cancelled" || (g.status === "lobby" && !g.started_at && g.created_at <= lobbyCutoff())) {
    throw new HttpError(404, "That game doesn't exist, or its lobby has expired.");
  }
  return g;
}

async function requirePlayer(request: Request, env: LobbyEnv) {
  const p = await currentPlayer(request, env);
  if (!p) throw new HttpError(401, "Log in first.");
  return p;
}

const stub = (env: LobbyEnv, gameId: string) => env.GAME.get(env.GAME.idFromName(gameId));

// ---------------------------------------------------------------- start (§4.1)

/** Starts a full or early-started lobby. Safe to call twice: only one caller wins. */
export async function startGame(env: LobbyEnv, gameId: string) {
  const claimed = await env.DB.prepare(
    "UPDATE games SET started_at = ? WHERE id = ? AND status = 'lobby' AND started_at IS NULL",
  )
    .bind(nowIso(), gameId)
    .run();
  if (claimed.meta.changes !== 1) return; // someone else is starting it

  try {
    const g = (await env.DB.prepare("SELECT * FROM games WHERE id = ?").bind(gameId).first<GameRow>())!;
    const seats = (await seatsFor(env, [gameId])).get(gameId)!;
    const lobby: LobbyPlayer[] = seats.map((s) => ({ id: s.player_id, slot: s.slot, name: s.name }));
    const state = createInitialState(gameId, JSON.parse(g.config_json), lobby, new Date(), g.name);

    const res = await stub(env, gameId).fetch("https://game/init", { method: "POST", body: JSON.stringify(state) });
    const out = (await res.json()) as { mapId: number };
    // 409 = already initialised by an earlier attempt; its map wins.
    if (!res.ok && res.status !== 409) throw new Error(`GameRoom init failed: HTTP ${res.status}`);

    await env.DB.prepare("UPDATE games SET status = 'active', map_id = ? WHERE id = ?").bind(String(out.mapId), gameId).run();
  } catch (err) {
    await env.DB.prepare("UPDATE games SET started_at = NULL WHERE id = ? AND status = 'lobby'").bind(gameId).run();
    throw err;
  }
}

// ---------------------------------------------------------------- handlers

async function listGames(request: Request, env: LobbyEnv) {
  const me = await requirePlayer(request, env);
  const view = new URL(request.url).searchParams.get("view") ?? "mine";
  let rows: GameRow[];
  if (view === "open") {
    ({ results: rows } = await env.DB.prepare(
      `SELECT g.* FROM games g WHERE g.status = 'lobby' AND g.started_at IS NULL AND g.created_at > ?
       AND (SELECT COUNT(*) FROM game_players gp WHERE gp.game_id = g.id) < g.max_players
       AND NOT EXISTS (SELECT 1 FROM game_players gp WHERE gp.game_id = g.id AND gp.player_id = ?)
       ORDER BY g.created_at DESC LIMIT 100`,
    )
      .bind(lobbyCutoff(), me.id)
      .all<GameRow>());
  } else if (view === "mine" || view === "all") {
    // FR-26: the games page's filters. who: your games (view=mine) or every game (view=all);
    // when: current (lobbies and running games), finished, or all; tournament: one tournament's games.
    const q = new URL(request.url).searchParams;
    const when = q.get("when") ?? "all";
    if (!["current", "finished", "all"].includes(when)) throw new HttpError(400, "when must be current, finished or all.");
    const tournament = q.get("tournament") || null;
    const statuses = when === "current" ? "g.status = 'active' OR (g.status = 'lobby' AND g.created_at > ?2)"
      : when === "finished" ? "g.status = 'finished' AND ?2 IS NOT NULL"
      : "g.status IN ('active', 'finished') OR (g.status = 'lobby' AND g.created_at > ?2)";
    ({ results: rows } = await env.DB.prepare(
      `SELECT g.* FROM games g
       WHERE (${statuses})
         AND (?3 = 'all' OR EXISTS (SELECT 1 FROM game_players gp WHERE gp.game_id = g.id AND gp.player_id = ?1))
         AND (?4 IS NULL OR EXISTS (SELECT 1 FROM tournament_slots s WHERE s.game_id = g.id AND s.tournament_id = ?4))
       ORDER BY CASE g.status WHEN 'active' THEN 0 WHEN 'lobby' THEN 1 ELSE 2 END,
                CASE WHEN g.status = 'finished' THEN g.finished_at END DESC, COALESCE(g.started_at, g.created_at) DESC
       LIMIT 100`,
    )
      .bind(me.id, lobbyCutoff(), view, tournament)
      .all<GameRow>());
  } else {
    throw new HttpError(400, "view must be open, mine or all.");
  }
  const seats = await seatsFor(env, rows.map((g) => g.id));
  const tours = await tournamentsFor(env, rows.map((g) => g.id));
  return json({ games: rows.map((g) => describe(g, seats.get(g.id)!, me, false, tours.get(g.id) ?? null)) });
}

async function createGame(request: Request, env: LobbyEnv) {
  const me = await requirePlayer(request, env);
  const body = await readBody(request);
  const name = checkGameName(body.name);
  let config: GameConfig;
  try {
    config = validateConfig(body);
  } catch (err) {
    if (err instanceof ConfigError) throw new HttpError(400, err.message);
    throw err;
  }

  const open = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM games WHERE creator_id = ? AND status = 'lobby' AND started_at IS NULL AND created_at > ?",
  )
    .bind(me.id, lobbyCutoff())
    .first<{ n: number }>();
  if ((open?.n ?? 0) >= MAX_OPEN_LOBBIES_PER_CREATOR) {
    throw new HttpError(429, `You already have ${MAX_OPEN_LOBBIES_PER_CREATOR} open lobbies. Start or cancel one first.`);
  }

  const id = randomId();
  await env.DB.batch([
    env.DB.prepare("INSERT INTO games (id, name, creator_id, config_json, min_players, max_players, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, name, me.id, JSON.stringify(config), config.minPlayers, config.maxPlayers, nowIso()),
    // §4.1: the creator joins automatically, in slot 1.
    env.DB.prepare("INSERT INTO game_players (game_id, player_id, slot) VALUES (?, ?, 1)").bind(id, me.id),
  ]);
  const g = await loadGame(env, id);
  return json({ ok: true, game: describe(g, (await seatsFor(env, [id])).get(id)!, me) }, 201);
}

async function getGame(request: Request, env: LobbyEnv, id: string) {
  const me = await requirePlayer(request, env);
  const g = await loadGame(env, id);
  // FR-21: games won before celebrations existed have celebrate = 0 (migration 0015).
  const won = g.status === "finished" && g.winner_id !== null && g.celebrate !== 0;
  const seen = won && (await env.DB.prepare("SELECT 1 FROM game_celebrations WHERE game_id = ? AND player_id = ?").bind(id, me.id).first()) !== null;
  const tour = (await tournamentsFor(env, [id])).get(id) ?? null;
  return json({ game: describe(g, (await seatsFor(env, [id])).get(id)!, me, won && !seen, tour) });
}

/** FR-21: this player has seen the celebration of a won game, so it doesn't play again on its own. */
async function celebrated(request: Request, env: LobbyEnv, id: string) {
  const me = await requirePlayer(request, env);
  const g = await loadGame(env, id);
  if (g.status !== "finished" || g.winner_id === null) throw new HttpError(409, "That game hasn't been won.");
  await env.DB.prepare("INSERT OR IGNORE INTO game_celebrations (game_id, player_id, seen_at) VALUES (?, ?, ?)").bind(id, me.id, nowIso()).run();
  return json({ ok: true });
}

async function joinGame(request: Request, env: LobbyEnv, id: string) {
  const me = await requirePlayer(request, env);
  const g = await loadGame(env, id);
  if (!isOpenLobby(g)) throw new HttpError(409, "That game has already started.");
  const seats = (await seatsFor(env, [id])).get(id)!;
  if (seats.some((s) => s.player_id === me.id)) throw new HttpError(409, "You're already in this game.");

  // Lowest free slot (§4.3: slots reopen when someone leaves). The INSERT only
  // succeeds while the lobby is open and not full, so two joins can't overfill it.
  const used = new Set(seats.map((s) => s.slot));
  let slot = 1;
  while (used.has(slot)) slot++;
  let inserted;
  try {
    inserted = await env.DB.prepare(
      `INSERT INTO game_players (game_id, player_id, slot)
       SELECT ?1, ?2, ?3 WHERE (SELECT COUNT(*) FROM game_players WHERE game_id = ?1) <
         (SELECT max_players FROM games WHERE id = ?1 AND status = 'lobby' AND started_at IS NULL)`,
    )
      .bind(id, me.id, slot)
      .run();
  } catch (err) {
    if (/UNIQUE constraint failed/i.test((err as Error).message)) {
      throw new HttpError(409, "Someone else just took that seat. Try again.");
    }
    throw err;
  }
  if (inserted.meta.changes !== 1) throw new HttpError(409, "That game is full or has started.");
  await alertCreator(env, g, me, seats.length + 1);

  // §4.5: start automatically when every seat is filled.
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM game_players WHERE game_id = ?").bind(id).first<{ n: number }>();
  if ((count?.n ?? 0) >= g.max_players) {
    // If starting fails, the join still stands and the lobby stays open; the creator can start it.
    await startGame(env, id).catch((err) => console.error("auto-start failed", id, err));
  }

  return getGame(request, env, id);
}

/**
 * FR-5 (RULES.md §13): tell the game's creator that someone joined. Anonymous games don't say who.
 * Email/ntfy per their alerts grid, and a System message (which also carries the browser alert).
 */
async function alertCreator(env: LobbyEnv, g: GameRow, joiner: Player, filled: number) {
  if (g.creator_id === joiner.id) return;
  const anonymous = (JSON.parse(g.config_json) as GameConfig).anonymous;
  const text = `${anonymous ? "A player" : joiner.name} joined ${g.name} (${filled} of ${g.max_players} seats filled).`;
  const alerts = [{ kind: "join" as const, players: [g.creator_id], text }];
  const jobs = [sendAlerts(env, g.id, alerts)];
  if ("HUB" in env) jobs.push(postSystem(env as unknown as ChatEnv, [{ players: [g.creator_id], text, gameId: g.id, notice: "join" }]));
  for (const o of await Promise.allSettled(jobs)) if (o.status === "rejected") console.error("join alert failed", g.id, String(o.reason));
}

async function leaveGame(request: Request, env: LobbyEnv, id: string) {
  const me = await requirePlayer(request, env);
  const g = await loadGame(env, id);
  if (g.creator_id === me.id) throw new HttpError(400, "You created this game, so you can't leave it. You can cancel it instead.");
  if (!isOpenLobby(g)) throw new HttpError(409, "The game has started, so you can't leave the lobby.");
  const res = await env.DB.prepare(
    `DELETE FROM game_players WHERE game_id = ? AND player_id = ?
     AND EXISTS (SELECT 1 FROM games WHERE id = game_id AND status = 'lobby' AND started_at IS NULL)`,
  )
    .bind(id, me.id)
    .run();
  if (res.meta.changes !== 1) throw new HttpError(409, "You're not in this lobby.");
  return getGame(request, env, id);
}

async function startEarly(request: Request, env: LobbyEnv, id: string) {
  const me = await requirePlayer(request, env);
  const g = await loadGame(env, id);
  if (g.creator_id !== me.id) throw new HttpError(403, "Only the game's creator can start it.");
  if (!isOpenLobby(g)) throw new HttpError(409, "That game has already started.");
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM game_players WHERE game_id = ?").bind(id).first<{ n: number }>();
  if ((count?.n ?? 0) < g.min_players) throw new HttpError(409, `This game needs at least ${g.min_players} players to start.`);
  await startGame(env, id);
  return getGame(request, env, id);
}

async function cancelGame(request: Request, env: LobbyEnv, id: string) {
  const me = await requirePlayer(request, env);
  const g = await loadGame(env, id);
  if (g.creator_id !== me.id) throw new HttpError(403, "Only the game's creator can cancel it.");
  if (!isOpenLobby(g)) throw new HttpError(409, "That game has already started.");
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM game_players WHERE game_id = ? AND EXISTS (SELECT 1 FROM games WHERE id = ? AND status = 'lobby' AND started_at IS NULL)",
    ).bind(id, id),
    env.DB.prepare("DELETE FROM games WHERE id = ? AND status = 'lobby' AND started_at IS NULL").bind(id),
  ]);
  return json({ ok: true });
}

async function board(request: Request, env: LobbyEnv, id: string) {
  const me = await requirePlayer(request, env);
  const g = await loadGame(env, id);
  if (g.status !== "active" && g.status !== "finished") throw new HttpError(409, "This game hasn't started yet.");
  const seats = (await seatsFor(env, [id])).get(id)!;
  const isPlayer = seats.some((s) => s.player_id === me.id);
  const config = JSON.parse(g.config_json) as GameConfig;
  if (!isPlayer && config.noSpectatorsUntilFinished && g.status !== "finished") {
    throw new HttpError(403, "This game doesn't allow spectators until it's finished.");
  }
  const since = new URL(request.url).searchParams.get("since");
  const res = await stub(env, id).fetch(`https://game/view?player=${isPlayer ? me.id : 0}${since !== null ? `&since=${Number(since)}` : ""}`);
  if (!res.ok) throw new HttpError(502, "Couldn't load the board.");
  return json(await res.json());
}

/** GET /api/games/:id/replay — what happened since your last turn, for the "Replay" button (FR-2). Players only. */
async function replay(request: Request, env: LobbyEnv, id: string) {
  const me = await requirePlayer(request, env);
  const g = await loadGame(env, id);
  const seats = (await seatsFor(env, [id])).get(id)!;
  if (!seats.some((s) => s.player_id === me.id)) throw new HttpError(403, "Only players in this game have a last turn to replay from.");
  if (g.status !== "active" && g.status !== "finished") throw new HttpError(409, "This game hasn't started yet.");
  const res = await stub(env, id).fetch(`https://game/replay?player=${me.id}`);
  if (!res.ok) throw new HttpError(502, "Couldn't load the replay.");
  return json(await res.json());
}

/** POST /api/games/:id/action — a move in a started game (RULES.md §5–§11). */
async function gameAction(request: Request, env: LobbyEnv, id: string) {
  const me = await requirePlayer(request, env);
  await touch(env, me.id); // a move is a real action (§2.5)
  const g = await loadGame(env, id);
  if (g.status !== "active") throw new HttpError(409, g.status === "finished" ? "This game is over." : "This game hasn't started yet.");
  const seats = (await seatsFor(env, [id])).get(id)!;
  if (!seats.some((s) => s.player_id === me.id)) throw new HttpError(403, "You're not playing in this game.");
  const action = await readBody(request);
  const res = await stub(env, id).fetch("https://game/action", { method: "POST", body: JSON.stringify({ player: me.id, action }) });
  const out = (await res.json()) as { error?: string };
  if (res.status === 400) throw new HttpError(400, out.error ?? "That move isn't allowed.");
  if (!res.ok) throw new HttpError(502, "Couldn't reach the game. Try again.");
  return json(out);
}

/**
 * A player was banned (RULES.md §2.4): they go passive in started games, leave lobbies
 * they joined, and lobbies they created are cancelled.
 */
export async function removeBannedPlayer(env: LobbyEnv, playerId: number, reason: "banned" | "resigned" = "banned") {
  const { results } = await env.DB.prepare(
    `SELECT g.id, g.status, g.creator_id, g.started_at FROM games g JOIN game_players gp ON gp.game_id = g.id
     WHERE gp.player_id = ? AND g.status IN ('lobby', 'active')`,
  )
    .bind(playerId)
    .all<{ id: string; status: string; creator_id: number; started_at: string | null }>();
  for (const g of results) {
    if (g.status === "active") {
      await stub(env, g.id).fetch("https://game/ban", { method: "POST", body: JSON.stringify({ player: playerId, reason }) });
    } else if (g.creator_id === playerId) {
      await env.DB.batch([
        env.DB.prepare("DELETE FROM game_players WHERE game_id = ? AND EXISTS (SELECT 1 FROM games WHERE id = ? AND status = 'lobby' AND started_at IS NULL)").bind(g.id, g.id),
        env.DB.prepare("DELETE FROM games WHERE id = ? AND status = 'lobby' AND started_at IS NULL").bind(g.id),
      ]);
    } else {
      await env.DB.prepare(
        "DELETE FROM game_players WHERE game_id = ? AND player_id = ? AND EXISTS (SELECT 1 FROM games WHERE id = game_id AND status = 'lobby' AND started_at IS NULL)",
      ).bind(g.id, playerId).run();
    }
  }
}

/** A player's new name in every game they've played (game state keeps names for the board and log). */
export async function renameInGames(env: LobbyEnv, playerId: number, name: string) {
  const { results } = await env.DB.prepare(
    "SELECT g.id FROM games g JOIN game_players gp ON gp.game_id = g.id WHERE gp.player_id = ? AND g.status IN ('active', 'finished')",
  ).bind(playerId).all<{ id: string }>();
  for (const g of results) {
    await stub(env, g.id).fetch("https://game/rename", { method: "POST", body: JSON.stringify({ player: playerId, name }) })
      .catch((e) => console.error("rename in game", g.id, e));
  }
}

/** Daily clean-up: delete lobbies that never started within 30 days (§4.7). */
export async function deleteExpiredLobbies(env: LobbyEnv) {
  const cutoff = lobbyCutoff();
  const expired = "SELECT id FROM games WHERE status = 'lobby' AND started_at IS NULL AND created_at <= ?";
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM game_players WHERE game_id IN (${expired})`).bind(cutoff),
    env.DB.prepare(`DELETE FROM games WHERE id IN (${expired})`).bind(cutoff),
  ]);
}

// ---------------------------------------------------------------- router

/** Handles /api/maps* and /api/games*. Returns null for other paths. */
export async function handleLobby(request: Request, env: LobbyEnv): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;
  if (!/^\/api\/(maps|games)(\/|$)/.test(path)) return null;

  try {
    if (method !== "GET") {
      const origin = request.headers.get("origin");
      if (origin && origin !== url.origin) throw new HttpError(403, "Cross-site request blocked.");
    }

    if (method === "GET" && path === "/api/maps") {
      return json({ maps: mapSummaries(), defaults: defaultConfig("random") });
    }
    const mapMatch = path.match(/^\/api\/maps\/([a-z0-9-]+)$/);
    if (method === "GET" && mapMatch) {
      const m = mapJsonBySlug(mapMatch[1]);
      if (!m) throw new HttpError(404, "No such map.");
      return new Response(JSON.stringify(m), {
        headers: { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=3600" },
      });
    }

    if (path === "/api/games") {
      if (method === "GET") return await listGames(request, env);
      if (method === "POST") return await createGame(request, env);
    }

    const m = path.match(/^\/api\/games\/([a-z0-9]{6,16})(?:\/(join|leave|start|cancel|board|action|replay|celebrated))?$/);
    if (m) {
      const [, id, action] = m;
      if (!action && method === "GET") return await getGame(request, env, id);
      if (action === "board" && method === "GET") return await board(request, env, id);
      if (action === "replay" && method === "GET") return await replay(request, env, id);
      if (method === "POST" && action === "join") return await joinGame(request, env, id);
      if (method === "POST" && action === "leave") return await leaveGame(request, env, id);
      if (method === "POST" && action === "start") return await startEarly(request, env, id);
      if (method === "POST" && action === "cancel") return await cancelGame(request, env, id);
      if (method === "POST" && action === "action") return await gameAction(request, env, id);
      if (method === "POST" && action === "celebrated") return await celebrated(request, env, id);
    }
    return json({ error: "not found" }, 404);
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    if (isLimitError(err)) return limitResponse();
    console.error("lobby error", err);
    return json({ error: "Something went wrong." }, 500);
  }
}
