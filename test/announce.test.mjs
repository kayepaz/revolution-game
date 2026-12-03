// FR-14: new versions announced to every player; FR-23: the welcome message for new players.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build, fakeWorld } from "./support/fakes.mjs";

const ok = (c, msg) => assert.ok(c, msg);
const { announceNewVersion, announcementText, compareVersions } = await build("announce.js");
const log = (...vs) => ({ versions: vs.map(([version, ...texts]) => ({ version, changes: texts.map(([type, text]) => ({ type, text })) })) });

test("version announcements", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  const kaye = await w.player("Kaye"), mark = await w.player("Mark");
  const ann = await w.player("Ann", { banned_at: "2026-11-01T00:00:00Z", ban_reason: "test" });
  const system = (id) => w.sql.prepare(
    "SELECT m.body FROM chat_messages m JOIN chat_channels c ON c.id = m.channel_id WHERE c.kind = 'system' AND c.owner_id = ? ORDER BY m.id",
  ).all(id).map((r) => r.body);

  ok(compareVersions("0.10.0", "0.9.3") > 0 && compareVersions("0.9.3", "0.9.3") === 0 && compareVersions("0.9.3", "0.10.0") < 0, "compares by number");

  // First run ever: only the current version, not the whole history.
  const v1 = log(["0.22.0", ["fixed", "A fix."], ["new", "Replay any turn."], ["improved", "Clearer buttons."]], ["0.21.0", ["new", "Old feature."]]);
  ok(await announceNewVersion(w.env, v1) === "0.22.0", "first run announces the current version");
  let k = system(kaye);
  ok(k.length === 1 && /^Revolution Game 0\.22\.0 is out\.\n• Replay any turn\.\n• Clearer buttons\.\n• A fix\.\nSee what's new: https:\/\/revolutiongame\.com\/changes\.html$/.test(k[0]), `new first, then improved, then fixed: ${JSON.stringify(k[0])}`);
  ok(!/Old feature/.test(k[0]), "older versions aren't announced the first time");
  ok(system(mark).length === 1 && system(ann).length === 0, "everyone but banned players");
  ok(await announceNewVersion(w.env, v1) === null && system(kaye).length === 1, "same version: nothing more");

  // Two releases in the same hour: one message, newest first, at most 3 highlights.
  const v2 = log(["0.23.1", ["fixed", "Fix one."]], ["0.23.0", ["new", "Feature A."], ["new", "Feature B."], ["improved", "Better C."]], ...v1.versions.map((v) => [v.version, ...v.changes.map((c) => [c.type, c.text])]));
  const runs = await Promise.all([announceNewVersion(w.env, v2), announceNewVersion(w.env, v2)]);
  ok(runs.filter(Boolean).length === 1, "two runs at once: only one sends");
  k = system(kaye);
  ok(k.length === 2 && k[1].startsWith("Revolution Game 0.23.1 is out (along with 0.23.0).\n• Feature A.\n• Feature B.\n• Better C.\n…and 1 more. See what's new:"), `merged: ${JSON.stringify(k[1])}`);
  ok(!/0\.22\.0/.test(k[1]), "doesn't repeat what was already announced");

  // The hourly cron sends the real current version.
  const { versions } = JSON.parse(await (await import("node:fs/promises")).readFile(new URL("../public/changes.json", import.meta.url), "utf8"));
  w.sql.prepare("DELETE FROM settings WHERE key = 'announced_version'").run();
  const waits = [];
  await w.worker.scheduled({ cron: "41 * * * *" }, w.env, { waitUntil: (p) => waits.push(p) });
  await Promise.allSettled(waits);
  ok(system(kaye).at(-1).startsWith(`Revolution Game ${versions[0].version} is out.`), "hourly cron announces the live version");

  ok(announcementText(log(["1.0.0", ["new", "x".repeat(300)]]).versions).includes(`${"x".repeat(197)}…`), "long highlights are cut short");
});

test("welcome message for new players", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  let r = await w.call(null, "POST", "/api/auth/signup", { betaPassword: "beta", name: "Newbie", email: "newbie@example.com" });
  ok(r[0] === 200, "sign-up started");
  const code = w.emails.at(-1).subject.match(/(\d{6})/)[1];
  r = await w.call(null, "POST", "/api/auth/verify", { email: "newbie@example.com", code });
  ok(r[0] === 200, "account created");
  const id = w.sql.prepare("SELECT id FROM players WHERE name = 'Newbie'").get().id;
  const msgs = w.sql.prepare(
    "SELECT m.body FROM chat_messages m JOIN chat_channels c ON c.id = m.channel_id WHERE c.kind = 'system' AND c.owner_id = ?",
  ).all(id);
  ok(msgs.length === 1 && msgs[0].body === "Welcome to Revolution Game, Newbie! New to games like this? Getting Started explains how to play: https://revolutiongame.com/getting-started.html", `welcome: ${JSON.stringify(msgs)}`);
  const unread = w.sql.prepare("SELECT last_read_id FROM chat_members m JOIN chat_channels c ON c.id = m.channel_id WHERE c.kind = 'system' AND c.owner_id = ?").get(id);
  ok(unread.last_read_id === 0, "it shows as unread");
  // Logging in again doesn't send another.
  await w.call(null, "POST", "/api/auth/login", { email: "newbie@example.com" });
  await w.call(null, "POST", "/api/auth/verify", { email: "newbie@example.com", code: w.emails.at(-1).subject.match(/(\d{6})/)[1] });
  ok(w.sql.prepare("SELECT COUNT(*) n FROM chat_messages m JOIN chat_channels c ON c.id = m.channel_id WHERE c.owner_id = ?").get(id).n === 1, "only once");
});
