// Ratings (FR-7, RULES.md §13.4): finishing places from the log, and pairwise Elo.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build } from "./support/fakes.mjs";

const { placesFromLog, rateGame, signed, START_RATING } = await build("ratings.js");
const ok = (c, msg) => assert.ok(c, msg);

test("finishing places from the log", () => {
  // 4 players: 3 resigns, then 2 is knocked out, then 3 (passive) is conquered, then 4 is knocked out; 1 wins.
  const log = [
    { type: "start" }, { type: "resigned", players: [3] }, { type: "eliminated", players: [2, 1] },
    { type: "eliminated", players: [3, 4] }, { type: "eliminated", players: [4, 1] }, { type: "won", players: [1] },
  ];
  const p = placesFromLog(log, [1, 2, 3, 4], 1);
  ok(p.get(1) === 1 && p.get(4) === 2 && p.get(2) === 3 && p.get(3) === 4, `resigning counts as going out then: ${JSON.stringify([...p])}`);
  ok(placesFromLog(log, [1, 2, 3, 4], null) === null, "no winner: not rated");
  ok(placesFromLog([{ type: "won", players: [1] }], [1, 2], 1) === null, "a place that can't be told: not rated");
  ok(placesFromLog([{ type: "removed", players: [2] }, { type: "banned", players: [3] }, { type: "eliminated", players: [2, 1] }, { type: "eliminated", players: [3, 1] }], [1, 2, 3], 1).get(3) === 2,
    "removed and banned count as going out");
});

test("pairwise Elo", () => {
  const even = rateGame([{ id: 1, rating: 1500, games: 0, place: 1 }, { id: 2, rating: 1500, games: 0, place: 2 }]);
  ok(Math.round(even.get(1)) === 1520 && Math.round(even.get(2)) === 1480, "2 new players: ±20 (K 40)");
  const settled = rateGame([{ id: 1, rating: 1500, games: 10, place: 1 }, { id: 2, rating: 1500, games: 10, place: 2 }]);
  ok(Math.round(settled.get(1)) === 1510, "after 10 rated games: K 20");
  const four = rateGame([1, 2, 3, 4].map((id) => ({ id, rating: 1500, games: 20, place: id })));
  ok(Math.round(four.get(1)) === 1510 && Math.round(four.get(4)) === 1490, "K shared across opponents: a 4-player win is worth the same as a 2-player one");
  ok(Math.abs([...four.values()].reduce((a, b) => a + b, 0) - 6000) < 1e-9, "equal K: ratings add up");
  const upset = rateGame([{ id: 1, rating: 1300, games: 20, place: 1 }, { id: 2, rating: 1700, games: 20, place: 2 }]);
  ok(upset.get(1) - 1300 > 18, "beating a much stronger player counts for more");
  ok(START_RATING === 1500 && signed(18.4) === "+18" && signed(-7) === "−7" && signed(0.2) === "±0", "start and signs");
});
