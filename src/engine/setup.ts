// Game start (RULES.md §4.1, §4.2, §8.1, §8.5).

import type { GameConfig } from "../config";
import { MAPS, mapById, type MapRules } from "../maps";
import { pick, shuffle } from "../rng";
import type { Card, CountryState, DiceSides, GameState, StatePlayer, TurnState } from "./state";

export function blankTurn(startedAt: string, deadline: string, round = 1): TurnState {
  return {
    round, player: null, phase: null, played: [], startedAt, deadline, lockExpires: null, acted: false,
    cardArmies: 0, pool: 0, placePool: 0, knockoutCash: false, attacksUsed: 0, fortificationsUsed: 0,
    currentAttack: null, pendingMove: null, conquered: false, lastRoll: null,
  };
}

export interface LobbyPlayer {
  id: number;
  slot: number;
  name: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Random map: only maps that fit everyone (§3 notes). */
export function resolveMap(config: GameConfig, playerCount: number): MapRules {
  if (config.map !== "random") return mapById(config.map)!;
  const fits = MAPS.filter((m) => m.maxPlayers >= playerCount && m.minPlayers <= playerCount);
  if (fits.length === 0) throw new Error(`No map fits ${playerCount} players.`);
  return pick(fits);
}

export function resolveDice(config: GameConfig): DiceSides {
  const sides = { d6: 6, d12: 12, d100: 100 } as const;
  return config.dice === "random" ? pick([6, 12, 100] as const) : sides[config.dice];
}

/** Snake order: 1, 2 … N, N … 2, 1, 1, 2 … for `picks` picks. */
export function snakeOrder(turnOrder: number[], picks: number): number[] {
  const out: number[] = [];
  for (let lap = 0; out.length < picks; lap++) {
    const pass = lap % 2 === 0 ? turnOrder : [...turnOrder].reverse();
    for (const p of pass) if (out.length < picks) out.push(p);
  }
  return out;
}

export function timerDays(config: GameConfig) {
  return config.turnMode === "sequential" ? config.skipTimerDays : config.turnTimerDays;
}

export function createInitialState(gameId: string, config: GameConfig, lobby: LobbyPlayer[], now = new Date(), gameName?: string): GameState {
  if (lobby.length < 2) throw new Error("A game needs at least 2 players.");
  const map = resolveMap(config, lobby.length);
  const diceSides = resolveDice(config);
  const turnOrder = shuffle(lobby.map((p) => p.id));

  // §8.1: one card per country, types shuffled for this game, split as evenly as possible.
  const typeOrder = shuffle(map.countryIds);
  const deck: Card[] = typeOrder.map((country, i) => ({ country, type: (i % 3) as 0 | 1 | 2 }));
  deck.sort((a, b) => a.country - b.country);
  const drawPile = shuffle(deck.map((_, i) => i));

  const players: StatePlayer[] = lobby
    .slice()
    .sort((a, b) => a.slot - b.slot)
    .map((p) => ({ id: p.id, slot: p.slot, name: p.name, status: "active", consecutiveSkips: 0, hand: [] }));
  const byId = new Map(players.map((p) => [p.id, p]));

  // §8.5: starting cards, dealt in turn order while the pile lasts.
  for (let round = 0; round < config.startingCards; round++) {
    for (const id of turnOrder) {
      const card = drawPile.pop();
      if (card !== undefined) byId.get(id)!.hand.push(card);
    }
  }

  // §4.2 country assignment.
  const countries: Record<number, CountryState> = {};
  const draft = config.assignment === "draft";
  if (draft) {
    for (const id of map.countryIds) countries[id] = { owner: null, troops: 0 };
  } else {
    shuffle(map.countryIds).forEach((id, i) => {
      countries[id] = { owner: turnOrder[i % turnOrder.length], troops: config.startingTroops };
    });
  }

  const startedAt = now.toISOString();
  const deadline = new Date(now.getTime() + timerDays(config) * DAY_MS).toISOString();

  return {
    version: 1,
    gameId,
    config,
    mapId: map.id,
    mapSlug: map.slug,
    diceSides,
    cardTypes: map.cardTypes,
    turnOrder,
    players,
    countries,
    deck,
    drawPile,
    setsCashed: 0,
    stage: draft ? "draft" : "playing",
    draft: draft ? { order: snakeOrder(turnOrder, map.countryIds.length), next: 0 } : null,
    // The first turn (or draft pick) is set up by beginGame() in turns.ts.
    turn: blankTurn(startedAt, deadline),
    winner: null,
    startedAt,
    gameName,
    seq: 0,
  };
}
