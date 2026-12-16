// Tournaments (FR-3, RULES.md §17, TOURNAMENT_RULES.md).
//
// An admin creates a tournament with a format, a number of places, a sign-up deadline and one set of
// game settings. Players sign up (a waiting list once the places are full). When sign-up closes (the
// 5-minute cron, or an admin starting it early) the tournament seeds the players by rating and plans
// its games ("slots"); after that `advance` moves it on whenever one of its games ends, until it has a
// winner. Everything here is safe to run twice: slots and starts are claimed with conditional updates.

import { HttpError, currentPlayer, json, readBody, requireAdmin } from "./auth";
import { postSystem, postToEveryone, type ChatEnv } from "./chat";
import { ConfigError, validateConfig, type GameConfig } from "./config";
import { startGame } from "./lobby";
import { randomId } from "./rng";
import { decide, fit, pairs, placesProblem, roundsFor, snake, standings, type Format, type PlayedGame } from "./tournament-plan";

export type TournamentEnv = ChatEnv;

const nowIso = () => new Date().toISOString();
const GROUP = (g: number) => String.fromCharCode(65 + g); // 0 → "A"

interface TRow {
  id: string;
  name: string;
  description: string;
  format: Format;
  size: number | null;
  places: number;
  config_json: string;
  status: "signup" | "running" | "finished" | "cancelled";
  signup_closes_at: string;
  created_by: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  winner_id: number | null;
  players_used: number | null;
  table_size: number | null;
}

interface Entry {
  player_id: number;
  name: string;
  seq: number;
  status: "signed_up" | "playing" | "out" | "withdrawn" | "not_placed" | "winner";
  seed: number | null;
  grp: number | null;
  rating: number;
}

interface Slot {
  round: number;
  slot: number;
  kind: "round" | "group" | "playoff" | "final";
  grp: number | null;
  status: "waiting" | "starting" | "playing" | "done";
  players_json: string | null;
  game_id: string | null;
  winner_id: number | null;
  finished_at: string | null;
}

const playersOf = (s: Slot): number[] => (s.players_json ? JSON.parse(s.players_json) : []);

async function load(env: TournamentEnv, id: string) {
  const t = await env.DB.prepare("SELECT * FROM tournaments WHERE id = ?").bind(id).first<TRow>();
  if (!t) throw new HttpError(404, "No such tournament.");
  return t;
}

async function entriesOf(env: TournamentEnv, id: string) {
  const { results } = await env.DB.prepare(
    `SELECT e.player_id, p.name, e.seq, e.status, e.seed, e.grp, p.rating FROM tournament_entries e
       JOIN players p ON p.id = e.player_id WHERE e.tournament_id = ? ORDER BY e.seq`,
  ).bind(id).all<Entry>();
  return results;
}

async function slotsOf(env: TournamentEnv, id: string) {
  const { results } = await env.DB.prepare("SELECT * FROM tournament_slots WHERE tournament_id = ? ORDER BY round, slot").bind(id).all<Slot>();
  return results;
}

async function log(env: TournamentEnv, id: string, text: string, gameId: string | null = null) {
  await env.DB.prepare("INSERT INTO tournament_log (tournament_id, at, text, game_id) VALUES (?, ?, ?, ?)").bind(id, nowIso(), text, gameId).run();
}

/** The tournament's page, at the end of its System messages: the Messages drawer shows it as a link (FR-28). */
const link = (id: string) => `/tournament.html?id=${id}`;

/** "Round 1, game 2", "Final", "Group B, game 3", "Group B playoff", "Playoff", "Game 4". */
export function slotLabel(t: Pick<TRow, "format">, s: Pick<Slot, "round" | "slot" | "kind" | "grp">, rounds: number) {
  if (s.kind === "final") return "Final";
  if (s.kind === "playoff") return s.grp !== null ? `Group ${GROUP(s.grp)} playoff` : "Playoff";
  if (s.kind === "group") return `Group ${GROUP(s.grp ?? 0)}, game ${s.slot + 1}`;
  if (t.format === "elimination") return s.round === rounds ? "Final" : `Round ${s.round}, game ${s.slot + 1}`;
  return `Game ${s.slot + 1}`;
}

const elimRounds = (t: TRow) => (t.format === "elimination" && t.players_used && t.table_size ? roundsFor(t.players_used, t.table_size) : 0);

// ---------------------------------------------------------------- creating (admin)

/** The game settings every game of a tournament uses: never anonymous, last player standing wins (§17.4). */
function gameConfig(t: TRow, players: number): GameConfig {
  return { ...(JSON.parse(t.config_json) as GameConfig), minPlayers: players, maxPlayers: players, anonymous: false, lastStandingWins: true };
}

/** POST /api/admin/tournaments */
async function createTournament(request: Request, env: TournamentEnv) {
  const me = await requireAdmin(request, env);
  const body = await readBody(request);
  const name = (typeof body.tournamentName === "string" ? body.tournamentName : "").replace(/\s+/g, " ").trim();
  if (name.length < 3 || name.length > 60) throw new HttpError(400, "Give the tournament a name of 3–60 characters.");
  const description = (typeof body.description === "string" ? body.description : "").trim();
  if (description.length > 2000) throw new HttpError(400, "Keep the description under 2000 characters.");
  const format = body.format as Format;
  if (!["elimination", "round_robin", "groups"].includes(format)) throw new HttpError(400, "Pick a format.");
  const size = format === "round_robin" ? null : Number(body.size);
  const places = Number(body.places);
  const problem = placesProblem(format, size, places);
  if (problem) throw new HttpError(400, problem);
  const closes = Date.parse(String(body.signupClosesAt ?? ""));
  if (!Number.isFinite(closes) || closes < Date.now() + 5 * 60_000) throw new HttpError(400, "Sign-up must close at least 5 minutes from now.");

  // The game settings: for elimination the game size is the most players, and the create-game form's
  // minimum is the smallest game it may shrink to (§17.2). Other formats play 2-player games (the final
  // and playoffs get their own player counts).
  let config: GameConfig;
  try {
    const most = format === "elimination" ? size! : format === "groups" ? Math.max(2, places / size!) : 2;
    const least = format === "elimination" ? Math.min(Math.max(2, Number(body.minPlayers) || 2), size!) : 2;
    config = validateConfig({ ...body, anonymous: false, minPlayers: least, maxPlayers: most });
  } catch (err) {
    if (err instanceof ConfigError) throw new HttpError(400, err.message);
    throw err;
  }
  const id = randomId();
  await env.DB.prepare(
    `INSERT INTO tournaments (id, name, description, format, size, places, config_json, signup_closes_at, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, name, description, format, size, places, JSON.stringify(config), new Date(closes).toISOString(), me.id, nowIso()).run();
  await log(env, id, `${name} was announced. Sign-up is open.`);
  await postToEveryone(env, `New tournament: ${name}. Sign-up is open until ${new Date(closes).toUTCString().replace(/:\d\d GMT$/, " UTC")}. ${link(id)}`);
  return json({ ok: true, id }, 201);
}

// ---------------------------------------------------------------- signing up, leaving, withdrawing

async function signUp(request: Request, env: TournamentEnv, id: string) {
  const me = await currentPlayer(request, env);
  if (!me) throw new HttpError(401, "Log in first.");
  const t = await load(env, id);
  if (t.status !== "signup") throw new HttpError(409, "Sign-up for this tournament has closed.");
  await env.DB.prepare(
    `INSERT OR IGNORE INTO tournament_entries (tournament_id, player_id, seq, signed_up_at)
     VALUES (?1, ?2, (SELECT COALESCE(MAX(seq), 0) + 1 FROM tournament_entries WHERE tournament_id = ?1), ?3)`,
  ).bind(id, me.id, nowIso()).run();
  return json({ ok: true });
}

async function leave(request: Request, env: TournamentEnv, id: string) {
  const me = await currentPlayer(request, env);
  if (!me) throw new HttpError(401, "Log in first.");
  const t = await load(env, id);
  if (t.status !== "signup") throw new HttpError(409, "Sign-up has closed: withdraw instead.");
  await env.DB.prepare("DELETE FROM tournament_entries WHERE tournament_id = ? AND player_id = ?").bind(id, me.id).run();
  return json({ ok: true });
}

/** Withdrawing resigns all your unfinished games in the tournament (§17.4). */
export async function withdraw(env: TournamentEnv, id: string, playerId: number, why = "withdrew") {
  const t = await load(env, id);
  if (t.status !== "running") throw new HttpError(409, "The tournament isn't being played.");
  const done = await env.DB.prepare(
    "UPDATE tournament_entries SET status = 'withdrawn' WHERE tournament_id = ? AND player_id = ? AND status = 'playing'",
  ).bind(id, playerId).run();
  if (done.meta.changes !== 1) throw new HttpError(409, "You're not playing in this tournament.");
  for (const s of await slotsOf(env, id)) {
    if (s.status !== "playing" || !s.game_id || !playersOf(s).includes(playerId)) continue;
    await env.GAME.get(env.GAME.idFromName(s.game_id)).fetch("https://game/action", {
      method: "POST", body: JSON.stringify({ player: playerId, action: { type: "resign" } }),
    }).catch((e) => console.error("tournament withdraw resign", e));
  }
  const p = await env.DB.prepare("SELECT name FROM players WHERE id = ?").bind(playerId).first<{ name: string }>();
  await log(env, id, `${p?.name ?? "A player"} ${why} from the tournament.`);
  await advance(env, id);
}

/** A player deleting their account (RULES.md §2.6): off every sign-up list, and withdrawn from running tournaments. */
export async function leaveAllTournaments(env: TournamentEnv, playerId: number) {
  await env.DB.prepare(
    "DELETE FROM tournament_entries WHERE player_id = ? AND tournament_id IN (SELECT id FROM tournaments WHERE status = 'signup')",
  ).bind(playerId).run();
  const { results } = await env.DB.prepare(
    "SELECT e.tournament_id FROM tournament_entries e JOIN tournaments t ON t.id = e.tournament_id WHERE e.player_id = ? AND e.status = 'playing' AND t.status = 'running'",
  ).bind(playerId).all<{ tournament_id: string }>();
  for (const r of results) {
    await withdraw(env, r.tournament_id, playerId, "deleted their account and left").catch((e) => console.error("withdraw on delete", e));
  }
}

// ---------------------------------------------------------------- starting (§17.2)

/** Closes sign-up and starts the tournament: seeds the players and plans the games. Safe to call twice. */
export async function startTournament(env: TournamentEnv, id: string) {
  const claimed = await env.DB.prepare("UPDATE tournaments SET status = 'running', started_at = ? WHERE id = ? AND status = 'signup'")
    .bind(nowIso(), id).run();
  if (claimed.meta.changes !== 1) return;
  const t = await load(env, id);
  const entries = await entriesOf(env, id);
  const config = JSON.parse(t.config_json) as GameConfig;
  const f = fit(t.format, t.size, config.minPlayers, Math.min(entries.length, t.places));
  const everyone = entries.map((e) => e.player_id);
  if (!f) {
    await env.DB.batch([
      env.DB.prepare("UPDATE tournaments SET status = 'cancelled', finished_at = ? WHERE id = ?").bind(nowIso(), id),
      env.DB.prepare("UPDATE tournament_entries SET status = 'not_placed' WHERE tournament_id = ?").bind(id),
    ]);
    await log(env, id, `Sign-up closed with ${entries.length} ${entries.length === 1 ? "player" : "players"}: not enough to play, so the tournament is cancelled.`);
    await postSystem(env, [{ players: everyone, text: `${t.name} was cancelled: not enough players signed up. ${link(id)}` }]);
    return;
  }
  const playing = entries.slice(0, f.players);
  const left = entries.slice(f.players);
  // Seeding (§17.3): by rating, then sign-up order; spread out by snaking.
  const seeded = [...playing].sort((a, b) => b.rating - a.rating || a.seq - b.seq);
  const stmts: D1PreparedStatement[] = [];
  const db = env.DB;
  seeded.forEach((e, i) => stmts.push(db.prepare("UPDATE tournament_entries SET status = 'playing', seed = ?, rating_at_start = ? WHERE tournament_id = ? AND player_id = ?")
    .bind(i + 1, e.rating, id, e.player_id)));
  for (const e of left) stmts.push(db.prepare("UPDATE tournament_entries SET status = 'not_placed' WHERE tournament_id = ? AND player_id = ?").bind(id, e.player_id));
  const slot = (round: number, n: number, kind: Slot["kind"], grp: number | null, players: number[] | null) =>
    db.prepare("INSERT INTO tournament_slots (tournament_id, round, slot, kind, grp, players_json) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(id, round, n, kind, grp, players ? JSON.stringify(players) : null);
  const ids = seeded.map((e) => e.player_id);
  if (t.format === "elimination") {
    const tt = f.tableSize, rounds = roundsFor(f.players, tt);
    snake(ids, f.players / tt).forEach((table, i) => stmts.push(slot(1, i, "round", null, table)));
    for (let r = 2, n = f.players / tt / tt; r <= rounds; r++, n /= tt) for (let i = 0; i < n; i++) stmts.push(slot(r, i, "round", null, null));
  } else if (t.format === "round_robin") {
    pairs(ids).forEach((p, i) => stmts.push(slot(1, i, "round", null, p)));
  } else {
    const groups = snake(ids, f.players / f.tableSize);
    groups.forEach((g, gi) => {
      for (const pid of g) stmts.push(db.prepare("UPDATE tournament_entries SET grp = ? WHERE tournament_id = ? AND player_id = ?").bind(gi, id, pid));
    });
    let n = 0;
    groups.forEach((g, gi) => pairs(g).forEach((p) => stmts.push(slot(1, n++, "group", gi, p))));
    stmts.push(slot(3, 0, "final", null, null));
  }
  stmts.push(db.prepare("UPDATE tournaments SET players_used = ?, table_size = ? WHERE id = ?").bind(f.players, f.tableSize, id));
  await db.batch(stmts);
  const shrunk = f.players < Math.min(entries.length, t.places) || f.players < t.places;
  await log(env, id, `Sign-up closed with ${entries.length} ${entries.length === 1 ? "player" : "players"}. The tournament has started with ${f.players}${shrunk ? " (the most that fit its format)" : ""}.`);
  await postSystem(env, [
    { players: playing.map((e) => e.player_id), text: `${t.name} has started, and you're in! Your games are in your games menu. ${link(id)}` },
    ...(left.length ? [{ players: left.map((e) => e.player_id), text: `${t.name} has started without you: there weren't enough places, and you were on the waiting list. ${link(id)}` }] : []),
  ]);
  await advance(env, id);
}

/** The 5-minute cron: start tournaments whose sign-up has closed, and nudge running ones along. */
export async function tournamentTick(env: TournamentEnv) {
  const { results: due } = await env.DB.prepare("SELECT id FROM tournaments WHERE status = 'signup' AND signup_closes_at <= ?").bind(nowIso()).all<{ id: string }>();
  for (const { id } of due) await startTournament(env, id).catch((e) => console.error("tournament start", id, e));
  const { results: running } = await env.DB.prepare("SELECT id FROM tournaments WHERE status = 'running'").all<{ id: string }>();
  for (const { id } of running) await advance(env, id).catch((e) => console.error("tournament advance", id, e));
}

// ---------------------------------------------------------------- moving on (§17.3)

/** Called by GameRoom when any game ends; does nothing for games outside tournaments. */
export async function tournamentGameFinished(env: TournamentEnv, gameId: string) {
  const s = await env.DB.prepare("SELECT tournament_id FROM tournament_slots WHERE game_id = ?").bind(gameId).first<{ tournament_id: string }>();
  if (s) await advance(env, s.tournament_id);
}

/** Starts one slot's game. Only one caller gets to (the slot is claimed first). */
async function startSlotGame(env: TournamentEnv, t: TRow, s: Slot, players: number[]) {
  const claimed = await env.DB.prepare(
    "UPDATE tournament_slots SET status = 'starting', players_json = ? WHERE tournament_id = ? AND round = ? AND slot = ? AND status = 'waiting'",
  ).bind(JSON.stringify(players), t.id, s.round, s.slot).run();
  if (claimed.meta.changes !== 1) return;
  const config = gameConfig(t, players.length);
  const gameId = randomId();
  const label = slotLabel(t, s, elimRounds(t));
  const db = env.DB;
  await db.batch([
    db.prepare("INSERT INTO games (id, name, creator_id, config_json, min_players, max_players, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(gameId, `${t.name} · ${label}`, t.created_by, JSON.stringify(config), players.length, players.length, nowIso()),
    ...players.map((pid, i) => db.prepare("INSERT INTO game_players (game_id, player_id, slot) VALUES (?, ?, ?)").bind(gameId, pid, i + 1)),
    db.prepare("UPDATE tournament_slots SET game_id = ?, status = 'playing' WHERE tournament_id = ? AND round = ? AND slot = ?").bind(gameId, t.id, s.round, s.slot),
  ]);
  await startGame(env, gameId);
  const { results } = await db.prepare("SELECT name FROM players WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(players)).all<{ name: string }>();
  await log(env, t.id, `${label} started: ${results.map((r) => r.name).join(", ")}.`, gameId);
}

/**
 * Moves a tournament on as far as it can: records finished games, plans and starts games whose players
 * are known, and finishes the tournament once it has a winner. Idempotent; loops until nothing changes.
 */
export async function advance(env: TournamentEnv, id: string) {
  for (let pass = 0; pass < 10; pass++) {
    const t = await load(env, id);
    if (t.status !== "running") return;
    const [entries, slots] = [await entriesOf(env, id), await slotsOf(env, id)];
    const entry = new Map(entries.map((e) => [e.player_id, e]));
    const name = (pid: number | null) => (pid === null ? "Nobody" : entry.get(pid)?.name ?? "Someone");
    const gone = (pid: number) => entry.get(pid)?.status === "withdrawn";
    let changed = false;

    // 1. Games that have ended: their winner (a game with no winner goes to its best seed still in, §17.3).
    for (const s of slots.filter((x) => x.status === "playing" && x.game_id)) {
      const g = await env.DB.prepare("SELECT status, winner_id, finished_at FROM games WHERE id = ?").bind(s.game_id).first<{ status: string; winner_id: number | null; finished_at: string }>();
      if (!g || g.status !== "finished") continue;
      const fallback = playersOf(s).filter((p) => !gone(p)).sort((a, b) => (entry.get(a)?.seed ?? 99) - (entry.get(b)?.seed ?? 99))[0] ?? null;
      const winner = g.winner_id ?? fallback;
      const done = await env.DB.prepare("UPDATE tournament_slots SET status = 'done', winner_id = ?, finished_at = ? WHERE tournament_id = ? AND round = ? AND slot = ? AND status = 'playing'")
        .bind(winner, g.finished_at, id, s.round, s.slot).run();
      if (done.meta.changes !== 1) continue;
      changed = true;
      const label = slotLabel(t, s, elimRounds(t));
      await log(env, id, `${label}: ${name(winner)} won${g.winner_id === null && winner !== null ? " (the game ended with no winner, so the best seed goes through)" : ""}.`, s.game_id);
      // Elimination, finals and playoffs: everyone else in the game is out.
      if (t.format === "elimination" || s.kind === "final") {
        const losers = playersOf(s).filter((p) => p !== winner && entry.get(p)?.status === "playing");
        if (losers.length) {
          await env.DB.batch(losers.map((p) => env.DB.prepare("UPDATE tournament_entries SET status = 'out' WHERE tournament_id = ? AND player_id = ?").bind(id, p)));
          if (s.kind !== "final" && !(t.format === "elimination" && s.round === elimRounds(t))) {
            await postSystem(env, [{ players: losers, text: `You're out of ${t.name}: ${name(winner)} won ${label}. ${link(id)}` }]);
          }
        }
      }
    }
    if (changed) continue;

    const fresh = await slotsOf(env, id);
    const played = (list: Slot[]): PlayedGame[] => list.filter((s) => s.status === "done").map((s) => ({ players: playersOf(s), winner: s.winner_id }));
    let champion: number | null | undefined;

    if (t.format === "elimination") {
      const tt = t.table_size!, rounds = elimRounds(t);
      for (const s of fresh.filter((x) => x.status === "waiting" && x.round > 1)) {
        const feeders = fresh.filter((x) => x.round === s.round - 1 && Math.floor(x.slot / tt) === s.slot);
        if (feeders.some((x) => x.status !== "done")) continue;
        const players = feeders.map((x) => x.winner_id).filter((p): p is number => p !== null && !gone(p));
        if (players.length >= 2) { await startSlotGame(env, t, s, players); changed = true; continue; }
        // A walkover: one player (or nobody) left to play this game.
        await env.DB.prepare("UPDATE tournament_slots SET status = 'done', winner_id = ?, players_json = ?, finished_at = ? WHERE tournament_id = ? AND round = ? AND slot = ? AND status = 'waiting'")
          .bind(players[0] ?? null, JSON.stringify(players), nowIso(), id, s.round, s.slot).run();
        await log(env, id, `${slotLabel(t, s, rounds)}: ${players.length ? `${name(players[0])} goes through without playing (everyone else withdrew)` : "nobody is left to play it"}.`);
        changed = true;
      }
      const last = fresh.find((x) => x.round === rounds);
      if (last?.status === "done") champion = last.winner_id;
    } else if (t.format === "round_robin") {
      const games = fresh.filter((x) => x.kind === "round");
      const playoff = fresh.find((x) => x.kind === "playoff");
      if (playoff) {
        if (playoff.status === "done") champion = playoff.winner_id;
      } else if (games.every((x) => x.status === "done")) {
        const ids = entries.filter((e) => e.seed !== null && !gone(e.player_id)).map((e) => e.player_id);
        const d = decide(ids, played(games));
        if ("winner" in d) champion = d.winner;
        else { await insertPlayoff(env, t, 2, 0, null, d.playoff, name); changed = true; }
      }
    } else {
      const groups = [...new Set(fresh.filter((x) => x.kind === "group").map((x) => x.grp!))].sort((a, b) => a - b);
      // Each group's winner: a player, null (nobody left), or undefined (not decided yet).
      const winners: (number | null | undefined)[] = [];
      for (const gi of groups) {
        const games = fresh.filter((x) => x.kind === "group" && x.grp === gi);
        const playoff = fresh.find((x) => x.kind === "playoff" && x.grp === gi);
        if (playoff) { winners.push(playoff.status === "done" ? playoff.winner_id : undefined); continue; }
        if (!games.every((x) => x.status === "done")) { winners.push(undefined); continue; }
        const ids = entries.filter((e) => e.grp === gi && !gone(e.player_id)).map((e) => e.player_id);
        if (!ids.length) { winners.push(null); continue; }
        const d = decide(ids, played(games));
        if ("winner" in d) {
          winners.push(d.winner);
          const out = ids.filter((p) => p !== d.winner && entry.get(p)?.status === "playing");
          if (out.length && !(await groupDecided(env, id, gi))) {
            await env.DB.batch(out.map((p) => env.DB.prepare("UPDATE tournament_entries SET status = 'out' WHERE tournament_id = ? AND player_id = ?").bind(id, p)));
            await log(env, id, `Group ${GROUP(gi)}: ${name(d.winner)} goes through to the final.`);
            await postSystem(env, [{ players: out, text: `You're out of ${t.name}: ${name(d.winner)} won Group ${GROUP(gi)}. ${link(id)}` }]);
            changed = true;
          }
        } else {
          await insertPlayoff(env, t, 2, gi, gi, d.playoff, name);
          winners.push(undefined);
          changed = true;
        }
      }
      const final = fresh.find((x) => x.kind === "final")!;
      if (final.status === "waiting" && winners.every((w) => w !== undefined)) {
        const players = winners.filter((w): w is number => typeof w === "number" && !gone(w));
        if (players.length >= 2) await startSlotGame(env, t, final, players);
        else {
          await env.DB.prepare("UPDATE tournament_slots SET status = 'done', winner_id = ?, players_json = ?, finished_at = ? WHERE tournament_id = ? AND round = ? AND slot = ?")
            .bind(players[0] ?? null, JSON.stringify(players), nowIso(), id, final.round, final.slot).run();
        }
        changed = true;
      }
      if (final.status === "done") champion = final.winner_id;
    }

    // Planned games whose players are known (round robin and first-round games) start now.
    for (const s of fresh.filter((x) => x.status === "waiting" && x.players_json && x.kind !== "final")) {
      if (t.format === "elimination" && s.round > 1) continue;
      await startSlotGame(env, t, s, playersOf(s).filter((p) => !gone(p)));
      changed = true;
    }

    if (champion !== undefined) { await finishTournament(env, t, champion, name); return; }
    if (!changed) return;
  }
}

/** Has this group's result been logged already? (Players other than the winner are already out.) */
async function groupDecided(env: TournamentEnv, id: string, gi: number) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM tournament_entries WHERE tournament_id = ? AND grp = ? AND status = 'playing'").bind(id, gi).first<{ n: number }>();
  return (r?.n ?? 0) <= 1;
}

async function insertPlayoff(env: TournamentEnv, t: TRow, round: number, slot: number, grp: number | null, players: number[], name: (p: number) => string) {
  const r = await env.DB.prepare("INSERT OR IGNORE INTO tournament_slots (tournament_id, round, slot, kind, grp, players_json) VALUES (?, ?, ?, 'playoff', ?, ?)")
    .bind(t.id, round, slot, grp, JSON.stringify(players)).run();
  if (r.meta.changes === 1) {
    await log(env, t.id, `${players.map(name).join(", ")} are tied${grp !== null ? ` in Group ${GROUP(grp)}` : ""}, so they play a playoff game.`);
    await startSlotGame(env, t, { round, slot, kind: "playoff", grp, status: "waiting", players_json: null, game_id: null, winner_id: null, finished_at: null }, players);
  }
}

async function finishTournament(env: TournamentEnv, t: TRow, champion: number | null, name: (p: number | null) => string) {
  const done = await env.DB.prepare("UPDATE tournaments SET status = 'finished', finished_at = ?, winner_id = ? WHERE id = ? AND status = 'running'")
    .bind(nowIso(), champion, t.id).run();
  if (done.meta.changes !== 1) return;
  await env.DB.batch([
    env.DB.prepare("UPDATE tournament_entries SET status = 'out' WHERE tournament_id = ? AND status = 'playing'").bind(t.id),
    ...(champion !== null ? [env.DB.prepare("UPDATE tournament_entries SET status = 'winner' WHERE tournament_id = ? AND player_id = ?").bind(t.id, champion)] : []),
  ]);
  await log(env, t.id, champion !== null ? `${name(champion)} won the tournament!` : "The tournament ended with no winner.");
  const { results } = await env.DB.prepare("SELECT player_id FROM tournament_entries WHERE tournament_id = ? AND status != 'not_placed'").bind(t.id).all<{ player_id: number }>();
  await postSystem(env, [{ players: results.map((r) => r.player_id), text: `${t.name} is over: ${champion !== null ? `${name(champion)} won!` : "nobody won."} ${link(t.id)}` }]);
}

// ---------------------------------------------------------------- viewing

/** GET /api/tournaments — open for sign-up, in progress, finished (§17.5). */
async function listTournaments(request: Request, env: TournamentEnv) {
  const me = await currentPlayer(request, env);
  if (!me) throw new HttpError(401, "Log in first.");
  const { results } = await env.DB.prepare(
    `SELECT t.id, t.name, t.format, t.size, t.places, t.status, t.signup_closes_at, t.started_at, t.finished_at, t.players_used,
            w.name AS winner, (SELECT COUNT(*) FROM tournament_entries e WHERE e.tournament_id = t.id) AS entrants,
            (SELECT CASE WHEN e.status != 'signed_up' THEN e.status
                         WHEN (SELECT COUNT(*) FROM tournament_entries e2 WHERE e2.tournament_id = t.id AND e2.seq <= e.seq) <= t.places THEN 'in'
                         ELSE 'waiting' END
               FROM tournament_entries e WHERE e.tournament_id = t.id AND e.player_id = ?) AS mine
       FROM tournaments t LEFT JOIN players w ON w.id = t.winner_id
      ORDER BY CASE t.status WHEN 'signup' THEN 0 WHEN 'running' THEN 1 ELSE 2 END,
               CASE t.status WHEN 'signup' THEN t.signup_closes_at END, COALESCE(t.finished_at, t.started_at, t.created_at) DESC
      LIMIT 200`,
  ).bind(me.id).all<{ id: string; name: string; format: Format; size: number | null; places: number; status: string; signup_closes_at: string;
    started_at: string | null; finished_at: string | null; players_used: number | null; winner: string | null; entrants: number; mine: string | null }>();
  return json({
    tournaments: results.map((r) => ({
      id: r.id, name: r.name, format: r.format, size: r.size, places: r.places, status: r.status, signupClosesAt: r.signup_closes_at,
      startedAt: r.started_at, finishedAt: r.finished_at, players: r.players_used, winner: r.winner, entrants: r.entrants, mine: r.mine,
    })),
  });
}

/** GET /api/tournaments/:id — everything for the tournament's page. */
async function getTournament(request: Request, env: TournamentEnv, id: string) {
  const me = await currentPlayer(request, env);
  if (!me) throw new HttpError(401, "Log in first.");
  const t = await load(env, id);
  const [entries, slots] = [await entriesOf(env, id), await slotsOf(env, id)];
  const { results: logRows } = await env.DB.prepare("SELECT at, text, game_id FROM tournament_log WHERE tournament_id = ? ORDER BY id DESC LIMIT 300")
    .bind(id).all<{ at: string; text: string; game_id: string | null }>();
  const gameIds = slots.map((s) => s.game_id).filter((g): g is string => !!g);
  const { results: games } = gameIds.length ? await env.DB.prepare("SELECT id, status, waiting_json FROM games WHERE id IN (SELECT value FROM json_each(?))")
    .bind(JSON.stringify(gameIds)).all<{ id: string; status: string; waiting_json: string | null }>() : { results: [] };
  const gameBy = new Map(games.map((g) => [g.id, g]));
  const nameOf = new Map(entries.map((e) => [e.player_id, e.name]));
  const rounds = elimRounds(t);
  const mine = entries.find((e) => e.player_id === me.id);
  const signedUp = entries.filter((e) => e.status === "signed_up");
  const table = t.format === "elimination" || t.status === "signup" ? null
    : t.format === "round_robin"
      ? [{ group: null, rows: standings(entries.filter((e) => e.seed !== null).map((e) => e.player_id), slots.filter((s) => s.kind === "round" && s.status === "done").map((s) => ({ players: playersOf(s), winner: s.winner_id }))) }]
      : [...new Set(entries.filter((e) => e.grp !== null).map((e) => e.grp!))].sort((a, b) => a - b).map((gi) => ({
          group: GROUP(gi),
          rows: standings(entries.filter((e) => e.grp === gi).map((e) => e.player_id),
            slots.filter((s) => s.kind === "group" && s.grp === gi && s.status === "done").map((s) => ({ players: playersOf(s), winner: s.winner_id }))),
        }));
  return json({
    tournament: {
      id: t.id, name: t.name, description: t.description, format: t.format, size: t.size, places: t.places, status: t.status,
      config: JSON.parse(t.config_json), signupClosesAt: t.signup_closes_at, createdAt: t.created_at, startedAt: t.started_at,
      finishedAt: t.finished_at, winner: t.winner_id !== null ? nameOf.get(t.winner_id) ?? null : null, players: t.players_used,
      tableSize: t.table_size, rounds,
    },
    // Before the start: the first `places` sign-ups are in, the rest are the waiting list, in order (§17.1).
    entries: entries.map((e) => ({
      id: e.player_id, name: e.name, me: e.player_id === me.id, rating: Math.round(e.rating), seed: e.seed,
      group: e.grp !== null ? GROUP(e.grp) : null,
      status: e.status === "signed_up" ? (signedUp.indexOf(e) < t.places ? "in" : "waiting") : e.status,
      waitingPosition: e.status === "signed_up" && signedUp.indexOf(e) >= t.places ? signedUp.indexOf(e) - t.places + 1 : null,
    })),
    games: slots.map((s) => ({
      round: s.round, slot: s.slot, kind: s.kind, group: s.grp !== null ? GROUP(s.grp) : null, label: slotLabel(t, s, rounds),
      status: s.status, gameId: s.game_id, players: playersOf(s).map((p) => ({ id: p, name: nameOf.get(p) ?? "Someone" })),
      winner: s.winner_id !== null ? { id: s.winner_id, name: nameOf.get(s.winner_id) ?? "Someone" } : null,
      waitingOn: s.game_id && gameBy.get(s.game_id)?.waiting_json ? (JSON.parse(gameBy.get(s.game_id)!.waiting_json!) as number[]).map((p) => nameOf.get(p) ?? "Someone") : [],
    })),
    standings: table?.map((g) => ({ group: g.group, rows: g.rows.map((r) => ({ ...r, name: nameOf.get(r.id) ?? "Someone", status: entries.find((e) => e.player_id === r.id)?.status })) })) ?? null,
    log: logRows.map((l) => ({ at: l.at, text: l.text, gameId: l.game_id })),
    you: {
      status: mine ? (mine.status === "signed_up" ? (signedUp.indexOf(mine) < t.places ? "in" : "waiting") : mine.status) : null,
      canSignUp: t.status === "signup" && !mine,
      canLeave: t.status === "signup" && !!mine,
      canWithdraw: t.status === "running" && mine?.status === "playing",
      isAdmin: me.is_admin === 1,
    },
  });
}

// ---------------------------------------------------------------- admin

async function adminAction(request: Request, env: TournamentEnv, id: string, action: string) {
  await requireAdmin(request, env);
  const t = await load(env, id);
  if (action === "extend") {
    const body = await readBody(request);
    const closes = Date.parse(String(body.signupClosesAt ?? ""));
    if (t.status !== "signup") throw new HttpError(409, "Sign-up has already closed.");
    if (!Number.isFinite(closes) || closes <= Date.now()) throw new HttpError(400, "Pick a time in the future.");
    await env.DB.prepare("UPDATE tournaments SET signup_closes_at = ? WHERE id = ?").bind(new Date(closes).toISOString(), id).run();
    await log(env, id, `Sign-up was extended until ${new Date(closes).toUTCString().replace(/:\d\d GMT$/, " UTC")}.`);
    return json({ ok: true });
  }
  if (action === "start") {
    if (t.status !== "signup") throw new HttpError(409, "It has already started.");
    const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM tournament_entries WHERE tournament_id = ?").bind(id).first<{ n: number }>())?.n ?? 0;
    if (!fit(t.format, t.size, (JSON.parse(t.config_json) as GameConfig).minPlayers, Math.min(n, t.places))) {
      throw new HttpError(409, "Not enough players have signed up to start it yet.");
    }
    await log(env, id, "An admin started the tournament early.");
    await startTournament(env, id);
    return json({ ok: true });
  }
  if (action === "cancel") {
    if (t.status !== "signup") throw new HttpError(409, "Only a tournament that hasn't started can be cancelled.");
    await env.DB.prepare("UPDATE tournaments SET status = 'cancelled', finished_at = ? WHERE id = ? AND status = 'signup'").bind(nowIso(), id).run();
    await log(env, id, "The tournament was cancelled.");
    const { results } = await env.DB.prepare("SELECT player_id FROM tournament_entries WHERE tournament_id = ?").bind(id).all<{ player_id: number }>();
    if (results.length) await postSystem(env, [{ players: results.map((r) => r.player_id), text: `${t.name} was cancelled. ${link(id)}` }]);
    return json({ ok: true });
  }
  throw new HttpError(404, "not found");
}

/** Handles /api/tournaments* and /api/admin/tournaments*. Returns null for other paths. */
export async function handleTournaments(request: Request, env: TournamentEnv): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (!path.startsWith("/api/tournaments") && !path.startsWith("/api/admin/tournaments")) return null;
  try {
    if (request.method === "POST") {
      const origin = request.headers.get("origin");
      if (origin && origin !== new URL(request.url).origin) throw new HttpError(403, "Cross-site request blocked.");
    }
    if (path === "/api/tournaments" && request.method === "GET") return await listTournaments(request, env);
    if (path === "/api/admin/tournaments" && request.method === "POST") return await createTournament(request, env);
    let m = path.match(/^\/api\/admin\/tournaments\/([a-z0-9]{6,16})\/(extend|start|cancel)$/);
    if (m && request.method === "POST") return await adminAction(request, env, m[1], m[2]);
    m = path.match(/^\/api\/tournaments\/([a-z0-9]{6,16})(?:\/(signup|leave|withdraw))?$/);
    if (m && request.method === "GET" && !m[2]) return await getTournament(request, env, m[1]);
    if (m && request.method === "POST" && m[2] === "signup") return await signUp(request, env, m[1]);
    if (m && request.method === "POST" && m[2] === "leave") return await leave(request, env, m[1]);
    if (m && request.method === "POST" && m[2] === "withdraw") {
      const me = await currentPlayer(request, env);
      if (!me) throw new HttpError(401, "Log in first.");
      await withdraw(env, m[1], me.id);
      return json({ ok: true });
    }
    return json({ error: "not found" }, 404);
  } catch (err) {
    if (err instanceof HttpError) return json({ error: err.message }, err.status);
    console.error("tournaments error", err);
    return json({ error: "Something went wrong." }, 500);
  }
}
