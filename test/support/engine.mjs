// Helpers for the rules-engine tests: build games, set up boards, check invariants.
import assert from "node:assert/strict";
import { build } from "./fakes.mjs";

const { createInitialState } = await build("engine/setup.js");
export const turns = await build("engine/turns.js");
export const { viewFor } = await build("engine/view.js");
export const { validateConfig, setValue } = await build("config.js");
export const { mapById } = await build("maps.js");
const { applyAction, beginGame, newCtx, ownedBy, RuleError } = turns;

export const ok = (c, msg) => assert.ok(c, msg);
export const rejects = (f, re, msg) => {
  try { f(); } catch (e) { ok(e instanceof RuleError && re.test(e.message), msg + ": " + e.message); return; }
  assert.fail(msg + " (allowed)");
};
export const P = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, slot: i + 1, name: 'P' + (i + 1) }));
export const T0 = Date.parse('2026-12-01T00:00:00Z');
export function game(cfg, n = 2, now = T0) {
  const s = createInitialState('g', validateConfig({ minPlayers: n, maxPlayers: n, map: 3, ...cfg }), P(n), new Date(now), 'Test game');
  const ctx = newCtx(now); beginGame(s, ctx); return { s, ctx };
}
export const act = (s, id, a, now = T0) => { const ctx = newCtx(now); applyAction(s, id, a, ctx); return ctx; };
export const shapes = mapById(3);
// Give the board to players by hand: everything to p1 except listed.
export function setBoard(s, owners, troops = 3) {
  for (const id of shapes.countryIds) s.countries[id] = { owner: owners[id] ?? s.turnOrder[0], troops };
}
export function invariants(s, label) {
  for (const [id, c] of Object.entries(s.countries)) {
    if (s.stage !== 'draft' && (c.owner === null || c.troops < 1)) { ok(false, `${label}: country ${id} owner ${c.owner} troops ${c.troops}`); return; }
  }
  const all = [...s.drawPile, ...s.players.flatMap((p) => p.hand)].sort((a, b) => a - b);
  if (all.length !== s.deck.length || all.some((v, i) => v !== i)) ok(false, `${label}: cards lost or duplicated (${all.length}/${s.deck.length})`);
  for (const p of s.players) if (p.status === 'eliminated' && ownedBy(s, p.id).length) ok(false, `${label}: eliminated player owns countries`);
}
