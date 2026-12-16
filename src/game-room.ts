// GameRoom — one Durable Object per started game (RULES.md §16).
//
// Holds the authoritative state and runs the rules (engine/turns.ts). Only the
// Worker talks to it, after checking who the caller is; browsers never reach it
// directly. Timers (skip, round, idle lock, draft pick) run on the DO alarm.

import { DurableObject } from "cloudflare:workers";
import type { Env } from "./index";
import { sendAlerts, sendInactivityAlert } from "./alerts";
import { markTurnNoticesRead, postSystem, type ChatMessage } from "./chat";
import { placesFromLog, rateFinishedGame, signed, type RatingChange } from "./ratings";
import { tournamentGameFinished } from "./tournaments";
import { closeBack } from "./chat-hub";
import { blankTurn } from "./engine/setup";
import type { GameState } from "./engine/state";
import { applyAction, beginGame, goPassive, newCtx, nextDeadline, processTimeouts, RuleError, waitingOn, type Action, type Ctx, type LogEntry } from "./engine/turns";
import { viewFor, visibleCountries } from "./engine/view";

const LOG_IN_VIEW = 60;
const REPLAY_MAX = 400;

/**
 * §12.1: in full fog, what other players' turns show in the log: the outline only (turns, rounds, knockouts,
 * the winner, resigns, skips, removals, timeouts, cards earned and cashed). Anything about you stays in full.
 */
const FULL_FOG_OUTLINE = new Set(["start", "round", "turn", "won", "abandoned", "eliminated", "resigned", "banned",
  "removed", "skipped", "timeout", "idle", "cardAwarded", "cash"]);

/**
 * One log entry as `viewer` may see it (§12.1), or null to leave it out. `seen` = the countries the viewer can
 * see, or null when there's no fog (fog off, or the game is over). Another player's cash shows its value only.
 */
function fogEntry(state: GameState, viewer: number | null, seen: Set<number> | null, e: LogEntry): LogEntry | null {
  if (!seen) return e;
  if (viewer !== null && e.players?.includes(viewer)) return e;
  if (state.config.fog === "full" && e.type !== "pick" && !FULL_FOG_OUTLINE.has(e.type)) return null;
  // Troops hidden, and draft picks in full fog: only entries about countries the viewer can see.
  if (e.countries?.length && !e.countries.some((c) => seen.has(c))) return null;
  if (e.type === "cash") return { type: "cash", players: e.players, value: e.value };
  return e;
}

/** Dice stats keys for the attack rolls in some log entries: "f|sides|face" and "r|sides|…", with counts. */
function diceTally(sides: number, log: LogEntry[]) {
  const out = new Map<string, number>();
  const add = (k: string) => out.set(k, (out.get(k) ?? 0) + 1);
  const pattern = (dice: number[]) =>
    dice.length === 1 ? "single" : new Set(dice).size === 1 ? "same" : new Set(dice).size === dice.length ? "different" : "pair";
  for (const e of log) {
    if (e.type !== "attack") continue;
    const a = e.attacker as number[], d = e.defender as number[];
    for (const f of [...a, ...d]) add(`f|${sides}|${f}`);
    add(`r|${sides}|${a.length}|${d.length}|${e.attackerLost}|${e.defenderLost}|${pattern(a)}|${pattern(d)}`);
  }
  return out;
}

export class GameRoom extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
      this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS log (seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, entry TEXT NOT NULL)");
      // Dice counts not yet added to the site-wide stats in D1 (flushed after each attack phase).
      this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS dice_pending (k TEXT PRIMARY KEY, n INTEGER NOT NULL)");
    });
  }

  // ---------------------------------------------------------------- storage

  private load(): GameState | null {
    const row = this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'state'").toArray()[0];
    if (!row) return null;
    const s = JSON.parse(row.value) as GameState;
    // Games started before turns existed: fill in the newer turn fields.
    s.turn = { ...blankTurn(s.turn.startedAt, s.turn.deadline, s.turn.round), ...s.turn };
    s.seq ??= 0;
    return s;
  }

  private save(state: GameState) {
    this.ctx.storage.sql.exec(
      "INSERT INTO meta (key, value) VALUES ('state', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      JSON.stringify(state),
    );
  }

  /** Saves the state and log, sets the next alarm, and hands off alerts / game-end bookkeeping. */
  private async commit(state: GameState, ctx: Ctx, wasFinished: boolean) {
    state.seq = (state.seq ?? 0) + 1;
    this.save(state);
    const at = new Date(ctx.now).toISOString();
    for (const e of ctx.log) this.ctx.storage.sql.exec("INSERT INTO log (at, entry) VALUES (?, ?)", at, JSON.stringify(e));
    this.countDice(state, ctx.log);

    await this.scheduleAlarm(state);

    const jobs: Promise<unknown>[] = [];
    // FR-7: rate a game that has just ended before its game-end messages go out, so they can say how
    // each player's rating changed.
    if (state.stage === "finished" && !wasFinished) {
      const changes = await this.recordResult(state).catch((e) => { console.error("recordResult", e); return new Map<number, RatingChange>(); });
      ctx.alerts = ctx.alerts.flatMap((a) => a.kind !== "gameEnd" || !changes.size ? [a] : a.players.map((id) => {
        const c = changes.get(id);
        return { ...a, players: [id], text: c ? `${a.text} Your rating: ${Math.round(c.before)} → ${Math.round(c.after)} (${signed(c.after - c.before)}).` : a.text };
      }));
    }
    if (ctx.alerts.length) {
      jobs.push(sendAlerts(this.env, state.gameId, ctx.alerts));
      jobs.push(postSystem(this.env, ctx.alerts.map((a) => ({ players: a.players, text: a.text, gameId: state.gameId, notice: a.kind }))));
    }
    // Everyone on the game page fetches the new board straight away (§13.1).
    this.broadcast(JSON.stringify({ type: "board", seq: state.seq }));
    // Add this turn's dice to the site-wide stats once the attack phase is over.
    if (state.turn.phase !== "attack" || state.stage === "finished") jobs.push(this.flushDice());
    jobs.push(this.syncWaiting(state));
    if (jobs.length) this.ctx.waitUntil(Promise.allSettled(jobs).then((r) => r.forEach((x) => x.status === "rejected" && console.error(x.reason))));
  }

  /** Runs any timers that are due. Returns true if anything changed. */
  private async catchUp(state: GameState): Promise<boolean> {
    const due = nextDeadline(state);
    // Games started before timers existed have no alarm yet: set one.
    if (due !== null && (await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Math.max(due, Date.now() + 1000));
    if (due === null || due > Date.now()) return false;
    const wasFinished = state.stage === "finished";
    const ctx = newCtx();
    processTimeouts(state, ctx);
    if (ctx.log.length === 0) return false; // every timeout logs something, so nothing ran
    await this.commit(state, ctx, wasFinished);
    return true;
  }

  // ---------------------------------------------------------------- dice stats

  private bump(key: string, n = 1) {
    this.ctx.storage.sql.exec("INSERT INTO dice_pending (k, n) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET n = n + excluded.n", key, n);
  }

  /** Tallies every attack roll in this batch of log entries. */
  private countDice(state: GameState, log: LogEntry[]) {
    for (const [k, n] of diceTally(state.diceSides, log)) this.bump(k, n);
  }

  /** Games started before dice stats existed: count the rolls already in their log, once. */
  private countPastDice(state: GameState) {
    if (this.ctx.storage.sql.exec("SELECT 1 FROM meta WHERE key = 'dice_counted'").toArray().length) return;
    this.ctx.storage.sql.exec("INSERT INTO meta (key, value) VALUES ('dice_counted', '1')");
    const past = this.ctx.storage.sql.exec<{ entry: string }>("SELECT entry FROM log").toArray().map((r) => JSON.parse(r.entry) as LogEntry);
    this.countDice(state, past);
    this.ctx.waitUntil(this.flushDice().catch((e) => console.error("flushDice", e)));
  }

  /** Moves pending dice counts into D1. Counts are taken out first and put back if D1 fails. */
  private async flushDice() {
    const rows = this.ctx.storage.sql.exec<{ k: string; n: number }>("SELECT k, n FROM dice_pending").toArray();
    if (rows.length === 0) return;
    this.ctx.storage.sql.exec("DELETE FROM dice_pending");
    const db = this.env.DB;
    const stmts = rows.map(({ k, n }) => {
      const p = k.split("|");
      return p[0] === "f"
        ? db.prepare("INSERT INTO dice_faces (sides, face, count) VALUES (?, ?, ?) ON CONFLICT(sides, face) DO UPDATE SET count = count + excluded.count")
            .bind(Number(p[1]), Number(p[2]), n)
        : db.prepare(
            `INSERT INTO dice_rolls (sides, att_dice, def_dice, att_lost, def_lost, att_pattern, def_pattern, count) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(sides, att_dice, def_dice, att_lost, def_lost, att_pattern, def_pattern) DO UPDATE SET count = count + excluded.count`,
          ).bind(Number(p[1]), Number(p[2]), Number(p[3]), Number(p[4]), Number(p[5]), p[6], p[7], n);
    });
    try {
      await db.batch(stmts);
    } catch (err) {
      for (const { k, n } of rows) this.bump(k, n);
      throw err;
    }
  }

  /** Keeps games.waiting_json (who can act now) up to date for the menu. */
  private async syncWaiting(state: GameState) {
    const waiting = JSON.stringify(waitingOn(state));
    const row = this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'waiting'").toArray()[0];
    if (row?.value === waiting) return;
    this.ctx.storage.sql.exec(
      "INSERT INTO meta (key, value) VALUES ('waiting', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", waiting,
    );
    try {
      await this.env.DB.prepare("UPDATE games SET waiting_json = ? WHERE id = ?").bind(waiting, state.gameId).run();
    } catch (err) {
      this.ctx.storage.sql.exec("DELETE FROM meta WHERE key = 'waiting'"); // try again next time
      throw err;
    }
  }

  /** Finishing places from the log (FR-7), or null if the game isn't rated. */
  private places(s: GameState) {
    const log = this.ctx.storage.sql.exec<{ entry: string }>("SELECT entry FROM log ORDER BY seq").toArray().map((r) => JSON.parse(r.entry) as LogEntry);
    return placesFromLog(log, s.players.map((p) => p.id), s.winner);
  }

  /** §13 stats, lobby status and ratings (FR-7), once the game ends. Returns each player's rating change. */
  private async recordResult(s: GameState) {
    const db = this.env.DB;
    const result = (id: number) => {
      if (s.winner === id) return "won";
      const p = s.players.find((x) => x.id === id)!;
      if (p.status === "passive") return p.passiveReason === "resigned" ? "resigned" : "removed"; // banned counts as removed
      return "lost";
    };
    await db.batch([
      db.prepare("UPDATE games SET status = 'finished', finished_at = ?, winner_id = ? WHERE id = ?").bind(s.finishedAt ?? new Date().toISOString(), s.winner, s.gameId),
      ...s.players.map((p) => db.prepare("UPDATE game_players SET result = ? WHERE game_id = ? AND player_id = ?").bind(result(p.id), s.gameId, p.id)),
      ...s.players.map((p) =>
        db.prepare("UPDATE players SET games_played = games_played + 1, wins = wins + ?, losses = losses + ? WHERE id = ?")
          .bind(s.winner === p.id ? 1 : 0, s.winner === p.id ? 0 : 1, p.id),
      ),
    ]);
    const changes = await rateFinishedGame(this.env, s.gameId, this.places(s), s.finishedAt ?? new Date().toISOString());
    // FR-3: a tournament game moves its tournament on (next round, standings, the winner).
    this.ctx.waitUntil(tournamentGameFinished(this.env, s.gameId).catch((e) => console.error("tournament advance", e)));
    return changes;
  }

  // ---------------------------------------------------------------- views

  /**
   * Everything other players did since `playerId` last played (FR-2): the log after the end of their
   * last finished turn, up to now (minus their current turn, if they're in one). Fog-filtered like
   * the log, oldest first, at most REPLAY_MAX entries (the most recent).
   */
  private replayFor(state: GameState, playerId: number) {
    const rows = this.ctx.storage.sql
      .exec<{ seq: number; at: string; entry: string }>("SELECT seq, at, entry FROM log ORDER BY seq")
      .toArray()
      .map((r) => ({ ...(JSON.parse(r.entry) as LogEntry), seq: r.seq, at: r.at }));
    const turnOf = (e: LogEntry) => (e.type === "turn" ? (e.players?.[0] ?? null) : null);
    const myTurns = rows.map((e, i) => (turnOf(e) === playerId ? i : -1)).filter((i) => i >= 0);
    // Is the newest of my turns the one I'm in now? Then replay up to it, from the one before.
    const current = state.stage !== "finished" && state.turn.player === playerId && myTurns.length ? myTurns.at(-1)! : rows.length;
    const last = myTurns.filter((i) => i < current).at(-1) ?? -1;
    // Skip the rest of my own last turn: start at the next turn (or round) that isn't mine.
    let from = last + 1;
    if (last >= 0) while (from < current && !(rows[from].type === "round" || (rows[from].type === "turn" && turnOf(rows[from]) !== playerId))) from++;
    const fogged = state.config.fog !== "off" && state.stage !== "finished";
    const seen = fogged ? visibleCountries(state, { playerId }) : null;
    const out = rows.slice(from, current).flatMap((e) => {
      const f = fogEntry(state, playerId, seen, e);
      return f ? [{ ...f, seq: e.seq, at: e.at }] : [];
    });
    return out.slice(-REPLAY_MAX);
  }

  private logFor(state: GameState, playerId: number | null) {
    const rows = this.ctx.storage.sql
      .exec<{ seq: number; at: string; entry: string }>("SELECT seq, at, entry FROM log ORDER BY seq DESC LIMIT 400")
      .toArray();
    const fogged = state.config.fog !== "off" && state.stage !== "finished";
    const seen = fogged ? visibleCountries(state, { playerId }) : null;
    const out: (LogEntry & { seq: number; at: string })[] = [];
    for (const r of rows) {
      const e = fogEntry(state, playerId, seen, JSON.parse(r.entry) as LogEntry);
      if (!e) continue;
      out.push({ ...e, seq: r.seq, at: r.at });
      if (out.length >= LOG_IN_VIEW) break;
    }
    return out;
  }

  private view(state: GameState, playerId: number | null) {
    return { ...viewFor(state, { playerId }), log: this.logFor(state, playerId) };
  }

  // ---------------------------------------------------------------- live (game page sockets)

  /** Sends to every socket on this game's page, optionally per viewer. */
  private broadcast(body: string | ((player: number) => string | null)) {
    for (const ws of this.ctx.getWebSockets()) {
      const player = (ws.deserializeAttachment() as { player?: number } | null)?.player ?? 0;
      const out = typeof body === "string" ? body : body(player);
      if (out === null) continue;
      try { ws.send(out); } catch { /* closing */ }
    }
  }

  async webSocketMessage() { /* only pings, answered automatically */ }

  async webSocketClose(ws: WebSocket, code: number) {
    closeBack(ws, code);
  }

  // ---------------------------------------------------------------- requests

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // GET /connect?player=<id> — a game page socket (the Worker checked access). Works in lobbies too.
    if (url.pathname === "/connect") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ player: Number(url.searchParams.get("player") ?? 0) });
      this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
      return new Response(null, { status: 101, webSocket: client });
    }

    // POST /delete — an admin deleted the game (src/admin-games.ts). Stops the timers, empties this
    // object, closes the game page sockets, and returns the dice rolls it had added to the
    // site-wide stats so the Worker can take them back out. Repeating it returns nothing.
    if (url.pathname === "/delete" && request.method === "POST") {
      const state = this.load();
      const tally = new Map<string, number>();
      if (state) {
        const pending = new Map(this.ctx.storage.sql.exec<{ k: string; n: number }>("SELECT k, n FROM dice_pending").toArray().map((r) => [r.k, r.n]));
        // Rolls in the log were counted (dice_counted) unless the game predates dice stats and
        // was never reopened; anything still pending never reached D1.
        if (this.ctx.storage.sql.exec("SELECT 1 FROM meta WHERE key = 'dice_counted'").toArray().length) {
          const log = this.ctx.storage.sql.exec<{ entry: string }>("SELECT entry FROM log").toArray().map((r) => JSON.parse(r.entry) as LogEntry);
          for (const [k, n] of diceTally(state.diceSides, log)) tally.set(k, n - (pending.get(k) ?? 0));
        }
      }
      await this.ctx.storage.deleteAlarm();
      this.ctx.storage.sql.exec("DELETE FROM meta");
      this.ctx.storage.sql.exec("DELETE FROM log");
      this.ctx.storage.sql.exec("DELETE FROM dice_pending");
      for (const ws of this.ctx.getWebSockets()) {
        try { ws.send(JSON.stringify({ type: "deleted" })); ws.close(4000, "game deleted"); } catch { /* closing */ }
      }
      const faces: [number, number, number][] = [], rolls: [number, number, number, number, number, string, string, number][] = [];
      for (const [k, n] of tally) {
        if (n <= 0) continue;
        const p = k.split("|");
        if (p[0] === "f") faces.push([Number(p[1]), Number(p[2]), n]);
        else rolls.push([Number(p[1]), Number(p[2]), Number(p[3]), Number(p[4]), Number(p[5]), p[6], p[7], n]);
      }
      return Response.json({ faces, rolls });
    }

    // POST /chat — a new or changed game chat message, for everyone on the page except those who blocked the author.
    if (url.pathname === "/chat" && request.method === "POST") {
      const { type, message, authorId, hideFor } = (await request.json()) as { type: string; message: ChatMessage; authorId: number | null; hideFor: number[] };
      this.broadcast((player) => hideFor.includes(player) ? null : JSON.stringify({
        type,
        message: { ...message, author: message.author && { ...message.author, me: authorId !== null && authorId === player } },
      }));
      return Response.json({ ok: true });
    }

    if (url.pathname === "/ping") {
      const row = this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'pings'").toArray()[0];
      const pings = Number(row?.value ?? 0) + 1;
      this.ctx.storage.sql.exec(
        "INSERT INTO meta (key, value) VALUES ('pings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        String(pings),
      );
      return Response.json({ status: "ok", storage: "sqlite", pings });
    }

    // POST /init — store the starting state and begin the game. Only the first call wins.
    if (url.pathname === "/init" && request.method === "POST") {
      const existing = this.load();
      if (existing) return Response.json({ ok: false, error: "already started", mapId: existing.mapId }, { status: 409 });
      const state = (await request.json()) as GameState;
      this.ctx.storage.sql.exec("INSERT INTO meta (key, value) VALUES ('dice_counted', '1') ON CONFLICT(key) DO NOTHING");
      const ctx = newCtx();
      beginGame(state, ctx);
      await this.commit(state, ctx, false);
      return Response.json({ ok: true, mapId: state.mapId });
    }

    const state = this.load();
    if (!state) return Response.json({ error: "not started" }, { status: 404 });
    await this.catchUp(state);
    this.ctx.waitUntil(this.syncWaiting(state).catch((e) => console.error("syncWaiting", e)));
    this.countPastDice(state);

    // GET /view?player=<id> — the board as that player (or a spectator, player=0) may see it.
    if (url.pathname === "/view") {
      const player = Number(url.searchParams.get("player") ?? 0);
      const id = player > 0 ? player : null;
      // Cheap polling: if the client already has this version, say so.
      if (Number(url.searchParams.get("since") ?? -1) === state.seq) return Response.json({ unchanged: true, seq: state.seq });
      return Response.json(this.view(state, id));
    }

    // GET /places — finishing places of a finished game (FR-7), for working out past games' ratings.
    if (url.pathname === "/places") {
      const places = state.stage === "finished" ? this.places(state) : null;
      return Response.json({ places: places ? Object.fromEntries(places) : null });
    }

    // GET /replay?player=<id> — the log since that player's last turn (FR-2, RULES.md §13).
    if (url.pathname === "/replay") {
      const player = Number(url.searchParams.get("player") ?? 0);
      return Response.json({ entries: this.replayFor(state, player) });
    }

    // POST /action {player, action} — the Worker has already checked the player is in this game.
    if (url.pathname === "/action" && request.method === "POST") {
      const { player, action } = (await request.json()) as { player: number; action: Action };
      const wasFinished = state.stage === "finished";
      const ctx = newCtx();
      try {
        applyAction(state, player, action, ctx);
      } catch (err) {
        if (err instanceof RuleError) return Response.json({ error: err.message }, { status: 400 });
        throw err;
      }
      // Playing in the game reads its "your turn" notices (§13.1). Before commit, so a notice this move
      // causes (a new round starting) stays unread.
      await markTurnNoticesRead(this.env, player, state.gameId).catch((e) => console.error("turn notices read", e));
      await this.commit(state, ctx, wasFinished);
      return Response.json({ ok: true, view: this.view(state, player) });
    }

    // POST /rename {player, name} — a player's new name (an admin renamed them, or they deleted their account).
    if (url.pathname === "/rename" && request.method === "POST") {
      const { player, name } = (await request.json()) as { player: number; name: string };
      const p = state.players.find((x) => x.id === player);
      if (p && p.name !== name) { p.name = name; this.save(state); this.broadcast(JSON.stringify({ type: "board", seq: state.seq })); }
      return Response.json({ ok: true });
    }

    // POST /ban {player, reason?} — an admin banned this player, or they deleted their account ("resigned"):
    // they go passive at once (RULES.md §2.4, §2.6).
    if (url.pathname === "/ban" && request.method === "POST") {
      const { player, reason } = (await request.json()) as { player: number; reason?: "banned" | "resigned" };
      const wasFinished = state.stage === "finished";
      const ctx = newCtx();
      if (!goPassive(state, player, reason === "resigned" ? "resigned" : "banned", ctx)) return Response.json({ ok: true, changed: false });
      await this.commit(state, ctx, wasFinished);
      return Response.json({ ok: true, changed: true });
    }

    return Response.json({ error: "not found" }, { status: 404 });
  }

  async alarm() {
    const state = this.load();
    if (!state) return;
    await this.catchUp(state); // runs any timer that ran out
    await this.sendDueWarnings(state);
    await this.scheduleAlarm(state);
  }

  // ---------------------------------------------------------------- inactivity alerts (RULES.md §13)

  /** Next timer or inactivity alert, whichever comes first. */
  private async scheduleAlarm(state: GameState) {
    const times = [nextDeadline(state), ...(await this.warnings(state)).map((w) => w.at)].filter((t): t is number => t !== null);
    if (times.length === 0) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.max(Math.min(...times), Date.now() + 1000));
  }

  private alertPrefs = new Map<number, { minutes: number; at: number }>();

  /** Each player's inactivity alert setting (minutes, 0 = off), cached for 10 minutes. */
  private async alertMinutes(ids: number[]) {
    const stale = ids.filter((id) => !this.alertPrefs.has(id) || Date.now() - this.alertPrefs.get(id)!.at > 10 * 60_000);
    if (stale.length) {
      try {
        const { results } = await this.env.DB.prepare("SELECT id, CASE WHEN alert_email_inactivity = 1 OR alert_browser_inactivity = 1 OR (alert_ntfy_inactivity = 1 AND ntfy_topic IS NOT NULL) THEN inactivity_alert_minutes ELSE 0 END AS m FROM players WHERE id IN (SELECT value FROM json_each(?))")
          .bind(JSON.stringify(stale)).all<{ id: number; m: number }>();
        for (const id of stale) this.alertPrefs.set(id, { minutes: results.find((r) => r.id === id)?.m ?? 0, at: Date.now() });
      } catch (err) {
        console.error("inactivity prefs", err); // no alerts this time, rather than failing the move
      }
    }
    return new Map(ids.map((id) => [id, this.alertPrefs.get(id)?.minutes ?? 0]));
  }

  private sentWarnings(): Set<string> {
    const row = this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'warned'").toArray()[0];
    return new Set(row ? (JSON.parse(row.value) as string[]) : []);
  }

  /**
   * Inactivity alerts still to send: for each player who can act now, before their turn
   * (or draft pick) timer runs out, and for the lock holder in non-sequential games,
   * before the 15-minute idle lock ends their turn (at most 14 minutes before).
   */
  private async warnings(state: GameState) {
    if (state.stage === "finished") return [];
    const t = state.turn;
    const ids = new Set(waitingOn(state));
    if (t.player !== null) ids.add(t.player);
    if (ids.size === 0) return [];
    const minutes = await this.alertMinutes([...ids]);
    const sent = this.sentWarnings();
    const out: { key: string; at: number; deadline: number; player: number; kind: "idle" | "turn" }[] = [];
    for (const player of ids) {
      const m = minutes.get(player) ?? 0;
      if (m <= 0) continue;
      if (t.lockExpires && t.player === player) {
        const deadline = Date.parse(t.lockExpires);
        out.push({ key: `${player}|idle|${t.lockExpires}`, at: deadline - Math.min(m, 14) * 60_000, deadline, player, kind: "idle" });
      }
      const deadline = Date.parse(t.deadline);
      out.push({ key: `${player}|turn|${t.deadline}`, at: deadline - m * 60_000, deadline, player, kind: "turn" });
    }
    return out.filter((w) => !sent.has(w.key) && w.deadline > Date.now());
  }

  /** Sends inactivity alerts that are due: email, ntfy and a System message. */
  private async sendDueWarnings(state: GameState) {
    const due = (await this.warnings(state)).filter((w) => w.at <= Date.now());
    if (due.length === 0) return;
    const now = Date.now();
    const keep = [...this.sentWarnings()].filter((k) => Date.parse(k.split("|")[2]) > now - 24 * 60 * 60_000);
    this.ctx.storage.sql.exec(
      "INSERT INTO meta (key, value) VALUES ('warned', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      JSON.stringify([...keep, ...due.map((w) => w.key)]),
    );
    const name = state.gameName ?? "your game";
    const jobs = due.map((w) => {
      const mins = Math.max(1, Math.round((w.deadline - now) / 60_000));
      const left = `${mins} minute${mins === 1 ? "" : "s"}`;
      const text = w.kind === "idle"
        ? `You've been idle in your turn in ${name}. It ends in ${left} unless you make a move.`
        : state.stage === "draft" ? `Your pick in ${name} is made at random in ${left}.`
        : `Your turn in ${name} times out in ${left}.`;
      return Promise.allSettled([
        sendInactivityAlert(this.env, state.gameId, w.player, text),
        // The System message also carries the browser notification to any open page (notice "inactivity").
        postSystem(this.env, [{ players: [w.player], text, gameId: state.gameId, notice: "inactivity" }]),
      ]);
    });
    this.ctx.waitUntil(Promise.all(jobs));
  }
}
