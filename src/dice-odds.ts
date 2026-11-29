// Exact per-roll odds (RULES.md §7.1): attacker 1-3 dice vs defender 1-2, sorted high to low,
// compared in pairs, defender wins ties. Computed by enumerating every roll
// (design/dice/odds.py). Keys: dice sides, then "<attacker dice>v<defender dice>".

export interface MatchupOdds {
  comparisons: 1 | 2;
  attackerWins?: number;
  defenderWins?: number;
  attackerWinsBoth?: number;
  split?: number;
  defenderWinsBoth?: number;
}

export const DICE_ODDS: Record<number, Record<string, MatchupOdds>> = {
  6: {
    "3v2": { comparisons: 2, attackerWinsBoth: 0.371656, split: 0.335777, defenderWinsBoth: 0.292567 },
    "3v1": { comparisons: 1, attackerWins: 0.659722, defenderWins: 0.340278 },
    "2v2": { comparisons: 2, attackerWinsBoth: 0.227623, split: 0.324074, defenderWinsBoth: 0.448302 },
    "2v1": { comparisons: 1, attackerWins: 0.578704, defenderWins: 0.421296 },
    "1v2": { comparisons: 1, attackerWins: 0.25463, defenderWins: 0.74537 },
    "1v1": { comparisons: 1, attackerWins: 0.416667, defenderWins: 0.583333 },
  },
  12: {
    "3v2": { comparisons: 2, attackerWinsBoth: 0.436495, split: 0.319525, defenderWinsBoth: 0.24398 },
    "3v1": { comparisons: 1, attackerWins: 0.706597, defenderWins: 0.293403 },
    "2v2": { comparisons: 2, attackerWinsBoth: 0.279032, split: 0.331019, defenderWinsBoth: 0.38995 },
    "2v1": { comparisons: 1, attackerWins: 0.623843, defenderWins: 0.376157 },
    "1v2": { comparisons: 1, attackerWins: 0.292824, defenderWins: 0.707176 },
    "1v1": { comparisons: 1, attackerWins: 0.458333, defenderWins: 0.541667 },
  },
  100: {
    "3v2": { comparisons: 2, attackerWinsBoth: 0.492484, split: 0.302483, defenderWinsBoth: 0.205033 },
    "3v1": { comparisons: 1, attackerWins: 0.744975, defenderWins: 0.255025 },
    "2v2": { comparisons: 2, attackerWinsBoth: 0.326684, split: 0.3333, defenderWinsBoth: 0.340016 },
    "2v1": { comparisons: 1, attackerWins: 0.66165, defenderWins: 0.33835 },
    "1v2": { comparisons: 1, attackerWins: 0.32835, defenderWins: 0.67165 },
    "1v1": { comparisons: 1, attackerWins: 0.495, defenderWins: 0.505 },
  },
};

/** Chance a roll of k dice (n sides) shows all the same / at least two the same. */
export function patternOdds(n: number, k: number) {
  if (k < 2) return null;
  const allSame = 1 / n ** (k - 1);
  const allDifferent = k === 2 ? (n - 1) / n : ((n - 1) * (n - 2)) / n ** 2;
  return { allSame, atLeastTwoSame: 1 - allDifferent };
}
