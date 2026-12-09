// Fake Cloudflare environment for tests: D1 and Durable Object storage on node:sqlite,
// captured email and ntfy, a controllable clock, and logged-in players.
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";

const MIGRATIONS = new URL("../../migrations/", import.meta.url);
export const build = (path) => import(new URL(`../../build/test-dist/src/${path}`, import.meta.url).href);

/** A fresh D1 database with every migration applied, and a D1-like API over it. */
export function fakeD1() {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys = ON");
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) sql.exec(readFileSync(new URL(f, MIGRATIONS), "utf8"));
  class Stmt {
    constructor(q) { this.q = q; this.v = []; }
    bind(...v) { this.v = v; return this; }
    async first() { const r = sql.prepare(this.q).get(...this.v); return r ? { ...r } : null; }
    async all() { return { results: sql.prepare(this.q).all(...this.v).map((r) => ({ ...r })), meta: {} }; }
    async run() { const r = sql.prepare(this.q).run(...this.v); return { results: [], meta: { changes: Number(r.changes) } }; }
    runSync() { return sql.prepare(this.q).run(...this.v); }
  }
  const DB = {
    prepare: (q) => new Stmt(q),
    async batch(stmts) {
      sql.exec("BEGIN");
      try { stmts.forEach((s) => s.runSync()); sql.exec("COMMIT"); } catch (e) { sql.exec("ROLLBACK"); throw e; }
      return [];
    },
  };
  return { DB, sql };
}

/** Durable Object storage (SQL + alarms) for one object. */
function fakeState(name, alarms, pending, live = new Map()) {
  const db = new DatabaseSync(":memory:");
  return {
    storage: {
      sql: {
        exec(q, ...b) {
          const st = db.prepare(q);
          const rows = /^\s*select/i.test(q) ? st.all(...b) : (st.run(...b), []);
          return { toArray: () => rows.map((r) => ({ ...r })) };
        },
      },
      setAlarm: async (t) => { alarms.set(name, t); },
      getAlarm: async () => alarms.get(name) ?? null,
      deleteAlarm: async () => { alarms.delete(name); },
    },
    blockConcurrencyWhile: (f) => f(),
    // No real sockets in tests: game page pushes are recorded instead (see fakeWorld's live).
    getWebSockets: () => live.get(name) ?? [],
    acceptWebSocket: () => {},
    setWebSocketAutoResponse: () => {},
    waitUntil: (p) => pending.push(p),
  };
}

/**
 * A whole fake deployment: the real Worker and GameRoom code over fake storage.
 * Returns helpers to make players, call the API, move the clock and fire alarms.
 */
export async function fakeWorld({ betaPassword = "beta" } = {}) {
  const { default: worker } = await build("index.js");
  const { GameRoom } = await build("game-room.js");
  const { DB, sql } = fakeD1();
  const emails = [], pushes = [], alarms = new Map(), pending = [], rooms = new Map();
  // live.get(gameId): fake sockets on a game page; hubPushes: what each player's open tabs were sent.
  const live = new Map(), hubPushes = [];
  const env = { DB, EMAIL: { send: async (m) => { emails.push(m); return { messageId: "x" }; } }, BETA_PASSWORD: betaPassword, NTFY_RETRY_MS: "0" };
  env.GAME = {
    idFromName: (n) => n,
    get: (n) => ({
      fetch: (u, init) => {
        if (!rooms.has(n)) rooms.set(n, new GameRoom(fakeState(n, alarms, pending, live), env));
        return rooms.get(n).fetch(new Request(u, init));
      },
    }),
  };
  env.HUB = {
    idFromName: (n) => n,
    get: (n) => ({
      fetch: async (u, init) => {
        if (!init?.body) return Response.json({ error: "no sockets in tests" }, { status: 501 });
        hubPushes.push({ player: Number(n.slice(1)), ...JSON.parse(init.body) });
        return Response.json({ sockets: 1 });
      },
    }),
  };
  /** A fake socket on a game page, as `player` (0 = logged out). Returns the messages it was sent. */
  const watch = (gameId, player) => {
    const got = [];
    const ws = { send: (m) => got.push(JSON.parse(m)), deserializeAttachment: () => ({ player }) };
    live.set(gameId, [...(live.get(gameId) ?? []), ws]);
    return got;
  };
  const realFetch = globalThis.fetch;
  // ntfyReplies: HTTP statuses the next ntfy requests get, in order (0 = no answer); 200 once it's empty.
  const ntfyReplies = [];
  globalThis.fetch = async (u, o) => {
    pushes.push({ url: String(u), body: o?.body, headers: o?.headers });
    const status = ntfyReplies.length ? ntfyReplies.shift() : 200;
    if (status === 0) throw new TypeError("fetch failed");
    return new Response("{}", { status });
  };

  let clock = Date.parse("2026-12-01T12:00:00Z");
  const realNow = Date.now;
  Date.now = () => clock;

  const cookies = new Map();
  let nextToken = 0;
  /** Inserts a player with a live session; returns their id. */
  async function player(name, extra = {}) {
    const cols = { name, email: `${name.toLowerCase().replace(/\W/g, "")}@example.com`, ...extra };
    const r = sql.prepare(`INSERT INTO players (${Object.keys(cols).join(",")}) VALUES (${Object.keys(cols).map(() => "?").join(",")})`).run(...Object.values(cols));
    const id = Number(r.lastInsertRowid);
    const token = `tok${nextToken++}`;
    const hash = Buffer.from(await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(token))).toString("hex");
    sql.prepare("INSERT INTO sessions (token_hash, player_id, expires_at, last_seen_at) VALUES (?, ?, ?, ?)").run(hash, id, "2099-01-01T00:00:00.000Z", new Date(clock).toISOString());
    cookies.set(name, `rg_session=${token}`);
    return id;
  }
  /** Calls the Worker as a player (or logged out with who = null). Returns [status, json]. */
  async function call(who, method, path, body, headers = {}) {
    const h = { ...headers };
    if (who && cookies.has(who)) h.cookie = cookies.get(who);
    if (body !== undefined) h["content-type"] = "application/json";
    const res = await worker.fetch(new Request(`https://revolutiongame.com${path}`, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined }), env);
    return [res.status, await res.json()];
  }
  const settle = async () => { while (pending.length) await Promise.allSettled(pending.splice(0)); };
  /** Moves the clock past a game's alarm and fires it. */
  async function fireAlarm(gameId) {
    const t = alarms.get(gameId);
    if (t === undefined) throw new Error(`no alarm for ${gameId}`);
    clock = Math.max(clock, t + 1);
    await rooms.get(gameId).alarm();
    await settle();
  }
  const restore = () => { Date.now = realNow; globalThis.fetch = realFetch; };
  return {
    worker, env, sql, emails, pushes, ntfyReplies, alarms, rooms, hubPushes, watch, player, call, settle, fireAlarm, restore,
    get now() { return clock; }, set now(v) { clock = v; },
  };
}
