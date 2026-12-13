// The rules for playing a game (RULES.md §4.2, §5–§11). Pure functions over
// GameState: no storage, no network. The GameRoom Durable Object calls these,
// then saves the state, the log entries and sends the alerts they produce.

import { setValue } from "../config";
import { mapById } from "../maps";
import { pick, randomInt, shuffle } from "../rng";
import { blankTurn, timerDays } from "./setup";
import type { GameState, Roll, StatePlayer } from "./state";

export class RuleError extends Error {}

export interface LogEntry {
  type: string;
  /** Players the entry is about (they always see it, §12.1). */
  players?: number[];
  /** Countries it is about (fog: others see it only if they can see one of these). */
  countries?: number[];
  [key: string]: unknown;
}

export interface Alert {
  kind: "turn" | "gameStart" | "gameEnd" | "join";
  players: number[];
  text: string;
}

export interface Ctx {
  now: number;
  log: LogEntry[];
  alerts: Alert[];
}

export const newCtx = (now = Date.now()): Ctx => ({ now, log: [], alerts: [] });

export const IDLE_MS = 15 * 60 * 1000; // §11.2
const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

export type Action =
  | { type: "pick"; country: number }
  | { type: "start" }
  | { type: "cash"; cards: number[] }
  | { type: "endCards" }
  | { type: "endReinforce" }
  | { type: "place"; country: number; count: number }
  | { type: "attack"; from: number; to: number; dice: number }
  | { type: "move"; count: number }
  | { type: "endAttack" }
  | { type: "fortify"; from: number; to: number; count: number }
  | { type: "endTurn" }
  | { type: "resign" };

// ---------------------------------------------------------------- helpers

const rules = (s: GameState) => mapById(s.mapId)!;
const timerMs = (s: GameState) => timerDays(s.config) * DAY_MS;
export const playerOf = (s: GameState, id: number): StatePlayer => {
  const p = s.players.find((x) => x.id === id);
  if (!p) throw new RuleError("You're not in this game.");
  return p;
};
export const ownedBy = (s: GameState, id: number) =>
  Object.entries(s.countries).filter(([, c]) => c.owner === id).map(([k]) => Number(k));
const alive = (s: GameState) => s.players.filter((p) => p.status !== "eliminated");
const activeAlive = (s: GameState) => s.players.filter((p) => p.status === "active");
const sequential = (s: GameState) => s.config.turnMode === "sequential";
const nameOf = (s: GameState, id: number) => {
  const p = playerOf(s, id);
  return s.config.anonymous ? `Player ${p.slot}` : p.name;
};
const gameLabel = (s: GameState) => s.gameName ?? "your game";

/** §6 reinforcements, without cards. */
export function reinforcementBreakdown(s: GameState, id: number) {
  const mine = new Set(ownedBy(s, id));
  const continents = rules(s).continents.filter((c) => c.countries.every((x) => mine.has(x)));
  const fromCountries = Math.floor(mine.size / 3);
  const total = s.config.minReinforcements + fromCountries + continents.reduce((n, c) => n + c.bonus, 0);
  return { min: s.config.minReinforcements, fromCountries, continents: continents.map((c) => ({ name: c.name, bonus: c.bonus })), total };
}

// ---------------------------------------------------------------- cards (§8)

const typesOf = (s: GameState, cards: number[]) => cards.map((i) => s.deck[i].type);
export const isSet = (types: number[]) =>
  types.length === 3 && (new Set(types).size === 1 || new Set(types).size === 3);

/** A valid set from the hand, preferring cards whose countries the player owns (more bonus). */
export function findSet(s: GameState, id: number): number[] | null {
  const hand = playerOf(s, id).hand;
  let best: number[] | null = null, bestScore = -1;
  for (let a = 0; a < hand.length; a++)
    for (let b = a + 1; b < hand.length; b++)
      for (let c = b + 1; c < hand.length; c++) {
        const set = [hand[a], hand[b], hand[c]];
        if (!isSet(typesOf(s, set))) continue;
        const score = set.filter((i) => s.countries[s.deck[i].country].owner === id).length;
        if (score > bestScore) { best = set; bestScore = score; }
      }
  return best;
}

/** Cashes a set (§8.3). Returns the armies it is worth; country bonuses are placed directly. */
function cash(s: GameState, id: number, cards: number[], ctx: Ctx): number {
  const p = playerOf(s, id);
  if (!Array.isArray(cards) || cards.length !== 3 || new Set(cards).size !== 3 || !cards.every((c) => p.hand.includes(c))) {
    throw new RuleError("Pick 3 cards from your hand.");
  }
  if (!isSet(typesOf(s, cards))) throw new RuleError("A set is 3 of the same type, or one of each type.");
  const value = setValue(s.config, s.setsCashed);
  s.setsCashed++;
  const bonusCountries: number[] = [];
  for (const i of cards) {
    const country = s.deck[i].country;
    if (s.countries[country].owner === id && s.config.cardCountryBonus > 0) {
      s.countries[country].troops += s.config.cardCountryBonus;
      bonusCountries.push(country);
    }
  }
  p.hand = p.hand.filter((c) => !cards.includes(c));
  s.drawPile = shuffle([...s.drawPile, ...cards]); // §8.1: cashed cards go back, pile reshuffled
  ctx.log.push({
    type: "cash", players: [id], countries: bonusCountries, value, bonus: s.config.cardCountryBonus, bonusCountries,
    cards: cards.map((i) => ({ country: s.deck[i].country, type: s.deck[i].type })),
  });
  return value;
}

/** Cashes sets until the hand is under 10 (§8.4, §9). Returns armies. */
function forcedCashes(s: GameState, id: number, ctx: Ctx): number {
  let armies = 0;
  while (playerOf(s, id).hand.length >= 10) {
    const set = findSet(s, id);
    if (!set) break; // can't happen with 10 cards and 3 types, but never loop forever
    armies += cash(s, id, set, ctx);
  }
  return armies;
}

// ---------------------------------------------------------------- placing troops

function placeRandomly(s: GameState, id: number, troops: number) {
  const mine = ownedBy(s, id);
  if (mine.length === 0) return;
  for (let i = 0; i < troops; i++) s.countries[pick(mine)].troops++;
}

/** Ends whatever the player left unfinished: pending move, forced cash, unplaced troops, card due. */
function wrapUpTurn(s: GameState, id: number, ctx: Ctx) {
  const t = s.turn;
  t.pendingMove = null; // the minimum was already moved in
  // Forced cashes only where the rules force them: start of turn, or after an elimination (attack).
  // Holding 10 after the end-of-attack card is fine until the next turn (§8.4).
  const mustCash = t.phase === "cards" || t.phase === null || t.phase === "reinforce" || t.phase === "attack";
  let troops = t.placePool + (mustCash ? forcedCashes(s, id, ctx) : 0);
  t.placePool = 0;
  if (t.phase === "cards" || t.phase === null) {
    troops += t.cardArmies + reinforcementBreakdown(s, id).total;
    t.cardArmies = 0;
  } else if (t.phase === "reinforce") {
    troops += t.pool;
    t.pool = 0;
  }
  if (troops > 0) {
    placeRandomly(s, id, troops);
    ctx.log.push({ type: "autoPlace", players: [id], troops });
  }
  if (t.phase === "attack") leaveAttack(s, id, ctx);
}

// ---------------------------------------------------------------- turn flow

/** Every turn starts in the cards phase, even with no set to cash: the player moves on with Next Phase. */
function enterPhases(s: GameState, _id: number) {
  s.turn.phase = "cards";
}

function beginReinforce(s: GameState, id: number) {
  const t = s.turn;
  t.phase = "reinforce";
  t.pool = reinforcementBreakdown(s, id).total + t.cardArmies;
  t.cardArmies = 0;
}

/** §7.5: one card at the end of the attack phase if they took a country. */
function leaveAttack(s: GameState, id: number, ctx: Ctx) {
  const t = s.turn;
  if (t.conquered && s.drawPile.length > 0) {
    playerOf(s, id).hand.push(s.drawPile.pop()!);
    ctx.log.push({ type: "cardAwarded", players: [id] });
  }
  t.conquered = false;
  t.currentAttack = null;
  t.knockoutCash = false;
  t.phase = "fortify";
}

function finishGame(s: GameState, winner: number | null, ctx: Ctx) {
  s.stage = "finished";
  s.winner = winner;
  s.endReason = winner === null ? "abandoned" : "won";
  s.finishedAt = iso(ctx.now);
  s.turn.player = null;
  s.turn.phase = null;
  s.turn.lockExpires = null;
  s.turn.pendingMove = null;
  ctx.log.push(winner === null ? { type: "abandoned" } : { type: "won", players: [winner] });
  ctx.alerts.push({
    kind: "gameEnd",
    players: s.players.map((p) => p.id),
    text: winner === null
      ? `${gameLabel(s)} has ended with no winner: no active players were left.`
      : `${gameLabel(s)} is over. ${s.players.find((p) => p.id === winner)!.name} won!`,
  });
}

/**
 * True if the game ended: no active players left (§11.3), or, in a tournament game, only one (§17.4).
 */
function checkAbandoned(s: GameState, ctx: Ctx): boolean {
  if (s.stage === "finished") return true;
  const active = activeAlive(s);
  if (active.length === 0) {
    finishGame(s, null, ctx);
    return true;
  }
  if (active.length === 1 && s.config.lastStandingWins && s.stage !== "draft") {
    finishGame(s, active[0].id, ctx);
    return true;
  }
  return false;
}

/** Skips (§11.1): an untouched timed-out turn is a skip; a played turn resets the count. */
function countSkip(s: GameState, id: number, skipped: boolean, ctx: Ctx) {
  const p = playerOf(s, id);
  if (p.status !== "active") return;
  if (!skipped) { p.consecutiveSkips = 0; return; }
  p.consecutiveSkips++;
  ctx.log.push({ type: "skipped", players: [id], count: p.consecutiveSkips });
  const max = s.config.maxConsecutiveSkips;
  if (max > 0 && p.consecutiveSkips >= max) {
    p.status = "passive";
    p.passiveReason = "removed";
    ctx.log.push({ type: "removed", players: [id] });
  }
}

/** Passive players and skipped turns: forced cashes + reinforcements placed at random (§11). */
function autoReinforce(s: GameState, id: number, ctx: Ctx) {
  const armies = forcedCashes(s, id, ctx) + reinforcementBreakdown(s, id).total;
  placeRandomly(s, id, armies);
  ctx.log.push({ type: "autoReinforce", players: [id], troops: armies });
}

// ---- sequential (§11.1)

// No notice for a new round in sequential games: each player's own turn notice is what matters (§13.1).
function startSeqTurn(s: GameState, id: number, round: number, ctx: Ctx) {
  s.turn = blankTurn(iso(ctx.now), iso(ctx.now + timerMs(s)), round);
  s.turn.player = id;
  enterPhases(s, id);
  ctx.log.push({ type: "turn", players: [id], round });
  ctx.alerts.push({ kind: "turn", players: [id], text: `It's your turn in ${gameLabel(s)}.` });
}

/** Moves to the next player in turn order. Passive players get their auto turn on the way. */
function nextSeqTurn(s: GameState, ctx: Ctx) {
  if (checkAbandoned(s, ctx)) return;
  const order = s.turnOrder;
  let current = s.turn.player!;
  let round = s.turn.round;
  for (let guard = 0; guard < order.length * 3; guard++) {
    const idx = order.indexOf(current);
    let next: number | null = null;
    for (let step = 1; step <= order.length; step++) {
      const j = (idx + step) % order.length;
      if (j === 0) round++; // passed the end of the turn order: a new round
      if (playerOf(s, order[j]).status !== "eliminated") { next = order[j]; break; }
    }
    if (next === null) return;
    if (playerOf(s, next).status === "passive") {
      autoReinforce(s, next, ctx); // §11.3: passive players never attack or fortify
      current = next;
      continue;
    }
    startSeqTurn(s, next, round, ctx);
    return;
  }
}

// ---- non-sequential (§11.2)

function startRound(s: GameState, round: number, ctx: Ctx) {
  s.turn = blankTurn(iso(ctx.now), iso(ctx.now + timerMs(s)), round);
  ctx.log.push({ type: "round", round });
  ctx.alerts.push({
    kind: "turn", players: activeAlive(s).map((p) => p.id),
    text: round === 1 ? `${gameLabel(s)} has started. Take your turn any time this round.` : `Round ${round} of ${gameLabel(s)} has started. Take your turn.`,
  });
}

/** Ends the round: players who didn't play are auto-reinforced (a skip); passive players too (§11.2, §11.3). */
function endRound(s: GameState, ctx: Ctx) {
  for (const id of s.turnOrder) {
    const p = playerOf(s, id);
    if (p.status === "eliminated" || s.turn.played.includes(id)) continue;
    autoReinforce(s, id, ctx);
    countSkip(s, id, p.status === "active", ctx);
  }
  if (checkAbandoned(s, ctx)) return;
  startRound(s, s.turn.round + 1, ctx);
}

function allPlayed(s: GameState) {
  return activeAlive(s).every((p) => s.turn.played.includes(p.id));
}

// ---- both modes

/** Ends the current player's turn. `skipped` = timed out without doing anything. */
function finishTurn(s: GameState, id: number, skipped: boolean, ctx: Ctx, opts: { roundEnding?: boolean } = {}) {
  countSkip(s, id, skipped, ctx);
  if (checkAbandoned(s, ctx)) return;
  if (sequential(s)) {
    nextSeqTurn(s, ctx);
    return;
  }
  const t = s.turn;
  if (!t.played.includes(id)) t.played.push(id);
  Object.assign(t, blankTurn(t.startedAt, t.deadline, t.round), { played: t.played });
  if (!opts.roundEnding && allPlayed(s)) endRound(s, ctx);
}

// ---------------------------------------------------------------- draft (§4.2)

function claim(s: GameState, id: number, country: number, ctx: Ctx, auto: boolean) {
  s.countries[country] = { owner: id, troops: s.config.startingTroops };
  s.draft!.next++;
  ctx.log.push({ type: "pick", players: [id], countries: [country], country, auto });
}

function advanceDraft(s: GameState, ctx: Ctx) {
  const d = s.draft!;
  const previous = s.turn.player;
  while (d.next < d.order.length) {
    const picker = d.order[d.next];
    if (playerOf(s, picker).status === "active") break;
    claim(s, picker, randomUnclaimed(s), ctx, true); // passive players pick at random straight away
  }
  if (d.next >= d.order.length) {
    s.draft = null;
    s.stage = "playing";
    startPlay(s, ctx);
    return;
  }
  const picker = d.order[d.next];
  s.turn = blankTurn(iso(ctx.now), iso(ctx.now + timerMs(s)), 1);
  s.turn.player = picker;
  if (picker !== previous) {
    ctx.alerts.push({ kind: "turn", players: [picker], text: `It's your pick in the draft for ${gameLabel(s)}.` });
  }
}

function randomUnclaimed(s: GameState) {
  return pick(Object.entries(s.countries).filter(([, c]) => c.owner === null).map(([k]) => Number(k)));
}

// ---------------------------------------------------------------- game start

function startPlay(s: GameState, ctx: Ctx) {
  s.stage = "playing";
  if (sequential(s)) startSeqTurn(s, s.turnOrder[0], 1, ctx);
  else startRound(s, 1, ctx);
}

/** Call once, right after createInitialState(). */
export function beginGame(s: GameState, ctx: Ctx) {
  ctx.alerts.push({ kind: "gameStart", players: s.players.map((p) => p.id), text: `${gameLabel(s)} has started.` });
  ctx.log.push({ type: "start" });
  if (s.stage === "draft") {
    s.turn = blankTurn(iso(ctx.now), iso(ctx.now + timerMs(s)), 1);
    s.turn.player = null;
    advanceDraft(s, ctx);
  } else {
    startPlay(s, ctx);
  }
}

// ---------------------------------------------------------------- attack (§7)

function roll(sides: number, n: number) {
  return Array.from({ length: n }, () => 1 + randomInt(sides)).sort((a, b) => b - a);
}

function attack(s: GameState, id: number, from: number, to: number, dice: number, ctx: Ctx) {
  const t = s.turn, map = rules(s);
  const src = s.countries[from], dst = s.countries[to];
  if (!src || !dst) throw new RuleError("Pick two countries.");
  if (src.owner !== id) throw new RuleError("Attack from a country you own.");
  if (dst.owner === id || dst.owner === null) throw new RuleError("Attack a country someone else owns.");
  if (!map.neighbours[from].includes(to)) throw new RuleError("You can only attack a neighbouring country.");
  if (!Number.isInteger(dice) || dice < 1 || dice > 3) throw new RuleError("Attack with 1 to 3 troops.");
  if (src.troops < dice + 1) throw new RuleError(`You need at least ${dice + 1} troops there to attack with ${dice}: one always stays behind.`);

  const continuing = t.currentAttack && t.currentAttack.from === from && t.currentAttack.to === to;
  if (!continuing) {
    if (t.attacksUsed >= s.config.attacksPerTurn) throw new RuleError(`You've used all ${s.config.attacksPerTurn} attacks this turn.`);
    t.attacksUsed++;
    t.currentAttack = { from, to };
  }

  const defender = dst.owner as number;
  const a = roll(s.diceSides, dice);
  const d = roll(s.diceSides, dst.troops >= 2 ? 2 : 1);
  let aLost = 0, dLost = 0;
  for (let i = 0; i < Math.min(a.length, d.length); i++) {
    if (a[i] > d[i]) dLost++;
    else aLost++; // defender wins ties (§7.1.6)
  }
  src.troops -= aLost;
  dst.troops -= dLost;

  const r: Roll = { from, to, attacker: a, defender: d, attackerLost: aLost, defenderLost: dLost, conquered: dst.troops === 0 };
  t.lastRoll = r;
  ctx.log.push({ type: "attack", players: [id, defender], countries: [from, to], ...r });

  if (dst.troops === 0) {
    // §7.4: take it, move in at least the dice used (done now, so no country is ever empty).
    dst.owner = id;
    dst.troops = dice;
    src.troops -= dice;
    t.conquered = true;
    t.currentAttack = null;
    t.pendingMove = src.troops > 1 ? { from, to, extraMax: src.troops - 1 } : null;
    ctx.log.push({ type: "conquer", players: [id, defender], countries: [to], country: to, from });

    if (ownedBy(s, defender).length === 0) {
      const loser = playerOf(s, defender), winner = playerOf(s, id);
      loser.status = "eliminated";
      const taken = loser.hand.length;
      winner.hand.push(...loser.hand); // §9: the eliminator takes their cards
      loser.hand = [];
      ctx.log.push({ type: "eliminated", players: [defender, id], cardsTaken: taken });
      if (alive(s).length === 1) {
        finishGame(s, id, ctx);
        return;
      }
      if (s.config.cashAfterKnockout) t.knockoutCash = true; // FR-19: open until the next attack
    }
  } else if (src.troops < 2) {
    t.currentAttack = null; // can't roll again (§7.3)
  }
}

// ---------------------------------------------------------------- fortify (§10)

function connected(s: GameState, id: number, from: number, to: number) {
  const map = rules(s), seen = new Set([from]), queue = [from];
  while (queue.length) {
    const c = queue.shift()!;
    for (const n of map.neighbours[c]) {
      if (seen.has(n) || s.countries[n].owner !== id) continue;
      if (n === to) return true;
      seen.add(n);
      queue.push(n);
    }
  }
  return false;
}

function fortify(s: GameState, id: number, from: number, to: number, count: number, ctx: Ctx) {
  const t = s.turn, src = s.countries[from], dst = s.countries[to];
  if (!src || !dst || from === to) throw new RuleError("Pick two different countries.");
  if (src.owner !== id || dst.owner !== id) throw new RuleError("You can only move troops between your own countries.");
  if (t.fortificationsUsed >= s.config.fortificationsPerTurn) throw new RuleError(`You've used all ${s.config.fortificationsPerTurn} fortifications this turn.`);
  if (!Number.isInteger(count) || count < 1 || count > src.troops - 1) throw new RuleError(`You can move 1 to ${src.troops - 1} troops from there.`);
  if (s.config.adjacentFortifyOnly) {
    if (!rules(s).neighbours[from].includes(to)) throw new RuleError("In this game you can only move troops to a neighbouring country.");
  } else if (!connected(s, id, from, to)) {
    throw new RuleError("Those countries aren't connected through countries you own.");
  }
  src.troops -= count;
  dst.troops += count;
  t.fortificationsUsed++;
  ctx.log.push({ type: "fortify", players: [id], countries: [from, to], from, to, count });
}

// ---------------------------------------------------------------- going passive (§11.3, §2.4)

/**
 * Makes an active player passive straight away: they resigned, or an admin banned them.
 * Their countries stay (auto-reinforced) and must still be conquered. Returns false if
 * the player wasn't active (already passive, knocked out, or the game is over).
 */
export function goPassive(s: GameState, id: number, reason: "resigned" | "banned", ctx: Ctx): boolean {
  const me = s.players.find((p) => p.id === id);
  if (!me || me.status !== "active" || s.stage === "finished") return false;
  me.status = "passive";
  me.passiveReason = reason;
  ctx.log.push({ type: reason, players: [id] });
  if (s.stage === "draft") {
    if (s.turn.player === id) advanceDraft(s, ctx);
    if (s.stage === "draft") checkAbandoned(s, ctx);
    return true;
  }
  if (s.turn.player === id) {
    wrapUpTurn(s, id, ctx);
    finishTurn(s, id, false, ctx);
  } else if (!checkAbandoned(s, ctx) && !sequential(s) && s.turn.player === null && allPlayed(s)) {
    endRound(s, ctx); // they were the last one the round was waiting for
  }
  return true;
}

// ---------------------------------------------------------------- actions

/** Applies one player action. Throws RuleError with a player-facing message if it isn't allowed. */
export function applyAction(s: GameState, id: number, action: Action, ctx: Ctx) {
  if (s.stage === "finished") throw new RuleError("This game is over.");
  const me = playerOf(s, id);
  if (!action || typeof action !== "object") throw new RuleError("Unknown action.");

  if (action.type === "resign") {
    if (me.status !== "active") throw new RuleError("You're not an active player in this game.");
    goPassive(s, id, "resigned", ctx);
    return;
  }

  if (me.status !== "active") throw new RuleError("You can't take turns in this game any more.");

  if (s.stage === "draft") {
    if (action.type !== "pick") throw new RuleError("Countries are still being picked.");
    if (s.turn.player !== id) throw new RuleError("It's not your pick.");
    const c = s.countries[action.country];
    if (!c) throw new RuleError("Pick a country.");
    if (c.owner !== null) throw new RuleError("That country is already taken.");
    claim(s, id, action.country, ctx, false);
    advanceDraft(s, ctx);
    return;
  }

  const t = s.turn;
  if (action.type === "start") {
    if (sequential(s)) throw new RuleError("Turns in this game go one at a time, in order.");
    if (t.played.includes(id)) throw new RuleError("You've already played this round.");
    if (t.player !== null && t.player !== id) throw new RuleError(`${nameOf(s, t.player)} is taking their turn. Try again when they're done.`);
    if (t.player === id) return;
    t.player = id;
    t.lockExpires = iso(ctx.now + IDLE_MS);
    t.acted = false;
    enterPhases(s, id);
    ctx.log.push({ type: "turn", players: [id], round: t.round });
    return;
  }

  if (t.player !== id) throw new RuleError(sequential(s) ? "It's not your turn." : "Start your turn first.");
  if (!sequential(s)) t.lockExpires = iso(ctx.now + IDLE_MS);
  const hand = me.hand;

  switch (action.type) {
    case "cash": {
      if (t.phase === "cards") {
        t.cardArmies += cash(s, id, action.cards, ctx);
      } else if (t.phase === "attack" && hand.length >= 10) {
        t.placePool += cash(s, id, action.cards, ctx); // §9: forced cash after taking someone's cards
      } else if (t.phase === "attack" && t.knockoutCash) {
        // FR-19: any set, straight after a knockout; the troops are placed before attacking on.
        if (t.pendingMove) throw new RuleError("Choose how many troops to move into the country you took first.");
        t.placePool += cash(s, id, action.cards, ctx);
      } else {
        throw new RuleError("You can only cash cards at the start of your turn.");
      }
      break;
    }
    case "endCards": {
      if (t.phase !== "cards") throw new RuleError("You're not in the cards phase.");
      if (hand.length >= 10) throw new RuleError("With 10 or more cards you must cash a set first.");
      beginReinforce(s, id);
      break;
    }
    case "place": {
      const c = s.countries[action.country];
      if (!c || c.owner !== id) throw new RuleError("Place troops on a country you own.");
      const reinforcing = t.phase === "reinforce";
      if (reinforcing && t.pool === 0) throw new RuleError("All your troops are placed. Go on to the attack phase.");
      if (!reinforcing && !(t.phase === "attack" && t.placePool > 0)) throw new RuleError("You have no troops to place.");
      const left = reinforcing ? t.pool : t.placePool;
      if (!Number.isInteger(action.count) || action.count < 1 || action.count > left) throw new RuleError(`Place 1 to ${left} troops.`);
      c.troops += action.count;
      if (reinforcing) t.pool -= action.count; else t.placePool -= action.count;
      ctx.log.push({ type: "place", players: [id], countries: [action.country], country: action.country, count: action.count });
      break; // FR-13: placing the last troop doesn't start the attack phase; the player does (endReinforce)
    }
    case "endReinforce": {
      if (t.phase !== "reinforce") throw new RuleError("You're not in the reinforce phase.");
      if (t.pool > 0) throw new RuleError("Place all your reinforcements first.");
      t.phase = "attack";
      break;
    }
    case "attack": {
      if (t.phase !== "attack") throw new RuleError(t.phase !== "reinforce" ? "You're not in the attack phase." : t.pool > 0 ? "Place all your reinforcements first." : "Go on to the attack phase first.");
      if (t.pendingMove) throw new RuleError("Choose how many troops to move into the country you took first.");
      if (hand.length >= 10) throw new RuleError("You have 10 or more cards: cash a set first.");
      if (t.placePool > 0) throw new RuleError("Place your troops from the cashed set first.");
      // FR-19: the chance to cash ends with the next attack (a refused attack doesn't count; a new knockout reopens it).
      const couldCash = t.knockoutCash;
      t.knockoutCash = false;
      try { attack(s, id, action.from, action.to, action.dice, ctx); } catch (e) { t.knockoutCash = couldCash; throw e; }
      break;
    }
    case "move": {
      const m = t.pendingMove;
      if (!m) throw new RuleError("There's nothing to move in.");
      if (!Number.isInteger(action.count) || action.count < 0 || action.count > m.extraMax) throw new RuleError(`Move 0 to ${m.extraMax} more troops.`);
      s.countries[m.from].troops -= action.count;
      s.countries[m.to].troops += action.count;
      t.pendingMove = null;
      if (action.count > 0) ctx.log.push({ type: "moveIn", players: [id], countries: [m.from, m.to], from: m.from, to: m.to, count: action.count });
      break;
    }
    case "endAttack": {
      if (t.phase !== "attack") throw new RuleError("You're not in the attack phase.");
      if (t.pendingMove) throw new RuleError("Choose how many troops to move in first.");
      if (hand.length >= 10 || t.placePool > 0) throw new RuleError("Cash and place your cards' troops first.");
      leaveAttack(s, id, ctx);
      break;
    }
    case "fortify": {
      if (t.phase !== "fortify") throw new RuleError("Finish attacking first.");
      fortify(s, id, action.from, action.to, action.count, ctx);
      break;
    }
    case "endTurn": {
      if (t.phase === "cards" || (t.phase === "reinforce" && t.pool > 0)) throw new RuleError("Place all your reinforcements first.");
      if (t.pendingMove) throw new RuleError("Choose how many troops to move in first.");
      // Only an elimination mid-attack forces a cash now (§9). Reaching 10 with the card earned
      // at the end of the attack phase is fine: the cash is forced at the start of the next turn (§8.4).
      if (t.phase === "attack" && (hand.length >= 10 || t.placePool > 0)) throw new RuleError("Cash and place your cards' troops first.");
      if (t.phase === "attack") leaveAttack(s, id, ctx);
      t.acted = true;
      finishTurn(s, id, false, ctx);
      return;
    }
    default:
      throw new RuleError("Unknown action.");
  }
  t.acted = true;
}

// ---------------------------------------------------------------- whose turn

/** Players who can act right now (menu "Play turn" / "Your turn"). */
export function waitingOn(s: GameState): number[] {
  if (s.stage === "finished") return [];
  if (s.stage === "draft" || sequential(s)) return s.turn.player === null ? [] : [s.turn.player];
  if (s.turn.player !== null) return [s.turn.player];
  return activeAlive(s).filter((p) => !s.turn.played.includes(p.id)).map((p) => p.id);
}

// ---------------------------------------------------------------- timers

/** When the next timer runs out, or null. */
export function nextDeadline(s: GameState): number | null {
  if (s.stage === "finished") return null;
  const times = [Date.parse(s.turn.deadline)];
  if (s.turn.lockExpires) times.push(Date.parse(s.turn.lockExpires));
  return Math.min(...times);
}

/** Handles every timer that has run out by ctx.now (§4.2, §11). */
export function processTimeouts(s: GameState, ctx: Ctx) {
  for (let guard = 0; guard < 500 && s.stage !== "finished"; guard++) {
    const t = s.turn;
    if (s.stage === "draft") {
      if (Date.parse(t.deadline) > ctx.now || t.player === null) return;
      claim(s, t.player, randomUnclaimed(s), ctx, true);
      advanceDraft(s, ctx);
      continue;
    }
    if (sequential(s)) {
      if (Date.parse(t.deadline) > ctx.now || t.player === null) return;
      const id = t.player, skipped = !t.acted;
      ctx.log.push({ type: "timeout", players: [id] });
      wrapUpTurn(s, id, ctx);
      finishTurn(s, id, skipped, ctx);
      continue;
    }
    // Non-sequential: idle lock first, then the round timer.
    if (t.player !== null && t.lockExpires && Date.parse(t.lockExpires) <= ctx.now) {
      const id = t.player, skipped = !t.acted;
      ctx.log.push({ type: "idle", players: [id] });
      wrapUpTurn(s, id, ctx);
      finishTurn(s, id, skipped, ctx);
      continue;
    }
    if (Date.parse(t.deadline) > ctx.now) return;
    if (t.player !== null) {
      const id = t.player, skipped = !t.acted;
      wrapUpTurn(s, id, ctx);
      finishTurn(s, id, skipped, ctx, { roundEnding: true });
      if ((s.stage as GameState["stage"]) === "finished") return; // finishTurn may have ended the game
    }
    endRound(s, ctx);
  }
}
