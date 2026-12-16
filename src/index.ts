// Revolution Game — Worker entry point.
// Static pages in ./public are served directly; this code only handles /api/*.

import { handlePlayers } from "./activity";
import changes from "../public/changes.json";
import { handleAdminGames } from "./admin-games";
import { announceNewVersion } from "./announce";
import { handleAuth, json, type AuthEnv } from "./auth";
import { handleChat } from "./chat";
import { deleteExpiredLobbies, handleLobby, removeBannedPlayer, renameInGames } from "./lobby";
import { diceStats } from "./stats";
import { handleTournaments, leaveAllTournaments, tournamentTick } from "./tournaments";
import { isLimitError, limitResponse } from "./limits";
import { checkUsageAndAlert, type UsageEnv } from "./usage";

export { GameRoom } from "./game-room";
export { ChatHub } from "./chat-hub";

export interface Env extends AuthEnv, UsageEnv {
  DB: D1Database;
  GAME: DurableObjectNamespace;
  HUB: DurableObjectNamespace;
  ASSETS: Fetcher;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await route(request, env);
    } catch (err) {
      // Free-plan daily limit reached (D1 or Durable Objects): say so plainly (src/limits.ts).
      if (isLimitError(err)) return limitResponse();
      throw err;
    }
  },

  // Cron triggers (wrangler.jsonc): the daily clean-up, and the hourly usage check and new-version announcement.
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    if (controller.cron === TOURNAMENT_CRON) {
      // FR-3: start tournaments whose sign-up has closed, and keep running ones moving (src/tournaments.ts).
      ctx.waitUntil(tournamentTick(env).catch((e) => console.error("tournaments", e)));
    } else if (controller.cron === HOURLY_CRON) {
      // Emails the admins when usage passes 80% and 95% of the plan or the daily email quota (src/usage.ts).
      ctx.waitUntil(checkUsageAndAlert(env).catch((e) => console.error("usage check", e)));
      // FR-14: tell every player about a new version, within an hour of the deploy (src/announce.ts).
      ctx.waitUntil(announceNewVersion(env, changes).catch((e) => console.error("version announcement", e)));
    } else {
      // Daily: delete lobbies older than 30 days (RULES.md §4.7), old usage-alert records and email counts.
      ctx.waitUntil(deleteExpiredLobbies(env));
      // Usage alerts: daily ones (YYYY-MM-DD) after 7 days, monthly ones (YYYY-MM) after 3 months; email counts after 90 days.
      ctx.waitUntil(env.DB.batch([
        env.DB.prepare("DELETE FROM usage_alerts WHERE (length(day) = 10 AND day < date('now', '-7 days')) OR (length(day) = 7 AND day < strftime('%Y-%m', 'now', '-3 months'))"),
        env.DB.prepare("DELETE FROM email_days WHERE day < date('now', '-90 days')"),
      ]).catch((e) => console.error("usage clean-up", e)));
    }
  },
} satisfies ExportedHandler<Env>;

/** Must match the hourly entry in "triggers" in wrangler.jsonc. */
const HOURLY_CRON = "41 * * * *";
/** Must match the every-5-minutes entry in "triggers" in wrangler.jsonc. */
const TOURNAMENT_CRON = "*/5 * * * *";

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

  // GET /api/health — checks the Worker, D1 and a Durable Object end to end.
  if (url.pathname === "/api/health") {
    // The site's version: the newest entry in the change log (AGENTS.md → Versions).
    const result: Record<string, unknown> = { worker: "ok", version: changes.versions[0].version };

    try {
      const row = await env.DB.prepare(
        "SELECT COUNT(*) AS tables FROM sqlite_master WHERE type = 'table' AND name IN ('players','sessions','games','game_players','login_codes','dice_faces','dice_rolls','chat_channels','chat_members','chat_messages','chat_blocks')",
      ).first<{ tables: number }>();
      result.d1 = row?.tables === 11 ? "ok" : `schema incomplete (${row?.tables ?? 0}/11 tables)`;
    } catch (err) {
      result.d1 = isLimitError(err) ? "daily limit reached" : `error: ${(err as Error).message}`;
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
  // Before handleAuth, which answers every other /api/admin/* path.
  const adminGamesResponse = await handleAdminGames(request, env);
  if (adminGamesResponse) return adminGamesResponse;
  // Tournaments (FR-3, RULES.md §17): /api/tournaments*, /api/admin/tournaments*.
  const tournamentsResponse = await handleTournaments(request, env);
  if (tournamentsResponse) return tournamentsResponse;

  const authResponse = await handleAuth(request, {
    ...env,
    onBanned: (id) => removeBannedPlayer(env, id),
    onRenamed: (id, name) => renameInGames(env, id, name),
    // Deleting an account (§2.6): tournaments first (withdrawing resigns those games), then every other game and lobby.
    onDeleting: async (id) => { await leaveAllTournaments(env, id); await removeBannedPlayer(env, id, "resigned"); },
  });
  if (authResponse) return authResponse;

  // Maps and games: /api/maps*, /api/games* (RULES.md §3, §4). Game state in
  // the GameRoom Durable Objects is only reached through here, after auth.
  const playersResponse = await handlePlayers(request, env);
  if (playersResponse) return playersResponse;

  const lobbyResponse = await handleLobby(request, env);
  if (lobbyResponse) return lobbyResponse;

  // Chat and messages: /api/chat/* (RULES.md §13.1), including the live WebSockets.
  const chatResponse = await handleChat(request, env);
  if (chatResponse) return chatResponse;

  if (url.pathname.startsWith("/api/")) {
    return json({ error: "not found" }, 404);
  }

  return env.ASSETS.fetch(request);
}
