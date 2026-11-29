// Turn alerts by email and ntfy (RULES.md §13), following each player's preferences.

import { sendEmail, type EmailEnv } from "./email";
import type { Alert } from "./engine/turns";

export interface AlertEnv extends EmailEnv {
  DB: D1Database;
}

export const SITE_URL = "https://revolutiongame.com";
const NTFY_SERVER = "https://ntfy.sh";

interface Recipient {
  id: number;
  email: string;
  ntfy_topic: string | null;
  alert_email_turn: number;
  alert_email_game_start: number;
  alert_email_game_end: number;
  banned_at: string | null;
}

const PREF: Record<Exclude<Alert["kind"], "round">, keyof Recipient> = {
  turn: "alert_email_turn",
  gameStart: "alert_email_game_start",
  gameEnd: "alert_email_game_end",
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
    `SELECT id, email, ntfy_topic, alert_email_turn, alert_email_game_start, alert_email_game_end, banned_at
     FROM players WHERE id IN (SELECT value FROM json_each(?))`,
  )
    .bind(JSON.stringify([...byPlayer.keys()]))
    .all<Recipient>();

  const link = `${SITE_URL}/game.html?id=${gameId}`;
  await Promise.allSettled(
    results.filter((r) => !r.banned_at).map(async (r) => {
      const mine = byPlayer.get(r.id)!;
      // A turn alert says more than "the game started", so it leads when both come together.
      mine.sort((a, b) => (a.kind === "turn" ? -1 : b.kind === "turn" ? 1 : 0));
      const texts = [...new Set(mine.map((a) => a.text))];
      const jobs: Promise<unknown>[] = [];

      if (mine.some((a) => r[PREF[a.kind]] === 1)) {
        const text = `${texts.join("\n")}\n\nPlay: ${link}\n\nYou can change which alerts you get on your preferences page: ${SITE_URL}/preferences.html`;
        const html = `<!doctype html><html><body style="font-family:Georgia,serif;color:#222;max-width:32rem">
${texts.map((t) => `<p>${escape(t)}</p>`).join("")}
<p><a href="${link}" style="display:inline-block;background:#c8402e;color:#fff;padding:.6rem 1rem;border-radius:6px;text-decoration:none">Open the game</a></p>
<p style="color:#777;font-size:.9em">Change which alerts you get on your <a href="${SITE_URL}/preferences.html">preferences page</a>.</p>
</body></html>`;
        jobs.push(sendEmail(env, r.email, texts[0], text, html));
      }
      if (r.ntfy_topic) {
        jobs.push(fetch(`${NTFY_SERVER}/${r.ntfy_topic}`, {
          method: "POST",
          headers: { Title: "Revolution Game", Tags: "crossed_swords", Click: link },
          body: texts.join("\n"),
        }));
      }
      const out = await Promise.allSettled(jobs);
      for (const o of out) if (o.status === "rejected") console.error("alert failed", r.id, String(o.reason));
    }),
  );
}
