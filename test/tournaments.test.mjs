// Tournaments (FR-3, RULES.md §17): planning rules, then whole tournaments played through the API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build, fakeWorld } from "./support/fakes.mjs";

const plan = await build("tournament-plan.js");
const { tournamentTick } = await build("tournaments.js");
const ok = (c, msg) => assert.ok(c, msg);

test("tournament planning (§17.2, §17.3)", () => {
  ok(plan.placesProblem("elimination", 4, 16) === null && plan.placesProblem("elimination", 4, 12) !== null, "elimination: 16 fits games of 4, 12 doesn't");
  ok(plan.placesProblem("groups", 4, 16) === null && plan.placesProblem("groups", 4, 18) !== null && plan.placesProblem("groups", 4, 4) !== null, "groups: a multiple of the size, at least 2 groups");
  ok(plan.placesProblem("round_robin", null, 8) === null && plan.placesProblem("round_robin", null, 40) !== null, "round robin: up to 16");
  assert.deepEqual(plan.fit("elimination", 4, 3, 11), { players: 9, tableSize: 3 }, "11 sign-ups for games of 4 (min 3): 9 in games of 3");
  assert.deepEqual(plan.fit("elimination", 4, 4, 11), { players: 4, tableSize: 4 }, "min 4: just one game of 4");
  assert.deepEqual(plan.fit("elimination", 4, 2, 16), { players: 16, tableSize: 4 }, "full: games of 4, not 2 (fewer rounds)");
  ok(plan.fit("elimination", 4, 4, 3) === null, "too few: no tournament");
  assert.deepEqual(plan.fit("groups", 3, 2, 10), { players: 9, tableSize: 3 }, "groups of 3: 10 → 3 groups");
  ok(plan.fit("groups", 4, 2, 7) === null, "groups: needs 2 full groups");
  assert.deepEqual(plan.snake([1, 2, 3, 4, 5, 6, 7, 8], 4), [[1, 8], [2, 7], [3, 6], [4, 5]], "seeds snake across tables");
  ok(plan.pairs([1, 2, 3, 4]).length === 6, "everyone plays everyone");
  ok(JSON.stringify(plan.decide([1, 2, 3], [{ players: [1, 2], winner: 1 }, { players: [1, 3], winner: 1 }, { players: [2, 3], winner: 2 }])) === '{"winner":1}', "most wins");
  ok(JSON.stringify(plan.decide([1, 2, 3, 4], [{ players: [1, 2], winner: 1 }, { players: [3, 4], winner: 3 }, { players: [1, 3], winner: 1 }, { players: [2, 4], winner: 2 }, { players: [1, 4], winner: 4 }, { players: [2, 3], winner: 2 }]))
    === '{"winner":1}', "tie on wins (1 and 2 on 2): head-to-head decides");
  ok(JSON.stringify(plan.decide([1, 2, 3], [{ players: [1, 2], winner: 1 }, { players: [2, 3], winner: 2 }, { players: [3, 1], winner: 3 }])) === '{"playoff":[1,2,3]}', "a circle: playoff");
});

/** A world with an admin (Kaye) and players; helpers to run tournaments. */
async function world(t, names) {
  const w = await fakeWorld();
  t.after(w.restore);
  const ids = {};
  for (const n of names) ids[n] = await w.player(n, { is_admin: n === "Kaye" ? 1 : 0, inactivity_alert_minutes: 0 });
  const nameOf = Object.fromEntries(Object.entries(ids).map(([n, id]) => [id, n]));
  const create = async (fields) => {
    const r = await w.call("Kaye", "POST", "/api/admin/tournaments", {
      tournamentName: "Winter Cup", description: "For fun", map: 3, signupClosesAt: new Date(Date.now() + 86_400_000).toISOString(), ...fields,
    });
    assert.equal(r[0], 201, JSON.stringify(r[1]));
    return r[1].id;
  };
  const view = async (id, who = "Kaye") => (await w.call(who, "GET", `/api/tournaments/${id}`))[1];
  /** Ends a tournament game by having everyone but `winner` resign (last player standing wins, §17.4). */
  const win = async (gameId, winner) => {
    const seats = w.sql.prepare("SELECT player_id FROM game_players WHERE game_id = ?").all(gameId).map((r) => r.player_id);
    for (const p of seats) if (p !== winner) await w.call(nameOf[p], "POST", `/api/games/${gameId}/action`, { type: "resign" });
    await w.settle();
  };
  const playing = (v, kind) => v.games.filter((g) => g.status === "playing" && (!kind || g.kind === kind));
  return { w, ids, nameOf, create, view, win, playing };
}

test("elimination: sign-up, waiting list, start early, rounds, final, winner", async (t) => {
  const { w, ids, create, view, win, playing } = await world(t, ["Kaye", "Mark", "Ann", "Bob", "Cy"]);
  const id = await create({ format: "elimination", size: 2, places: 4 });
  ok(w.sql.prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE body LIKE 'New tournament: Winter Cup%'").get().n === 5, "announced to everyone");
  for (const n of ["Kaye", "Mark", "Ann", "Bob", "Cy"]) assert.equal((await w.call(n, "POST", `/api/tournaments/${id}/signup`, {}))[0], 200);
  let v = await view(id, "Cy");
  ok(v.you.status === "waiting" && v.entries.find((e) => e.name === "Cy").waitingPosition === 1, "5th sign-up: waiting list, position 1");
  await w.call("Ann", "POST", `/api/tournaments/${id}/leave`, {});
  ok((await view(id, "Cy")).you.status === "in", "someone leaves: the waiting list moves up");
  ok((await w.call("Mark", "POST", `/api/admin/tournaments/${id}/start`, {}))[0] === 403, "only admins start early");
  assert.equal((await w.call("Kaye", "POST", `/api/admin/tournaments/${id}/start`, {}))[0], 200);
  await w.settle();
  v = await view(id);
  ok(v.tournament.status === "running" && v.tournament.rounds === 2 && v.games.length === 3, "4 players, games of 2: 2 rounds, 3 games");
  const firsts = playing(v);
  ok(firsts.length === 2 && firsts.every((g) => g.players.length === 2), "round 1: two games started");
  const top = v.entries.find((e) => e.seed === 1), second = v.entries.find((e) => e.seed === 2);
  ok(!firsts.some((g) => g.players.some((p) => p.id === top.id) && g.players.some((p) => p.id === second.id)), "top two seeds start apart");
  const game = w.sql.prepare("SELECT name, config_json FROM games WHERE id = ?").get(firsts[0].gameId);
  ok(game.name === "Winter Cup · Round 1, game 1" && JSON.parse(game.config_json).lastStandingWins && !JSON.parse(game.config_json).anonymous, "tournament game: named, last player standing wins, never anonymous");
  // Round 1: the first player in each game wins.
  for (const g of firsts) await win(g.gameId, g.players[0].id);
  v = await view(id);
  const final = playing(v);
  ok(final.length === 1 && final[0].label === "Final" && final[0].players.map((p) => p.id).sort().join() === firsts.map((g) => g.players[0].id).sort().join(), "winners meet in the final");
  ok(v.entries.filter((e) => e.status === "out").length === 2, "round 1 losers are out");
  await win(final[0].gameId, final[0].players[1].id);
  v = await view(id);
  ok(v.tournament.status === "finished" && v.tournament.winner === final[0].players[1].name, "final's winner wins the tournament");
  ok(v.entries.find((e) => e.status === "winner")?.id === final[0].players[1].id, "winner marked");
  ok(v.log.some((l) => /won the tournament/.test(l.text)) && v.log.some((l) => /Round 1, game 2: .* won/.test(l.text)), "tournament log");
  ok(w.sql.prepare("SELECT COUNT(*) AS n FROM rating_changes").get().n === 6, "tournament games are rated");
  const tg = (await w.call("Mark", "GET", `/api/games?view=all&when=all&tournament=${id}`))[1].games;
  ok(tg.length === 3 && tg.every((g) => g.tournament?.id === id), "games filter: one tournament's games");
  void ids;
});

test("round robin: a three-way tie goes to a playoff; withdrawing", async (t) => {
  const { w, ids, create, view, win, playing } = await world(t, ["Kaye", "Mark", "Ann", "Bob"]);
  const id = await create({ format: "round_robin", places: 3 });
  for (const n of ["Mark", "Ann", "Bob"]) await w.call(n, "POST", `/api/tournaments/${id}/signup`, {});
  // Sign-up closes on the cron.
  w.sql.prepare("UPDATE tournaments SET signup_closes_at = '2000-01-01T00:00:00Z' WHERE id = ?").run(id);
  await tournamentTick(w.env); await w.settle();
  let v = await view(id);
  ok(v.tournament.status === "running" && playing(v).length === 3, "everyone plays everyone: 3 games at once");
  // A circle: Mark beats Ann, Ann beats Bob, Bob beats Mark.
  const beat = { [ids.Mark]: ids.Ann, [ids.Ann]: ids.Bob, [ids.Bob]: ids.Mark };
  for (const g of playing(v)) {
    const [a, b] = g.players.map((p) => p.id);
    await win(g.gameId, beat[a] === b ? a : b);
  }
  v = await view(id);
  ok(v.standings[0].rows.every((r) => r.wins === 1), "standings: one win each");
  const po = playing(v, "playoff");
  ok(po.length === 1 && po[0].players.length === 3 && v.log.some((l) => /tied, so they play a playoff/.test(l.text)), "playoff for the tie");
  // Bob withdraws: his playoff game is resigned.
  assert.equal((await w.call("Bob", "POST", `/api/tournaments/${id}/withdraw`, {}))[0], 200);
  await w.settle();
  v = await view(id);
  ok(v.entries.find((e) => e.name === "Bob").status === "withdrawn" && v.log.some((l) => /Bob withdrew/.test(l.text)), "withdrawn");
  await win(po[0].gameId, ids.Ann);
  v = await view(id);
  ok(v.tournament.status === "finished" && v.tournament.winner === "Ann", "playoff winner wins");
});

test("groups, then a final; too few sign-ups cancels", async (t) => {
  const { w, ids, create, view, win, playing } = await world(t, ["Kaye", "Mark", "Ann", "Bob"]);
  const id = await create({ format: "groups", size: 2, places: 4 });
  for (const n of ["Kaye", "Mark", "Ann", "Bob"]) await w.call(n, "POST", `/api/tournaments/${id}/signup`, {});
  await w.call("Kaye", "POST", `/api/admin/tournaments/${id}/start`, {}); await w.settle();
  let v = await view(id);
  ok(playing(v, "group").length === 2 && v.entries.every((e) => e.group), "2 groups of 2, one game each");
  for (const g of playing(v)) await win(g.gameId, g.players[0].id);
  v = await view(id);
  const final = playing(v, "final");
  ok(final.length === 1 && final[0].players.length === 2, "group winners play the final");
  ok(v.log.some((l) => /Group A: .* goes through to the final/.test(l.text)), "group result logged");
  await win(final[0].gameId, final[0].players[0].id);
  ok((await view(id)).tournament.status === "finished", "final decides it");
  // Too few: one sign-up for an elimination tournament.
  const lonely = await create({ format: "elimination", size: 2, places: 4 });
  await w.call("Mark", "POST", `/api/tournaments/${lonely}/signup`, {});
  ok((await w.call("Kaye", "POST", `/api/admin/tournaments/${lonely}/start`, {}))[0] === 409, "can't start early with too few");
  w.sql.prepare("UPDATE tournaments SET signup_closes_at = '2000-01-01T00:00:00Z' WHERE id = ?").run(lonely);
  await tournamentTick(w.env); await w.settle();
  ok((await view(lonely)).tournament.status === "cancelled", "sign-up closes with too few: cancelled");
  const list = (await w.call("Ann", "GET", "/api/tournaments"))[1].tournaments;
  ok(list.length === 2 && list.some((x) => x.status === "finished" && x.mine), "tournaments list");
  // Admin: extend sign-up and cancel.
  const later = await create({ format: "round_robin", places: 4 });
  ok((await w.call("Kaye", "POST", `/api/admin/tournaments/${later}/extend`, { signupClosesAt: new Date(Date.now() + 9e8).toISOString() }))[0] === 200, "extend");
  ok((await w.call("Kaye", "POST", `/api/admin/tournaments/${later}/cancel`, {}))[0] === 200 && (await view(later)).tournament.status === "cancelled", "cancel");
  void ids;
});
