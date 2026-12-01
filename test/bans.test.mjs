// Banning a player (RULES.md §2.4): passive at once in started games, out of lobbies
// they joined, lobbies they created cancelled; counts as a loss ("removed").
import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeWorld } from "./support/fakes.mjs";
import { turns, game, act, ok } from "./support/engine.mjs";

const { goPassive, newCtx } = turns;

test("ban: passive in every kind of game state (engine)", () => {
  // Sequential, during their own turn: the turn passes on.
  const { s } = game({}, 3);
  const [a, b] = s.turnOrder;
  ok(goPassive(s, a, "banned", newCtx()) && s.turn.player === b, "banned mid-turn: next player's turn");
  const pa = s.players.find((p) => p.id === a);
  ok(pa.status === "passive" && pa.passiveReason === "banned", "status passive, reason banned");
  ok(!goPassive(s, a, "banned", newCtx()), "banning twice changes nothing");
  // Draft, on their pick: picks become random.
  const { s: d } = game({ assignment: "draft" }, 2);
  goPassive(d, d.turnOrder[0], "banned", newCtx());
  ok(d.turn.player === d.turnOrder[1] && d.draft.next >= 1, "draft: banned player's pick made at random, next picker up");
  // Non-sequential: the last player the round waited for is banned → next round.
  const { s: n } = game({ turnMode: "nonsequential" }, 2);
  const [x, y] = n.turnOrder;
  act(n, x, { type: "start" });
  act(n, x, { type: "endCards" });
  act(n, x, { type: "place", country: Object.entries(n.countries).find(([, c]) => c.owner === x)[0] * 1, count: n.turn.pool });
  act(n, x, { type: "endTurn" });
  // y is the only one left; with x active, banning y leaves x as the only active player
  goPassive(n, y, "banned", newCtx());
  ok(n.turn.round === 2 && n.stage === "playing", "non-sequential: round ends when the last waiting player is banned");
});

test("ban through the admin API", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  const { call, sql, settle } = w;
  const kaye = await w.player("Kaye", { is_admin: 1 });
  const mark = await w.player("Mark");
  await w.player("Ann"); await w.player("Bob");

  // A started 3-player game with Mark in it.
  let r = await call("Kaye", "POST", "/api/games", { name: "Big war", map: 3, minPlayers: 3, maxPlayers: 3 });
  const g = r[1].game.id;
  await call("Mark", "POST", `/api/games/${g}/join`); await call("Ann", "POST", `/api/games/${g}/join`); await settle();
  // A lobby Mark created (Bob joined), and one Mark joined.
  r = await call("Mark", "POST", "/api/games", { name: "Mark's lobby", minPlayers: 2, maxPlayers: 4 });
  const own = r[1].game.id;
  await call("Bob", "POST", `/api/games/${own}/join`);
  r = await call("Ann", "POST", "/api/games", { name: "Ann's lobby", minPlayers: 2, maxPlayers: 4 });
  const joined = r[1].game.id;
  await call("Mark", "POST", `/api/games/${joined}/join`);

  r = await call("Kaye", "POST", `/api/admin/players/${mark}/ban`, { reason: "Testing" }); await settle();
  assert.equal(r[0], 200);
  const b = (await call("Kaye", "GET", `/api/games/${g}/board`))[1];
  const pm = b.players.find((p) => p.id === mark);
  ok(pm.status === "passive" && pm.passiveReason === "banned" && b.log.some((l) => l.type === "banned"), "started game: Mark passive (banned), logged");
  ok(b.turn.player !== mark, "it isn't Mark's turn any more");
  ok((await call("Bob", "GET", `/api/games/${own}`))[0] === 404, "Mark's own lobby cancelled");
  const j = (await call("Ann", "GET", `/api/games/${joined}`))[1].game;
  ok(j.players.length === 1 && j.players[0].name === "Ann", "Mark removed from the lobby he joined");
  ok(sql.prepare("SELECT COUNT(*) AS n FROM sessions WHERE player_id = ?").get(mark).n === 0, "Mark logged out");

  // End the game: everyone else resigns → no winner; Mark's result is "removed" (a loss).
  for (const n of ["Kaye", "Ann"]) await call(n, "POST", `/api/games/${g}/action`, { type: "resign" });
  await settle();
  const res = sql.prepare("SELECT result FROM game_players WHERE game_id = ? AND player_id = ?").get(g, mark).result;
  const st = sql.prepare("SELECT losses FROM players WHERE id = ?").get(mark);
  ok(res === "removed" && st.losses === 1, `Mark's result: ${res}, losses ${st.losses}`);
  void kaye;
});
