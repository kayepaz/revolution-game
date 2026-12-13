// Tournament planning (FR-3, RULES.md §17): sizes that fit a format, seeding, pairings and standings.
// Pure functions, so the rules can be tested without a database.

export type Format = "elimination" | "round_robin" | "groups";

export const MAX_ELIMINATION_PLACES = 256;
export const MAX_ROUND_ROBIN_PLACES = 16;
export const MAX_GROUPS = 10; // the final has one player per group, and games have at most 10 players

/** Why `places` doesn't fit the format, or null if it does (checked when an admin creates a tournament). */
export function placesProblem(format: Format, size: number | null, places: number): string | null {
  if (!Number.isInteger(places) || places < 2) return "Places must be a whole number, at least 2.";
  if (format === "round_robin") {
    return places > MAX_ROUND_ROBIN_PLACES ? `Everyone plays everyone: at most ${MAX_ROUND_ROBIN_PLACES} places.` : null;
  }
  if (!size || !Number.isInteger(size) || size < 2 || size > 10) return "Game or group size must be 2 to 10.";
  if (format === "groups") {
    if (places % size !== 0) return `Places must be a multiple of the group size (${size}).`;
    const groups = places / size;
    return groups < 2 || groups > MAX_GROUPS ? `That makes ${groups} groups: there must be 2 to ${MAX_GROUPS}.` : null;
  }
  if (places > MAX_ELIMINATION_PLACES) return `At most ${MAX_ELIMINATION_PLACES} places.`;
  return roundsFor(places, size) ? null : `Places must be the game size multiplied by itself once per round: ${placeSizes(size).join(", ")}.`;
}

/** Place counts that fit an elimination tournament with games of `size`: size, size², size³… */
export function placeSizes(size: number) {
  const out: number[] = [];
  for (let n = size; n <= MAX_ELIMINATION_PLACES; n *= size) out.push(n);
  return out;
}

/** Rounds for `players` in games of `t` (players = t^rounds), or 0 if it doesn't fit. */
export function roundsFor(players: number, t: number) {
  if (t < 2) return 0;
  let rounds = 0, n = players;
  while (n > 1 && n % t === 0) { n /= t; rounds++; }
  return n === 1 ? rounds : 0;
}

export interface Fit {
  players: number;
  /** Elimination: the game size used. Groups: the group size. Round robin: 2. */
  tableSize: number;
}

/**
 * The most of `entrants` that fit the format (§17.2). Elimination may use smaller games, down to
 * `minSize`, as long as every game in a round is the same size; a tie goes to bigger games (fewer rounds).
 * Null if not even the smallest tournament fits.
 */
export function fit(format: Format, size: number | null, minSize: number, entrants: number): Fit | null {
  if (format === "round_robin") return entrants >= 2 ? { players: entrants, tableSize: 2 } : null;
  if (format === "groups") {
    const groups = Math.min(Math.floor(entrants / size!), MAX_GROUPS);
    return groups >= 2 ? { players: groups * size!, tableSize: size! } : null;
  }
  let best: Fit | null = null;
  for (let t = size!; t >= Math.max(2, minSize); t--) {
    for (let n = t; n <= entrants; n *= t) if (!best || n > best.players) best = { players: n, tableSize: t };
  }
  return best;
}

/**
 * Seeded players (best first) into `count` tables or groups, snaking (1, 2, 3, 3, 2, 1, …) so the
 * strongest start apart.
 */
export function snake<T>(seeded: T[], count: number): T[][] {
  const out: T[][] = Array.from({ length: count }, () => []);
  seeded.forEach((p, i) => {
    const lap = Math.floor(i / count), pos = i % count;
    out[lap % 2 === 0 ? pos : count - 1 - pos].push(p);
  });
  return out;
}

/** Every pair, for round robin games. */
export function pairs<T>(players: T[]): [T, T][] {
  const out: [T, T][] = [];
  for (let i = 0; i < players.length; i++) for (let j = i + 1; j < players.length; j++) out.push([players[i], players[j]]);
  return out;
}

export interface PlayedGame {
  players: number[];
  winner: number | null;
}

export interface Standing {
  id: number;
  wins: number;
  played: number;
}

/** Round robin standings: most wins first (ties keep seed order). */
export function standings(players: number[], games: PlayedGame[]): Standing[] {
  const rows = players.map((id) => ({ id, wins: 0, played: 0 }));
  const by = new Map(rows.map((r) => [r.id, r]));
  for (const g of games) {
    for (const id of g.players) { const r = by.get(id); if (r && g.winner !== undefined) r.played++; }
    if (g.winner !== null) { const r = by.get(g.winner); if (r) r.wins++; }
  }
  return [...rows].sort((a, b) => b.wins - a.wins);
}

/**
 * Who wins a finished round robin (or group): the most wins; a tie goes to the games the tied players
 * played against each other; if that doesn't settle it, the players still tied play a playoff (§17.3).
 */
export function decide(players: number[], games: PlayedGame[]): { winner: number } | { playoff: number[] } {
  const table = standings(players, games);
  const top = table.filter((r) => r.wins === table[0].wins).map((r) => r.id);
  if (top.length === 1) return { winner: top[0] };
  const between = games.filter((g) => g.players.every((id) => top.includes(id)));
  const h2h = standings(top, between);
  const still = h2h.filter((r) => r.wins === h2h[0].wins).map((r) => r.id);
  return still.length === 1 ? { winner: still[0] } : { playoff: still };
}
