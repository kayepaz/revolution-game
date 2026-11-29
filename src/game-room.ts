// GameRoom — one Durable Object per started game (RULES.md §16).
//
// Holds the authoritative state and runs the rules (engine/turns.ts). Only the
// Worker talks to it, after checking who the caller is; browsers never reach it
// directly. Timers (skip, round, idle lock, draft pick) run on the DO alarm.

import { DurableObject } from "cloudflare:workers";
import type { Env } from "./index";
import { sendAlerts } from "./alerts";
import { postSystem, type ChatMessage } from "./chat";
import { closeBack } from "./chat-hub";
import { blankTurn } from "./engine/setup";
import type { GameState } from "./engine/state";
import { applyAction, beginGame, goPassive, newCtx, nextDeadline, processTimeouts, RuleError, waitingOn, type Action, type Ctx, type LogEntry } from "./engine/turns";
import { viewFor, visibleCountries } from "./engine/view";

const LOG_IN_VIEW = 60;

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

    const next = nextDeadline(state);
    if (next === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1000));

    const jobs: Promise<unknown>[] = [];
    if (ctx.alerts.length) {
      jobs.push(sendAlerts(this.env, state.gameId, ctx.alerts));
      jobs.push(postSystem(this.env, ctx.alerts.map((a) => ({ players: a.players, text: a.text, gameId: state.gameId, notice: a.kind }))));
    }
    // Everyone on the game page fetches the new board straight away (§13.1).
    this.broadcast(JSON.stringify({ type: "board", seq: state.seq }));
    if (state.stage === "finished" && !wasFinished) jobs.push(this.recordResult(state));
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
    const sides = state.diceSides;
    const pattern = (dice: number[]) =>
      dice.length === 1 ? "single" : new Set(dice).size === 1 ? "same" : new Set(dice).size === dice.length ? "different" : "pair";
    for (const e of log) {
      if (e.type !== "attack") continue;
      const a = e.attacker as number[], d = e.defender as number[];
      for (const f of [...a, ...d]) this.bump(`f|${sides}|${f}`);
      this.bump(`r|${sides}|${a.length}|${d.length}|${e.attackerLost}|${e.defenderLost}|${pattern(a)}|${pattern(d)}`);
    }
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

  /** §13 stats and lobby status, once the game ends. */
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
  }

  // ---------------------------------------------------------------- views

  private logFor(state: GameState, playerId: number | null) {
    const rows = this.ctx.storage.sql
      .exec<{ seq: number; at: string; entry: string }>("SELECT seq, at, entry FROM log ORDER BY seq DESC LIMIT 400")
      .toArray();
    const fogged = state.config.fog !== "off" && state.stage !== "finished";
    const seen = fogged ? visibleCountries(state, { playerId }) : null;
    const out: (LogEntry & { seq: number; at: string })[] = [];
    for (const r of rows) {
      const e = JSON.parse(r.entry) as LogEntry;
      // §12.1: in fog, only entries about you, or about countries you can see.
      if (seen && !(playerId !== null && e.players?.includes(playerId)) && e.countries?.length && !e.countries.some((c) => seen.has(c))) continue;
      if (seen && e.type === "cash" && !(playerId !== null && e.players?.includes(playerId))) {
        out.push({ type: "cash", players: e.players, value: e.value, seq: r.seq, at: r.at }); // others see the value, not the cards
        if (out.length >= LOG_IN_VIEW) break;
        continue;
      }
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
      await this.commit(state, ctx, wasFinished);
      return Response.json({ ok: true, view: this.view(state, player) });
    }

    // POST /ban {player} — an admin banned this player: they go passive at once (RULES.md §2.4).
    if (url.pathname === "/ban" && request.method === "POST") {
      const { player } = (await request.json()) as { player: number };
      const wasFinished = state.stage === "finished";
      const ctx = newCtx();
      if (!goPassive(state, player, "banned", ctx)) return Response.json({ ok: true, changed: false });
      await this.commit(state, ctx, wasFinished);
      return Response.json({ ok: true, changed: true });
    }

    return Response.json({ error: "not found" }, { status: 404 });
  }

  async alarm() {
    const state = this.load();
    if (!state) return;
    const changed = await this.catchUp(state);
    if (!changed) {
      const next = nextDeadline(state);
      if (next !== null) await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1000));
    }
  }
}
