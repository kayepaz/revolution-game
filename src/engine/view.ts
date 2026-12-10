// What one viewer may see of a game (RULES.md §4.3, §12).

import { mapById } from "../maps";
import { reinforcementBreakdown } from "./turns";
import type { GameState } from "./state";

export interface Viewer {
  /** The viewer's player id, or null for a spectator. */
  playerId: number | null;
}

/** Display name: "Player N" (join order) in anonymous games until they finish (§4.3). */
export function displayName(state: GameState, playerId: number): string {
  const p = state.players.find((x) => x.id === playerId)!;
  if (!state.config.anonymous) return p.name;
  return state.stage === "finished" ? `Player ${p.slot} (${p.name})` : `Player ${p.slot}`;
}

/** Countries whose troop counts (and, in full fog, owners) the viewer can see (§12.1). */
export function visibleCountries(state: GameState, viewer: Viewer): Set<number> {
  const all = Object.keys(state.countries).map(Number);
  if (state.config.fog === "off" || state.stage === "finished") return new Set(all);
  const map = mapById(state.mapId)!;
  const seen = new Set<number>();
  // Spectators see as a player owning nothing (§12.3); during a draft everyone sees everything claimed.
  if (viewer.playerId === null) return seen;
  for (const id of all) {
    if (state.countries[id].owner === viewer.playerId) {
      seen.add(id);
      for (const n of map.neighbours[id]) seen.add(n);
    }
  }
  return seen;
}

export function viewFor(state: GameState, viewer: Viewer) {
  const visible = visibleCountries(state, viewer);
  const fog = state.stage === "finished" ? "off" : state.config.fog;
  const countries: Record<number, { owner: number | null; troops: number | null }> = {};
  for (const [key, c] of Object.entries(state.countries)) {
    const id = Number(key);
    const seen = visible.has(id);
    countries[id] = {
      // Full fog hides owners too; draft claims are always public.
      owner: fog === "full" && !seen && state.stage !== "draft" ? null : c.owner,
      troops: fog === "off" || seen ? c.troops : null,
    };
  }

  const me = viewer.playerId === null ? null : state.players.find((p) => p.id === viewer.playerId) ?? null;
  return {
    gameId: state.gameId,
    stage: state.stage,
    mapId: state.mapId,
    mapSlug: state.mapSlug,
    diceSides: state.diceSides,
    // Names and pictures come from the current map data, so art updates reach games already running.
    cardTypes: mapById(state.mapId)?.cardTypes ?? state.cardTypes,
    fog,
    turnOrder: state.turnOrder,
    players: state.players.map((p) => ({
      id: p.id,
      name: displayName(state, p.id),
      status: p.status,
      passiveReason: p.passiveReason ?? null,
      consecutiveSkips: p.consecutiveSkips,
      // §12.2: counts only, and in full fog not even that for other players (until the game ends).
      cardCount: fog === "full" && p.id !== viewer.playerId ? null : p.hand.length,
      isMe: p.id === viewer.playerId,
    })),
    countries,
    drawPileCount: state.drawPile.length,
    setsCashed: state.setsCashed,
    draft: state.draft ? {
      next: state.draft.order[state.draft.next] ?? null,
      picksLeft: state.draft.order.length - state.draft.next,
      // Who picks next, in order (snake order, §4.2), so the page can show why someone picks twice in a row.
      upcoming: state.draft.order.slice(state.draft.next, state.draft.next + 8),
    } : null,
    turn: state.turn,
    winner: state.winner,
    endReason: state.endReason ?? null,
    finishedAt: state.finishedAt ?? null,
    seq: state.seq ?? 0,
    limits: { attacks: state.config.attacksPerTurn, fortifications: state.config.fortificationsPerTurn, adjacentOnly: state.config.adjacentFortifyOnly },
    // Your reinforcement maths, while it's your turn (§6).
    myReinforcements: me && state.turn.player === me.id && state.stage === "playing" ? reinforcementBreakdown(state, me.id) : null,
    // Your cards, with their deck index so you can pick them to cash.
    myHand: me ? me.hand.map((i) => ({ id: i, ...state.deck[i] })) : null,
    startedAt: state.startedAt,
  };
}
