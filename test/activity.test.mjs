// Who's active, the players list, "quiet while active" and in-game inactivity alerts
// (RULES.md §2.5, §13).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeWorld } from "./support/fakes.mjs";

const ok = (c, msg) => assert.ok(c, msg);
const MIN = 60_000;

test("active flag, players list and admin setting", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  const { call, sql } = w;
  const kaye = await w.player("Kaye", { is_admin: 1 });
  const mark = await w.player("Mark", { games_played: 4, wins: 3, losses: 1 });
  await w.player("Ann");
  await w.player("Zed", { banned_at: "2026-11-01T00:00:00Z" });
  const lastActive = (id) => sql.prepare("SELECT last_active_at FROM players WHERE id = ?").get(id).last_active_at;

  ok((await call("Mark", "POST", "/api/me/active", {}))[0] === 200, "heartbeat");
  ok(lastActive(mark) === new Date(w.now).toISOString(), "last active recorded");
  w.now += 30_000;
  await call("Mark", "POST", "/api/me/active", {});
  ok(lastActive(mark) === new Date(w.now - 30_000).toISOString(), "not rewritten more than once a minute");
  ok(lastActive(kaye) === null, "reading pages in the background doesn't count");
  await call("Kaye", "GET", "/api/players");
  ok(lastActive(kaye) === null, "still not active after a GET");

  let r = await call("Kaye", "GET", "/api/players");
  const byName = (n) => r[1].players.find((p) => p.name === n);
  ok(r[1].activeMinutes === 15, "default window: 15 minutes");
  ok(byName("Mark").active && !byName("Ann").active, "Mark active, Ann not");
  ok(byName("Kaye").active, "you always show as active on the players page (opening it is an action)");
  ok(byName("Mark").played === 4 && byName("Mark").won === 3 && byName("Mark").lost === 1, "stats");
  ok(!byName("Zed"), "banned players aren't listed");
  ok(r[1].players.findIndex((p) => p.name === "Ann") > r[1].players.findIndex((p) => p.name === "Mark"), "active players first");
  ok(byName("Kaye").me === true, "you're marked");

  w.now += 16 * MIN;
  r = await call("Kaye", "GET", "/api/players");
  ok(!byName("Mark").active && byName("Mark").lastActiveAt, "inactive after 15 minutes, last active still shown");

  ok((await call("Mark", "POST", "/api/admin/settings", { activeMinutes: 30 }))[0] === 403, "admins only");
  ok((await call("Kaye", "POST", "/api/admin/settings", { activeMinutes: 0 }))[0] === 400, "1–1440 minutes");
  r = await call("Kaye", "POST", "/api/admin/settings", { activeMinutes: 30 });
  ok(r[1].activeMinutes === 30, "window changed");
  r = await call("Kaye", "GET", "/api/players");
  ok(byName("Mark").active && r[1].activeMinutes === 30, "Mark active again with a 30-minute window");

  // Moves and messages count as activity.
  const ann = sql.prepare("SELECT id FROM players WHERE name='Ann'").get().id;
  await call("Ann", "POST", "/api/chat/direct", { player: kaye });
  const dm = (await call("Ann", "POST", "/api/chat/direct", { player: kaye }))[1].channel.id;
  await call("Ann", "POST", "/api/chat/messages", { channel: dm, body: "hi" });
  ok(lastActive(ann) === new Date(w.now).toISOString(), "sending a message counts");
  ok((await call(null, "GET", "/api/players"))[0] === 401, "players list needs a login");
});

test("quiet while active, and preferences", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  const { call, emails, settle } = w;
  await w.player("Kaye");
  const mark = await w.player("Mark", { ntfy_topic: "mark-topic" });

  let r = await call("Mark", "POST", "/api/me/preferences", { inactivityAlertMinutes: 61 });
  ok(r[0] === 400, "inactivity alert 0–60");
  r = await call("Mark", "POST", "/api/me/preferences", { quietWhenActive: true, inactivityAlertMinutes: 0 });
  ok(r[1].player.quietWhenActive === true && !r[1].player.alerts.inactivity.email && !r[1].player.alerts.inactivity.ntfy, "saved (0 turns the inactivity alert off)");

  const dm = (await call("Kaye", "POST", "/api/chat/direct", { player: mark }))[1].channel.id;
  await call("Mark", "POST", "/api/me/active", {});
  await call("Kaye", "POST", "/api/chat/messages", { channel: dm, body: "You there?" });
  ok(emails.length === 0, "no DM email while Mark is active");
  w.now += 16 * 60_000;
  await call("Kaye", "POST", "/api/chat/messages", { channel: dm, body: "Hello?" });
  ok(emails.length === 1 && emails[0].to === "mark@example.com", `emailed once he is inactive: ${JSON.stringify(emails.map((e) => [e.to, e.subject]))}`);

  // Game alerts too.
  emails.splice(0);
  await call("Mark", "POST", "/api/me/active", {});
  r = await call("Kaye", "POST", "/api/games", { name: "Quiet war", map: 3, minPlayers: 2, maxPlayers: 2 });
  await call("Mark", "POST", `/api/games/${r[1].game.id}/join`); await settle();
  ok(!emails.some((e) => e.to === "mark@example.com"), "no game emails while active");
  ok(emails.some((e) => e.to === "kaye@example.com"), "Kaye (quiet off) still emailed");
});

test("in-game inactivity alerts", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  const { call, emails, pushes, alarms, settle } = w;
  const kaye = await w.player("Kaye", { ntfy_topic: "kaye-topic" }); // default: 5 minutes before
  const mark = await w.player("Mark", { inactivity_alert_minutes: 10 });

  // Sequential: alert 5 (or 10) minutes before the turn timer, then the timer itself.
  let r = await call("Kaye", "POST", "/api/games", { name: "Slow war", map: 3, minPlayers: 2, maxPlayers: 2, skipTimerDays: 1, maxConsecutiveSkips: 0 });
  const g = r[1].game.id;
  await call("Mark", "POST", `/api/games/${g}/join`); await settle();
  let b = (await call("Kaye", "GET", `/api/games/${g}/board`))[1];
  const first = b.turn.player, mins = first === kaye ? 5 : 10, who = first === kaye ? "kaye" : "mark";
  ok(alarms.get(g) === Date.parse(b.turn.deadline) - mins * 60_000, `alarm ${mins} minutes before the turn timer`);
  emails.splice(0); pushes.splice(0);
  await w.fireAlarm(g);
  ok(emails.length === 1 && emails[0].to === `${who}@example.com` && emails[0].subject === `Your turn in Slow war times out in ${mins} minutes.`, `inactivity email: ${emails.map((e) => e.subject)}`);
  ok(first !== kaye || pushes.some((p) => p.url.endsWith("/kaye-topic")), "and ntfy");
  const sys = (await call(first === kaye ? "Kaye" : "Mark", "GET", "/api/chat/messages"))[1].messages;
  ok(sys.some((m) => /times out in/.test(m.body) && m.author === null), "and a System message");
  ok(alarms.get(g) === Date.parse(b.turn.deadline), "next alarm: the timer itself");
  b = (await call("Kaye", "GET", `/api/games/${g}/board`))[1];
  ok(b.turn.player === first, "still their turn");
  await w.fireAlarm(g);
  ok(emails.filter((e) => /times out/.test(e.subject)).length === 1, "alert sent once per timeout");

  // Non-sequential: the 15-minute idle lock (alert at most 14 minutes before).
  r = await call("Kaye", "POST", "/api/games", { name: "Busy war", map: 3, minPlayers: 2, maxPlayers: 2, turnMode: "nonsequential", turnTimerDays: 1 });
  const n = r[1].game.id;
  await call("Mark", "POST", `/api/games/${n}/join`); await settle();
  await call("Kaye", "POST", `/api/games/${n}/action`, { type: "start" });
  b = (await call("Kaye", "GET", `/api/games/${n}/board`))[1];
  ok(b.turn.player === kaye && b.turn.lockExpires, "Kaye holds the lock");
  ok(alarms.get(n) === Date.parse(b.turn.lockExpires) - 5 * 60_000, "alarm 5 minutes before the idle lock");
  emails.splice(0);
  await w.fireAlarm(n);
  ok(emails.length === 1 && /idle in your turn in Busy war\. It ends in 5 minutes/.test(emails[0].subject), `idle email: ${emails.map((e) => e.subject)}`);
  void mark;
});

test("alerts grid: each alert on or off per method", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  const { call, emails, pushes, settle, alarms } = w;
  await w.player("Kaye", { ntfy_topic: "kaye-topic" });
  const mark = await w.player("Mark", { ntfy_topic: "mark-topic" });

  let r = await call("Kaye", "GET", "/api/me");
  const all = r[1].player.alerts;
  ok(Object.values(all).every((m) => m.email && m.ntfy && m.browser), "everything on by default, browser too");
  r = await call("Kaye", "POST", "/api/me/preferences", { alerts: { dm: { browser: false } } });
  ok(r[1].player.alerts.dm.browser === false && r[1].player.alerts.dm.email === true, "browser switch saved on its own");

  // Kaye: game start by ntfy only, turns by email only. Mark: DMs by ntfy only.
  r = await call("Kaye", "POST", "/api/me/preferences", { alerts: { gameStart: { email: false }, turn: { ntfy: false }, inactivity: { email: false, ntfy: false, browser: false } } });
  ok(r[1].player.alerts.gameStart.email === false && r[1].player.alerts.gameStart.ntfy === true && r[1].player.alerts.gameEnd.email === true, "only the cells sent change");
  await call("Mark", "POST", "/api/me/preferences", { alerts: { dm: { email: false, ntfy: true }, inactivity: { email: false, ntfy: false, browser: false } } });

  r = await call("Kaye", "POST", "/api/games", { name: "Grid war", map: 3, minPlayers: 2, maxPlayers: 2 });
  const g = r[1].game.id;
  await call("Mark", "POST", `/api/games/${g}/join`); await settle();
  const b = (await call("Kaye", "GET", `/api/games/${g}/board`))[1];
  const kayeFirst = b.players.find((p) => p.name === "Kaye").id === b.turn.player;
  const kayeMail = emails.filter((e) => e.to === "kaye@example.com");
  const kayePush = pushes.filter((p) => p.url.endsWith("/kaye-topic"));
  ok(!kayeMail.some((e) => /has started/.test(e.text) && !/turn/i.test(e.subject)), "no game-start email for Kaye");
  ok(kayePush.some((p) => /has started/.test(p.body)), "game start by ntfy");
  ok(!kayePush.some((p) => /your turn/i.test(p.body)), "turn alert not by ntfy");
  ok(!kayeFirst || kayeMail.some((e) => /your turn/i.test(e.subject)), "turn alert by email");
  ok(!alarms.has(g) || alarms.get(g) === Date.parse(b.turn.deadline), "both players' inactivity alerts off: the alarm is just the timer");

  emails.splice(0); pushes.splice(0);
  const dm = (await call("Kaye", "POST", "/api/chat/direct", { player: mark }))[1].channel.id;
  await call("Kaye", "POST", "/api/chat/messages", { channel: dm, body: "Hi Mark" });
  ok(emails.length === 0 && pushes.some((p) => p.url.endsWith("/mark-topic") && p.body === "Hi Mark"), "DM by ntfy only");

  // Browser-only inactivity alert: still scheduled (the System notice carries it to open pages), but no email or ntfy.
  // Both players are set up the same way, so the check runs whoever is dealt the first turn.
  for (const who of ["Kaye", "Mark"]) {
    await call(who, "POST", "/api/me/preferences", { alerts: { inactivity: { email: false, ntfy: false, browser: true } } });
  }
  r = await call("Mark", "POST", "/api/games", { name: "Browser war", map: 3, minPlayers: 2, maxPlayers: 2 });
  const bg = r[1].game.id;
  await call("Kaye", "POST", `/api/games/${bg}/join`); await settle();
  const bb = (await call("Mark", "GET", `/api/games/${bg}/board`))[1];
  const first = bb.turn.player, topic = first === mark ? "/mark-topic" : "/kaye-topic";
  ok(alarms.get(bg) === Date.parse(bb.turn.deadline) - 5 * 60_000, "browser-only: alert still scheduled");
  emails.splice(0); pushes.splice(0); w.hubPushes.splice(0);
  await w.fireAlarm(bg);
  ok(emails.length === 0 && !pushes.some((p) => p.url.endsWith(topic)), "browser-only: no email or ntfy");
  ok(w.hubPushes.some((p) => p.player === first && p.notice === "inactivity"), "the System notice goes to their open pages, marked inactivity");
});
