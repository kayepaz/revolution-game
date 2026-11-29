// Site-wide dice statistics (GET /api/stats/dice). Public: no login needed.

import { json } from "./auth";
import { DICE_ODDS, patternOdds } from "./dice-odds";

interface FaceRow { sides: number; face: number; count: number }
interface RollRow { sides: number; att_dice: number; def_dice: number; att_lost: number; def_lost: number; att_pattern: string; def_pattern: string; count: number }

export async function diceStats(env: { DB: D1Database }) {
  const [faces, rolls] = await Promise.all([
    env.DB.prepare("SELECT sides, face, count FROM dice_faces").all<FaceRow>(),
    env.DB.prepare("SELECT * FROM dice_rolls").all<RollRow>(),
  ]);
  const out: Record<number, unknown> = {};
  let totalDice = 0, totalRolls = 0;
  for (const sides of [6, 12, 100]) {
    const f = Array.from({ length: sides }, (_, i) => faces.results.find((r) => r.sides === sides && r.face === i + 1)?.count ?? 0);
    const mine = rolls.results.filter((r) => r.sides === sides);
    const matchups: Record<string, unknown> = {};
    for (const [key, odds] of Object.entries(DICE_ODDS[sides])) {
      const [a, d] = key.split("v").map(Number);
      const rs = mine.filter((r) => r.att_dice === a && r.def_dice === d);
      const n = rs.reduce((x, r) => x + r.count, 0);
      const c = (fn: (r: RollRow) => boolean) => rs.filter(fn).reduce((x, r) => x + r.count, 0);
      matchups[key] = {
        rolls: n,
        expected: odds,
        actual: odds.comparisons === 1
          ? { attackerWins: c((r) => r.def_lost === 1), defenderWins: c((r) => r.att_lost === 1) }
          : { attackerWinsBoth: c((r) => r.def_lost === 2), split: c((r) => r.def_lost === 1), defenderWinsBoth: c((r) => r.att_lost === 2) },
      };
    }
    // Patterns: how often the attacker's 3 dice (or 2) all match, and the defender's 2.
    const pat = (who: "att" | "def", k: number) => {
      const rs = mine.filter((r) => (who === "att" ? r.att_dice : r.def_dice) === k);
      const n = rs.reduce((x, r) => x + r.count, 0);
      const p = (r: RollRow) => (who === "att" ? r.att_pattern : r.def_pattern);
      return {
        rolls: n,
        allSame: rs.filter((r) => p(r) === "same").reduce((x, r) => x + r.count, 0),
        atLeastTwoSame: rs.filter((r) => p(r) === "same" || p(r) === "pair").reduce((x, r) => x + r.count, 0),
        expected: patternOdds(sides, k),
      };
    };
    const dice = f.reduce((x, y) => x + y, 0), n = mine.reduce((x, r) => x + r.count, 0);
    totalDice += dice; totalRolls += n;
    out[sides] = { dice, rolls: n, faces: f, matchups, patterns: { attacker3: pat("att", 3), attacker2: pat("att", 2), defender2: pat("def", 2) } };
  }
  return json({ totalDice, totalRolls, bySides: out }, 200, { "cache-control": "public, max-age=60" });
}
