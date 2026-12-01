// Admins list games and delete them, with everything that came from them (RULES.md §2.4).
import { test } from "node:test";
import assert from "node:assert/strict";
import { build, fakeWorld } from "./support/fakes.mjs";

const { mapById } = await build("maps.js");
const ok = (c, msg) => assert.ok(c, msg);

test("admin deletes a game and everything from it", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  const { call, sql, settle } = w;
  const kaye = await w.player("Kaye", { is_admin: 1, inactivity_alert_minutes: 0 });
  const mark = await w.player("Mark", { inactivity_alert_minutes: 0 });
  const names = { [kaye]: "Kaye", [mark]: "Mark" };
  const act = (who, g, a) => call(who, "POST", `/api/games/${g}/action`, a);
  const count = (q, ...b) => sql.prepare(q).get(...b).n;

  // A game that gets played a bit: attacks (dice stats), chat, System messages.
  let r = await call("Kaye", "POST", "/api/games", { name: "Doomed war", map: 3, minPlayers: 2, maxPlayers: 2, attacksPerTurn: 100 });
  const g = r[1].game.id;
  await call("Mark", "POST", `/api/games/${g}/join`); await settle();
  // A second game that must be left alone.
  r = await call("Mark", "POST", "/api/games", { name: "Safe war", map: 3, minPlayers: 2, maxPlayers: 2 });
  const keep = r[1].game.id;
  await call("Kaye", "POST", `/api/games/${keep}/join`); await settle();
  await call("Kaye", "POST", "/api/chat/messages", { game: keep, body: "this stays" });

  const map = mapById(3);
  let b = (await call("Kaye", "GET", `/api/games/${g}/board`))[1];
  const pid = b.turn.player, who = names[pid];
  await act(who, g, { type: "endCards" });
  b = (await call("Kaye", "GET", `/api/games/${g}/board`))[1];
  const mine = Object.entries(b.countries).filter(([, c]) => c.owner === pid).map(([k]) => Number(k));
  const from = mine.find((c) => map.neighbours[c].some((n) => b.countries[n].owner !== pid));
  await act(who, g, { type: "place", country: from, count: b.turn.pool });
  await act(who, g, { type: "endReinforce" });
  for (let i = 0; i < 3; i++) {
    b = (await call(who, "GET", `/api/games/${g}/board`))[1];
    if (b.turn.pendingMove) { await act(who, g, { type: "move", count: 0 }); continue; }
    const to = map.neighbours[from].find((n) => b.countries[n].owner !== pid);
    if (to === undefined || b.countries[from].troops < 2) break; // (country 0 is a real country)
    await act(who, g, { type: "attack", from, to, dice: Math.min(3, b.countries[from].troops - 1) });
  }
  b = (await call(who, "GET", `/api/games/${g}/board`))[1];
  if (b.turn.pendingMove) await act(who, g, { type: "move", count: 0 });
  await act(who, g, { type: "endAttack" }); await settle();
  const rolls = count("SELECT COALESCE(SUM(count), 0) AS n FROM dice_rolls");
  ok(rolls > 0, `some rolls recorded in the dice stats: ${rolls}`);
  await call("Mark", "POST", "/api/chat/messages", { game: g, body: "good luck" });
  ok(count("SELECT COUNT(*) AS n FROM chat_messages WHERE game_id = ?", g) > 0, "System messages about the game exist");

  // Pretend it finished, as recordResult would have: Mark won.
  sql.prepare("UPDATE games SET status = 'finished', winner_id = ? WHERE id = ?").run(mark, g);
  sql.prepare("UPDATE game_players SET result = CASE player_id WHEN ? THEN 'won' ELSE 'lost' END WHERE game_id = ?").run(mark, g);
  sql.prepare("UPDATE players SET games_played = games_played + 1, wins = wins + (id = ?), losses = losses + (id != ?) WHERE id IN (?, ?)").run(mark, mark, kaye, mark);
  // Earlier games keep their stats.
  sql.prepare("UPDATE players SET games_played = games_played + 5, wins = wins + 2, losses = losses + 3").run();

  // The list.
  ok((await call("Mark", "GET", "/api/admin/games"))[0] === 403, "admins only");
  r = await call("Kaye", "GET", "/api/admin/games");
  const listed = r[1].games.find((x) => x.id === g);
  ok(listed && listed.name === "Doomed war" && listed.players.length === 2 && listed.messages === 1 && listed.winner === "Mark", "listed with players, chat count and winner");
  ok(r[1].games.some((x) => x.id === keep), "every game is listed");

  // Delete it.
  const page = w.watch(g, mark);
  ok((await call("Mark", "POST", `/api/admin/games/${g}/delete`, { confirm: "Doomed war" }))[0] === 403, "only admins delete");
  ok((await call("Kaye", "POST", `/api/admin/games/${g}/delete`, { confirm: "Wrong name" }))[0] === 400, "needs the game's name");
  r = await call("Kaye", "POST", `/api/admin/games/${g}/delete`, { confirm: "Doomed war" });
  ok(r[0] === 200 && r[1].deleted.name === "Doomed war", "deleted");

  ok(!sql.prepare("SELECT 1 FROM games WHERE id = ?").get(g), "game gone");
  ok(count("SELECT COUNT(*) AS n FROM game_players WHERE game_id = ?", g) === 0, "seats gone");
  ok(count("SELECT COUNT(*) AS n FROM chat_channels WHERE game_id = ?", g) === 0, "game chat gone");
  ok(count("SELECT COUNT(*) AS n FROM chat_messages WHERE game_id = ?", g) === 0, "System messages about it gone");
  ok(count("SELECT COUNT(*) AS n FROM chat_messages WHERE body = 'good luck'") === 0, "its chat messages gone");
  ok(count("SELECT COUNT(*) AS n FROM chat_messages WHERE body = 'this stays'") === 1, "other games' chat untouched");
  ok(count("SELECT COALESCE(SUM(count), 0) AS n FROM dice_rolls") === 0 && count("SELECT COALESCE(SUM(count), 0) AS n FROM dice_faces") === 0, "its rolls taken out of the dice stats");
  const st = (id) => sql.prepare("SELECT games_played, wins, losses FROM players WHERE id = ?").get(id);
  ok(JSON.stringify(st(mark)) === JSON.stringify({ games_played: 5, wins: 2, losses: 3 }), `Mark's win taken back: ${JSON.stringify(st(mark))}`);
  ok(JSON.stringify(st(kaye)) === JSON.stringify({ games_played: 5, wins: 2, losses: 3 }), `Kaye's loss taken back: ${JSON.stringify(st(kaye))}`);
  ok(page.some((p) => p.type === "deleted"), "open game pages are told it's gone");
  ok(!w.alarms.has(g) || w.alarms.get(g) === null, "its timers are stopped");
  ok((await call("Kaye", "GET", `/api/games/${g}`))[0] === 404, "the game page now says it doesn't exist");
  ok((await call("Kaye", "POST", `/api/admin/games/${g}/delete`, { confirm: "Doomed war" }))[0] === 404, "deleting twice: not found");
  r = await call("Kaye", "GET", `/api/games/${keep}/board`);
  ok(r[0] === 200 && r[1].stage === "playing", "the other game still plays");
});
