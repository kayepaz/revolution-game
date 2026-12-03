// FR-14: every new version is announced to all players with a System message (RULES.md §13.1),
// from the hourly cron, so within an hour of a deploy. Versions released in the same hour share one message.

import { postToEveryone, type ChatEnv } from "./chat";

export interface ChangeLog {
  versions: { version: string; changes: { type: string; text: string }[] }[];
}

const CHANGES_URL = "https://revolutiongame.com/changes.html";
const HIGHLIGHTS = 3;

/** Compare "0.22.1" and "0.3.0" number by number. */
export function compareVersions(a: string, b: string) {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

/** The message for these versions (newest first): the number, up to 3 highlights (new, then improved, then fixed), the link. */
export function announcementText(versions: ChangeLog["versions"]) {
  const [newest, ...older] = versions;
  const rank = (t: string) => (t === "new" ? 0 : t === "improved" ? 1 : 2);
  const items = versions.flatMap((v) => v.changes).map((c, i) => ({ ...c, i }))
    .sort((a, b) => rank(a.type) - rank(b.type) || a.i - b.i);
  const shown = items.slice(0, HIGHLIGHTS).map((c) => `• ${c.text.length > 200 ? `${c.text.slice(0, 197)}…` : c.text}`);
  const more = items.length - shown.length;
  const also = older.length ? ` (along with ${older.map((v) => v.version).join(", ")})` : "";
  return [`Revolution Game ${newest.version} is out${also}.`, ...shown,
    `${more > 0 ? `…and ${more} more. ` : ""}See what's new: ${CHANGES_URL}`].join("\n");
}

/**
 * Announce the versions since the last one announced (settings.announced_version). The first time ever,
 * only the current version. Claims the version in D1 before posting, so two runs can't both send it.
 */
export async function announceNewVersion(env: ChatEnv, log: ChangeLog): Promise<string | null> {
  const current = log.versions[0];
  if (!current) return null;
  const row = await env.DB.prepare("SELECT value FROM settings WHERE key = 'announced_version'").first<{ value: string }>();
  const last = row?.value ?? null;
  if (last && compareVersions(current.version, last) <= 0) return null;
  const fresh = last ? log.versions.filter((v) => compareVersions(v.version, last) > 0) : [current];

  const claim = last
    ? await env.DB.prepare("UPDATE settings SET value = ? WHERE key = 'announced_version' AND value = ?").bind(current.version, last).run()
    : await env.DB.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('announced_version', ?)").bind(current.version).run();
  if (claim.meta.changes !== 1) return null; // another run got there first

  await postToEveryone(env, announcementText(fresh));
  return current.version;
}
