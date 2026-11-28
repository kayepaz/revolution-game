// GameRoom — one Durable Object per started game (RULES.md §16).
//
// It holds the authoritative game state. Only the Worker talks to it, after
// checking who the caller is; browsers never reach it directly. Turn actions,
// timers (alarms) and WebSockets will be added here as gameplay is built.

import { DurableObject } from "cloudflare:workers";
import type { Env } from "./index";
import type { GameState } from "./engine/state";
import { viewFor } from "./engine/view";

export class GameRoom extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    });
  }

  private load(): GameState | null {
    const row = this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'state'").toArray()[0];
    return row ? (JSON.parse(row.value) as GameState) : null;
  }

  private save(state: GameState) {
    this.ctx.storage.sql.exec(
      "INSERT INTO meta (key, value) VALUES ('state', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      JSON.stringify(state),
    );
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/ping") {
      const row = this.ctx.storage.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = 'pings'").toArray()[0];
      const pings = Number(row?.value ?? 0) + 1;
      this.ctx.storage.sql.exec(
        "INSERT INTO meta (key, value) VALUES ('pings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        String(pings),
      );
      return Response.json({ status: "ok", storage: "sqlite", pings });
    }

    // POST /init — store the starting state. Only the first call wins.
    if (url.pathname === "/init" && request.method === "POST") {
      const existing = this.load();
      if (existing) return Response.json({ ok: false, error: "already started", mapId: existing.mapId }, { status: 409 });
      const state = (await request.json()) as GameState;
      this.save(state);
      return Response.json({ ok: true, mapId: state.mapId });
    }

    // GET /view?player=<id> — the board as that player (or a spectator, player=0) may see it.
    if (url.pathname === "/view") {
      const state = this.load();
      if (!state) return Response.json({ error: "not started" }, { status: 404 });
      const player = Number(url.searchParams.get("player") ?? 0);
      return Response.json(viewFor(state, { playerId: player > 0 ? player : null }));
    }

    return Response.json({ error: "not found" }, { status: 404 });
  }
}
