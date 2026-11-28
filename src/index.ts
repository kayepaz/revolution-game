// Revolution Game — Worker entry point.
// Static pages in ./public are served directly; this code only handles /api/*.

import { handleAuth, json, type AuthEnv } from "./auth";

export { GameRoom } from "./game-room";

export interface Env extends AuthEnv {
  DB: D1Database;
  GAME: DurableObjectNamespace;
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
          "SELECT COUNT(*) AS tables FROM sqlite_master WHERE type = 'table' AND name IN ('players','sessions','games','game_players','login_codes')",
        ).first<{ tables: number }>();
        result.d1 = row?.tables === 5 ? "ok" : `schema incomplete (${row?.tables ?? 0}/5 tables)`;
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

    // Accounts: /api/auth/*, /api/me, /api/admin/* (RULES.md §2).
    const authResponse = await handleAuth(request, env);
    if (authResponse) return authResponse;

    // /api/games/:id/... — forwarded to that game's Durable Object.
    const match = url.pathname.match(/^\/api\/games\/([A-Za-z0-9_-]{1,64})(\/.*)?$/);
    if (match) {
      const [, gameId, rest = "/"] = match;
      const stub = env.GAME.get(env.GAME.idFromName(gameId));
      const inner = new URL(rest + url.search, "https://game");
      return stub.fetch(new Request(inner, request));
    }

    if (url.pathname.startsWith("/api/")) {
      return json({ error: "not found" }, 404);
    }

    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
