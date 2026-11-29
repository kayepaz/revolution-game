// Revolution Game — Worker entry point.
// Static pages in ./public are served directly; this code only handles /api/*.

import { handleAuth, json, type AuthEnv } from "./auth";
import { handleChat } from "./chat";
import { deleteExpiredLobbies, handleLobby, removeBannedPlayer } from "./lobby";
import { diceStats } from "./stats";

export { GameRoom } from "./game-room";
export { ChatHub } from "./chat-hub";

export interface Env extends AuthEnv {
  DB: D1Database;
  GAME: DurableObjectNamespace;
  HUB: DurableObjectNamespace;
  ASSETS: Fetcher;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // GET /api/health — checks the Worker, D1 and a Durable Object end to end.
    if (url.pathname === "/api/health") {
      const result: Record<string, unknown> = { worker: "ok" };

      try {
        const row = await env.DB.prepare(
          "SELECT COUNT(*) AS tables FROM sqlite_master WHERE type = 'table' AND name IN ('players','sessions','games','game_players','login_codes','dice_faces','dice_rolls','chat_channels','chat_members','chat_messages','chat_blocks')",
        ).first<{ tables: number }>();
        result.d1 = row?.tables === 11 ? "ok" : `schema incomplete (${row?.tables ?? 0}/11 tables)`;
      } catch (err) {
        result.d1 = `error: ${(err as Error).message}`;
      }

      try {
        const stub = env.GAME.get(env.GAME.idFromName("health-check"));
        const res = await stub.fetch("https://game/ping");
        result.durableObject = res.ok ? await res.json() : `error: HTTP ${res.status}`;
      } catch (err) {
        result.durableObject = `error: ${(err as Error).message}`;
      }

      const healthy = result.d1 === "ok" && typeof result.durableObject === "object";
      return json({ status: healthy ? "ok" : "degraded", ...result }, healthy ? 200 : 503);
    }

    // Site-wide dice statistics (public).
    if (url.pathname === "/api/stats/dice" && request.method === "GET") return diceStats(env);

    // Accounts: /api/auth/*, /api/me, /api/admin/* (RULES.md §2).
    const authResponse = await handleAuth(request, { ...env, onBanned: (id) => removeBannedPlayer(env, id) });
    if (authResponse) return authResponse;

    // Maps and games: /api/maps*, /api/games* (RULES.md §3, §4). Game state in
    // the GameRoom Durable Objects is only reached through here, after auth.
    const lobbyResponse = await handleLobby(request, env);
    if (lobbyResponse) return lobbyResponse;

    // Chat and messages: /api/chat/* (RULES.md §13.1), including the live WebSockets.
    const chatResponse = await handleChat(request, env);
    if (chatResponse) return chatResponse;

    if (url.pathname.startsWith("/api/")) {
      return json({ error: "not found" }, 404);
    }

    return env.ASSETS.fetch(request);
  },

  // Daily clean-up (cron in wrangler.jsonc): delete lobbies older than 30 days (RULES.md §4.7).
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(deleteExpiredLobbies(env));
  },
} satisfies ExportedHandler<Env>;
