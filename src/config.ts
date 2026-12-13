// Game configuration (RULES.md §3). Validated once at creation and never edited.

import { mapById, MAX_PLAYERS_ANY_MAP, RANDOM_MAP_CARD_DEFAULTS } from "./maps";

export type TurnMode = "sequential" | "nonsequential";
export type Dice = "d6" | "d12" | "d100" | "random";
export type Assignment = "deal" | "draft";
export type Fog = "off" | "troops" | "full";

export interface GameConfig {
  style: "single";
  turnMode: TurnMode;
  /** Days. Sequential only. */
  skipTimerDays: number;
  /** Days. Non-sequential only. */
  turnTimerDays: number;
  maxConsecutiveSkips: number;
  /** A map id, or "random". */
  map: number | "random";
  dice: Dice;
  assignment: Assignment;
  minPlayers: number;
  maxPlayers: number;
  attacksPerTurn: number;
  fortificationsPerTurn: number;
  adjacentFortifyOnly: boolean;
  minReinforcements: number;
  startingTroops: number;
  armiesPerSet: number;
  cardIncrement: number;
  /** How many times the set value may go up. 0 = no cap. */
  maxCardIncreases: number;
  cardCountryBonus: number;
  startingCards: number;
  /** FR-19 (§9): after a knockout, the eliminator may cash any sets straight away. Older games lack it (= off). */
  cashAfterKnockout: boolean;
  /**
   * FR-3 (§17.4): tournament games end as soon as only one active player is left, who wins. Set only by
   * tournaments, never from the create-game form.
   */
  lastStandingWins?: boolean;
  fog: Fog;
  anonymous: boolean;
  noSpectatorsUntilFinished: boolean;
}

export class ConfigError extends Error {}

/** Defaults for a given map choice (card values follow the map, §3). */
export function defaultConfig(map: number | "random" = "random"): GameConfig {
  const cards = map === "random" ? RANDOM_MAP_CARD_DEFAULTS : (mapById(map)?.cardDefaults ?? RANDOM_MAP_CARD_DEFAULTS);
  return {
    style: "single",
    turnMode: "sequential",
    skipTimerDays: 7, // FR-6: a week per turn by default
    turnTimerDays: 7,
    maxConsecutiveSkips: 3,
    map,
    dice: "d6",
    assignment: "deal",
    minPlayers: 4,
    maxPlayers: 4,
    attacksPerTurn: 10,
    fortificationsPerTurn: 3,
    adjacentFortifyOnly: false,
    minReinforcements: 3,
    startingTroops: 3,
    ...cards,
    startingCards: 0,
    cashAfterKnockout: false,
    fog: "off",
    anonymous: false,
    noSpectatorsUntilFinished: false,
  };
}

const MIN_TIMER_DAYS = 1 / 24; // one hour

function int(raw: unknown, label: string, min: number, max: number): number {
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max) {
    throw new ConfigError(`${label} must be a whole number from ${min} to ${max}.`);
  }
  return n;
}

function days(raw: unknown, label: string, max: number): number {
  const n = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : raw;
  if (typeof n !== "number" || !Number.isFinite(n) || n < MIN_TIMER_DAYS || n > max) {
    throw new ConfigError(`${label} must be between 1 hour (0.042 days) and ${max} days.`);
  }
  return Math.round(n * 1000) / 1000;
}

function oneOf<T extends string>(raw: unknown, label: string, values: readonly T[]): T {
  if (typeof raw !== "string" || !values.includes(raw as T)) {
    throw new ConfigError(`${label} must be one of: ${values.join(", ")}.`);
  }
  return raw as T;
}

const bool = (raw: unknown) => raw === true || raw === "true" || raw === "on" || raw === 1;

/** Validates a create-game request. Missing fields take the defaults for the chosen map. */
export function validateConfig(input: Record<string, unknown>): GameConfig {
  let map: number | "random";
  if (input.map === undefined || input.map === "random") map = "random";
  else {
    const id = Number(input.map);
    if (!Number.isInteger(id) || !mapById(id)) throw new ConfigError("Pick a map.");
    map = id;
  }
  const d = defaultConfig(map);
  const v = (k: keyof GameConfig) => (input[k] === undefined ? d[k] : input[k]);

  if (input.style !== undefined && input.style !== "single") throw new ConfigError("Team games aren't available yet.");
  const turnMode = oneOf(v("turnMode"), "Turn mode", ["sequential", "nonsequential"] as const);
  const mapMax = map === "random" ? MAX_PLAYERS_ANY_MAP : mapById(map)!.maxPlayers;
  const minPlayers = int(v("minPlayers"), "Min players", 2, 10);
  const maxPlayers = int(v("maxPlayers"), "Max players", 2, 10);
  if (maxPlayers < minPlayers) throw new ConfigError("Max players can't be less than min players.");
  if (maxPlayers > mapMax) throw new ConfigError(`That map allows at most ${mapMax} players.`);

  return {
    style: "single",
    turnMode,
    // Only the timer for the chosen mode is checked; the other keeps its default.
    skipTimerDays: turnMode === "sequential" ? days(v("skipTimerDays"), "Skip timer", 30) : d.skipTimerDays,
    turnTimerDays: turnMode === "nonsequential" ? days(v("turnTimerDays"), "Turn timer", 14) : d.turnTimerDays,
    maxConsecutiveSkips: int(v("maxConsecutiveSkips"), "Max consecutive skips", 0, 10),
    map,
    dice: oneOf(v("dice"), "Dice", ["d6", "d12", "d100", "random"] as const),
    assignment: oneOf(v("assignment"), "Country assignment", ["deal", "draft"] as const),
    minPlayers,
    maxPlayers,
    attacksPerTurn: int(v("attacksPerTurn"), "Attacks per turn", 1, 100),
    fortificationsPerTurn: int(v("fortificationsPerTurn"), "Fortifications per turn", 1, 100),
    adjacentFortifyOnly: bool(v("adjacentFortifyOnly")),
    minReinforcements: int(v("minReinforcements"), "Min reinforcements", 1, 100),
    startingTroops: int(v("startingTroops"), "Starting troops", 1, 25),
    armiesPerSet: int(v("armiesPerSet"), "Armies per set", 1, 25),
    cardIncrement: int(v("cardIncrement"), "Card increment", 0, 25),
    maxCardIncreases: int(v("maxCardIncreases"), "Max card increases", 0, 25),
    cardCountryBonus: int(v("cardCountryBonus"), "Card country bonus", 0, 10),
    startingCards: int(v("startingCards"), "Starting cards", 0, 5),
    cashAfterKnockout: bool(v("cashAfterKnockout")),
    fog: oneOf(v("fog"), "Fog of war", ["off", "troops", "full"] as const),
    anonymous: bool(v("anonymous")),
    noSpectatorsUntilFinished: bool(v("noSpectatorsUntilFinished")),
  };
}

/** §8.3: armies for the next set, given how many sets have been cashed in the game so far. */
export function setValue(c: Pick<GameConfig, "armiesPerSet" | "cardIncrement" | "maxCardIncreases">, setsCashed: number) {
  const steps = c.maxCardIncreases > 0 ? Math.min(setsCashed, c.maxCardIncreases) : setsCashed;
  return c.armiesPerSet + c.cardIncrement * steps;
}
