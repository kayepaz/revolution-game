// The authoritative state of a started game. Lives in the game's Durable Object.

import type { GameConfig } from "../config";
import type { CardType } from "../maps";

export type DiceSides = 6 | 12 | 100;
export type PlayerStatus = "active" | "passive" | "eliminated";

export interface StatePlayer {
  id: number;
  /** Join order in the lobby, 1-based. Anonymous names use it (§4.3). */
  slot: number;
  name: string;
  status: PlayerStatus;
  consecutiveSkips: number;
  /** Indexes into GameState.deck. */
  hand: number[];
}

export interface Card {
  country: number;
  /** 0, 1 or 2: index into GameState.cardTypes. */
  type: 0 | 1 | 2;
}

export interface CountryState {
  /** Player id, or null while unclaimed during a draft. */
  owner: number | null;
  troops: number;
}

export type Phase = "cards" | "reinforce" | "attack" | "fortify";

export interface GameState {
  version: 1;
  gameId: string;
  config: GameConfig;
  mapId: number;
  mapSlug: string;
  diceSides: DiceSides;
  cardTypes: [CardType, CardType, CardType];
  /** Player ids in turn order (randomised once at start, §4.1). */
  turnOrder: number[];
  players: StatePlayer[];
  countries: Record<number, CountryState>;
  /** One card per country; types shuffled per game (§8.1). */
  deck: Card[];
  /** Indexes into deck, top of the pile last. */
  drawPile: number[];
  setsCashed: number;
  stage: "draft" | "playing" | "finished";
  /** Snake draft (§4.2), when stage is "draft". */
  draft: { order: number[]; next: number } | null;
  turn: {
    round: number;
    /** Sequential: whose turn it is. Non-sequential: who holds the board lock, or null. */
    player: number | null;
    phase: Phase | null;
    /** Non-sequential: players who have played this round. */
    played: number[];
    startedAt: string;
    /** When the skip / turn / draft-pick timer runs out. */
    deadline: string;
  };
  winner: number | null;
  startedAt: string;
}
