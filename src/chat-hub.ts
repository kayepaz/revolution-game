// ChatHub — one Durable Object per player, holding the WebSockets of their open
// tabs (RULES.md §13.1). The Worker checks who the player is, then hands the
// socket here; messages for that player are pushed to every tab at once.
//
// Uses the hibernation API: idle sockets cost nothing, and "ping" is answered
// without waking the object.

import { DurableObject } from "cloudflare:workers";
import type { Env } from "./index";

export class ChatHub extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // GET /connect — the Worker has already checked the session.
    if (url.pathname === "/connect") {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }

    // POST /push — a message (already shaped for this player) to all their tabs.
    if (url.pathname === "/push" && request.method === "POST") {
      const body = await request.text();
      let sockets = 0;
      for (const ws of this.ctx.getWebSockets()) {
        try { ws.send(body); sockets++; } catch { /* closing */ }
      }
      return Response.json({ sockets });
    }

    return Response.json({ error: "not found" }, { status: 404 });
  }

  async webSocketMessage() { /* the browser only sends pings, answered automatically */ }

  async webSocketClose(ws: WebSocket, code: number) {
    closeBack(ws, code);
  }
}

/** Completes the close handshake. 1005/1006/1015 are status-only codes that can't be sent. */
export function closeBack(ws: WebSocket, code: number) {
  try { ws.close([1005, 1006, 1015].includes(code) ? 1000 : code, "closed"); } catch { /* already closed */ }
}
