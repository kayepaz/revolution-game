// GameRoom — one Durable Object per game (RULES.md §16).
//
// This is a stub. It will become the authoritative home of a game's state:
// board, hands, turn order, the non-sequential turn lock (§11.2), timers via
// alarms (skip / turn / idle / draft), and WebSockets for chat and live board
// updates. All rules are enforced here, server-side; clients only send intents.

import { DurableObject } from "cloudflare:workers";
import type { Env } from "./index";

export class GameRoom extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Per-game SQLite storage. Schema will grow as the rules engine is built.
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(
        "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
      );
    });
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/ping") {
      const row = this.ctx.storage.sql
        .exec<{ value: string }>("SELECT value FROM meta WHERE key = 'pings'")
        .toArray()[0];
      const pings = Number(row?.value ?? 0) + 1;
      this.ctx.storage.sql.exec(
        "INSERT INTO meta (key, value) VALUES ('pings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        String(pings),
      );
      return Response.json({ status: "ok", storage: "sqlite", pings });
    }

    return Response.json({ error: "not implemented yet" }, { status: 501 });
  }
}
