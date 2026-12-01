// FR-5 (join alerts), FR-6 (7-day default timers) and FR-2 (the replay since your last turn).
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeWorld } from "./support/fakes.mjs";

const ok = (c, msg) => assert.ok(c, msg);

test("someone joined your game: alert to the creator", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  const { call, emails, pushes, hubPushes, settle } = w;
  const kaye = await w.player("Kaye", { ntfy_topic: "kaye-topic" });
  await w.player("Mark");
  await w.player("Ann", { alert_email_join: 0 });

  let r = await call("Kaye", "POST", "/api/games", { name: "Weekend Game", map: 3, minPlayers: 2, maxPlayers: 3 });
  const g = r[1].game.id;
  ok(r[1].game.config.skipTimerDays === 7 && r[1].game.config.turnTimerDays === 7, "FR-6: timers default to 7 days");
  ok(emails.length === 0, "creating a game alerts nobody");
  await call("Mark", "POST", `/api/games/${g}/join`); await settle();
  ok(emails.length === 1 && emails[0].to === "kaye@example.com" && emails[0].subject === "Mark joined Weekend Game (2 of 3 seats filled).", `email: ${emails.map((e) => e.subject)}`);
  ok(pushes.some((p) => p.url.endsWith("/kaye-topic") && /Mark joined Weekend Game/.test(p.body)), "and ntfy");
  ok(hubPushes.some((p) => p.player === kaye && p.notice === "join" && /Mark joined/.test(p.message.body)), "and a System message, marked for the browser alert");

  // Anonymous games don't say who; and each method follows the grid.
  emails.splice(0);
  r = await call("Ann", "POST", "/api/games", { name: "Masked Game", map: 3, minPlayers: 2, maxPlayers: 3, anonymous: true });
  const a = r[1].game.id;
  await call("Kaye", "POST", "/api/games", { name: "x", map: 3, minPlayers: 2, maxPlayers: 2 }).catch(() => {});
  await call("Mark", "POST", `/api/games/${a}/join`); await settle();
  ok(!emails.some((e) => e.to === "ann@example.com"), "Ann turned join emails off");
  const annSys = (await call("Ann", "GET", "/api/chat/messages"))[1].messages.find((m) => /joined Masked Game/.test(m.body));
  ok(annSys && annSys.body === "A player joined Masked Game (2 of 3 seats filled)." , `anonymous: doesn't say who (${annSys?.body})`);

  r = await call("Kaye", "POST", "/api/me/preferences", { alerts: { join: { email: false, ntfy: false } } });
  ok(r[1].player.alerts.join.email === false && r[1].player.alerts.join.browser === true, "join row in the alerts grid");
});

test("replay: what happened since your last turn", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  const { call, settle } = w;
  const kaye = await w.player("Kaye", { inactivity_alert_minutes: 0 });
  const mark = await w.player("Mark", { inactivity_alert_minutes: 0 });
  await w.player("Ann");
  const names = { [kaye]: "Kaye", [mark]: "Mark" };
  let r = await call("Kaye", "POST", "/api/games", { name: "Replay war", map: 3, minPlayers: 2, maxPlayers: 2 });
  const g = r[1].game.id;
  await call("Mark", "POST", `/api/games/${g}/join`); await settle();

  // Play: first player's turn, then the second's (place everything on one country, end turn).
  const playTurn = async () => {
    let b = (await call("Kaye", "GET", `/api/games/${g}/board`))[1];
    const pid = b.turn.player, who = names[pid];
    await call(who, "POST", `/api/games/${g}/action`, { type: "endCards" });
    b = (await call("Kaye", "GET", `/api/games/${g}/board`))[1];
    const mine = Number(Object.entries(b.countries).find(([, c]) => c.owner === pid)[0]);
    await call(who, "POST", `/api/games/${g}/action`, { type: "place", country: mine, count: b.turn.pool });
    await call(who, "POST", `/api/games/${g}/action`, { type: "endTurn" });
    await settle();
    return { pid, who, mine };
  };
  const first = await playTurn();
  const second = await playTurn();
  // Now it's the first player's turn again: their replay is the second player's turn, not their own.
  r = await call(first.who, "GET", `/api/games/${g}/replay`);
  ok(r[0] === 200, `replay loads: ${r[0]} ${JSON.stringify(r[1])}`);
  const es = r[1].entries;
  ok(es.some((e) => e.type === "place" && e.players[0] === second.pid), "includes the other player's moves");
  ok(!es.some((e) => e.players?.[0] === first.pid && e.type === "place"), "not my own last turn");
  ok(es.every((e, i) => i === 0 || e.seq > es[i - 1].seq), "oldest first");
  ok((await call("Ann", "GET", `/api/games/${g}/replay`))[0] === 403, "only players have a replay");
});
