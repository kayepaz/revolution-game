// Turn alerts by email and ntfy (RULES.md §13), following each player's preferences.

import { activeSince } from "./activity";
import { sendEmail, type EmailEnv } from "./email";
import type { Alert } from "./engine/turns";
import { ntfySend, type NtfyEnv } from "./ntfy";

export interface AlertEnv extends EmailEnv, NtfyEnv {
  DB: D1Database;
}

export const SITE_URL = "https://revolutiongame.com";

interface Recipient {
  id: number;
  email: string;
  ntfy_topic: string | null;
  ntfy_server: string | null;
  ntfy_token_enc: string | null;
  alert_email_turn: number;
  alert_email_game_start: number;
  alert_email_game_end: number;
  alert_ntfy_turn: number;
  alert_ntfy_game_start: number;
  alert_ntfy_game_end: number;
  alert_email_join: number;
  alert_ntfy_join: number;
  banned_at: string | null;
  alert_quiet_when_active: number;
  last_active_at: string | null;
}

/** The preference columns for each alert, by method (the grid on the preferences page). */
const PREF: Record<Exclude<Alert["kind"], "round">, { email: keyof Recipient; ntfy: keyof Recipient }> = {
  turn: { email: "alert_email_turn", ntfy: "alert_ntfy_turn" },
  gameStart: { email: "alert_email_game_start", ntfy: "alert_ntfy_game_start" },
  gameEnd: { email: "alert_email_game_end", ntfy: "alert_ntfy_game_end" },
  join: { email: "alert_email_join", ntfy: "alert_ntfy_join" },
};

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Sends one message per player, merging alerts that arrive together (e.g. game start + first turn). */
export async function sendAlerts(env: AlertEnv, gameId: string, all: Alert[]) {
  // New-round notices only go to the in-game system messages (chat.ts).
  const alerts = all.filter((a): a is Alert & { kind: keyof typeof PREF } => a.kind !== "round");
  if (alerts.length === 0) return;
  const byPlayer = new Map<number, typeof alerts>();
  for (const a of alerts) for (const id of a.players) byPlayer.set(id, [...(byPlayer.get(id) ?? []), a]);

  const { results } = await env.DB.prepare(
    `SELECT id, email, ntfy_topic, ntfy_server, ntfy_token_enc, alert_email_turn, alert_email_game_start, alert_email_game_end, banned_at,
            alert_ntfy_turn, alert_ntfy_game_start, alert_ntfy_game_end, alert_email_join, alert_ntfy_join,
            alert_quiet_when_active, last_active_at
     FROM players WHERE id IN (SELECT value FROM json_each(?))`,
  )
    .bind(JSON.stringify([...byPlayer.keys()]))
    .all<Recipient>();

  const link = `${SITE_URL}/game.html?id=${gameId}`;
  // "Quiet while active": players on the site see these in their System messages instead (§13).
  const since = await activeSince(env);
  const quiet = (r: Recipient) => r.alert_quiet_when_active === 1 && !!r.last_active_at && r.last_active_at > since;
  await Promise.allSettled(
    results.filter((r) => !r.banned_at && !quiet(r)).map(async (r) => {
      const mine = byPlayer.get(r.id)!;
      // A turn alert says more than "the game started", so it leads when both come together.
      mine.sort((a, b) => (a.kind === "turn" ? -1 : b.kind === "turn" ? 1 : 0));
      // Each method only carries the alerts the player turned on for it.
      const textsFor = (method: "email" | "ntfy") => [...new Set(mine.filter((a) => r[PREF[a.kind][method]] === 1).map((a) => a.text))];
      const jobs: Promise<unknown>[] = [];

      let texts = textsFor("email");
      if (texts.length) {
        const text = `${texts.join("\n")}\n\nPlay: ${link}\n\nYou can change which alerts you get on your preferences page: ${SITE_URL}/preferences.html`;
        const html = `<!doctype html><html><body style="font-family:Georgia,serif;color:#222;max-width:32rem">
${texts.map((t) => `<p>${escape(t)}</p>`).join("")}
<p><a href="${link}" style="display:inline-block;background:#c8402e;color:#fff;padding:.6rem 1rem;border-radius:6px;text-decoration:none">Open the game</a></p>
<p style="color:#777;font-size:.9em">Change which alerts you get on your <a href="${SITE_URL}/preferences.html">preferences page</a>.</p>
</body></html>`;
        jobs.push(sendEmail(env, r.email, texts[0], text, html));
      }
      texts = textsFor("ntfy");
      if (r.ntfy_topic && texts.length) {
        jobs.push(ntfySend(env, r, { Title: "Revolution Game", Tags: "crossed_swords", Click: link }, texts.join("\n")));
      }
      const out = await Promise.allSettled(jobs);
      for (const o of out) if (o.status === "rejected") console.error("alert failed", r.id, String(o.reason));
    }),
  );
}

/**
 * In-game inactivity alert (§13): the player is about to time out in their turn.
 * Sent by each method the player turned on, even while they're active: being on the site isn't
 * the same as playing the turn. The in-game countdown and browser notification are
 * on the game page (public/js/play.js).
 */
export async function sendInactivityAlert(env: AlertEnv, gameId: string, playerId: number, text: string) {
  const r = await env.DB.prepare("SELECT id, email, ntfy_topic, ntfy_server, ntfy_token_enc, banned_at, alert_email_inactivity, alert_ntfy_inactivity FROM players WHERE id = ?")
    .bind(playerId).first<{ id: number; email: string; ntfy_topic: string | null; ntfy_server: string | null; ntfy_token_enc: string | null; banned_at: string | null; alert_email_inactivity: number; alert_ntfy_inactivity: number }>();
  if (!r || r.banned_at) return;
  const link = `${SITE_URL}/game.html?id=${gameId}`;
  const html = `<!doctype html><html><body style="font-family:Georgia,serif;color:#222;max-width:32rem">
<p><b>${escape(text)}</b></p>
<p><a href="${link}" style="display:inline-block;background:#c8402e;color:#fff;padding:.6rem 1rem;border-radius:6px;text-decoration:none">Back to the game</a></p>
<p style="color:#777;font-size:.9em">Change or turn off this alert on your <a href="${SITE_URL}/preferences.html">preferences page</a>.</p>
</body></html>`;
  const jobs: Promise<unknown>[] = [];
  if (r.alert_email_inactivity === 1) jobs.push(
    sendEmail(env, r.email, text, `${text}\n\nBack to the game: ${link}\n\nChange or turn off this alert on your preferences page: ${SITE_URL}/preferences.html`, html),
  );
  if (r.ntfy_topic && r.alert_ntfy_inactivity === 1) {
    jobs.push(ntfySend(env, r, { Title: "Revolution Game", Tags: "hourglass", Priority: "high", Click: link }, text));
  }
  for (const o of await Promise.allSettled(jobs)) if (o.status === "rejected") console.error("inactivity alert failed", playerId, String(o.reason));
}
