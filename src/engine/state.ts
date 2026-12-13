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
  /** Why a player became passive (§11.3). */
  passiveReason?: "resigned" | "removed" | "banned";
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

export interface Roll {
  from: number;
  to: number;
  attacker: number[];
  defender: number[];
  attackerLost: number;
  defenderLost: number;
  conquered: boolean;
}

export interface TurnState {
  round: number;
  /** Sequential / draft: whose turn or pick it is. Non-sequential: who holds the board lock, or null. */
  player: number | null;
  phase: Phase | null;
  /** Non-sequential: players who have played this round. */
  played: number[];
  startedAt: string;
  /** When the skip / round / draft-pick timer runs out. */
  deadline: string;
  /** Non-sequential: when the lock holder's 15-minute idle timeout runs out (§11.2). */
  lockExpires: string | null;
  /** Whether the player has done anything this turn (an untouched timeout is a skip). */
  acted: boolean;
  /** Armies from sets cashed in the cards phase, added to the pool at reinforce (§6). */
  cardArmies: number;
  /** Reinforcements still to place in the reinforce phase. */
  pool: number;
  /** Armies from a cash after an elimination, to place before attacking on (§9). */
  placePool: number;
  /**
   * FR-19 (§9): the player has just knocked someone out in a "cash any set after a knockout" game, so they may cash
   * any set until their next attack or the end of the attack phase. Missing in older games (= no).
   */
  knockoutCash?: boolean;
  attacksUsed: number;
  fortificationsUsed: number;
  /** The attack in progress (§7.3): more rolls on this pair don't count as a new attack. */
  currentAttack: { from: number; to: number } | null;
  /** After a conquest: troops already moved in (the minimum), up to `extraMax` more may follow (§7.4). */
  pendingMove: { from: number; to: number; extraMax: number } | null;
  conquered: boolean;
  lastRoll: Roll | null;
}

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
  turn: TurnState;
  winner: number | null;
  /** How the game ended. */
  endReason?: "won" | "abandoned";
  finishedAt?: string;
  startedAt: string;
  /** Game name, for alerts. */
  gameName?: string;
  /** Goes up on every change, so clients can tell when to redraw. */
  seq?: number;
}
