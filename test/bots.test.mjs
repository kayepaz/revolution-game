// Random bots play whole games while every rule that must always hold is checked:
// no empty or ownerless country, every card in exactly one place, no knocked-out
// player owning land, and every game either finishes or keeps progressing.
// BOT_GAMES sets how many games (default 60; 240 for a long run).
import { test } from "node:test";
import { turns, viewFor, validateConfig, mapById, ok, P, T0, invariants } from "./support/engine.mjs";
import { build } from "./support/fakes.mjs";

const { createInitialState } = await build("engine/setup.js");
const { applyAction, beginGame, newCtx, processTimeouts, ownedBy, findSet, nextDeadline, RuleError } = turns;
const GAMES = Number(process.env.BOT_GAMES ?? 60);

test(`${GAMES} random bot games, rules checked throughout`, { timeout: 30 * 60 * 1000 }, () => {
  function bot(s, id, now, rnd) {
    const t = s.turn, me = s.players.find((p) => p.id === id);
    const map = mapById(s.mapId);
    const mine = () => ownedBy(s, id);
    if (s.stage === 'draft') { const free = Object.entries(s.countries).filter(([, c]) => c.owner === null); return { type: 'pick', country: Number(free[Math.floor(rnd() * free.length)][0]) }; }
    if (t.player !== id) return s.config.turnMode === 'nonsequential' ? { type: 'start' } : null;
    if (t.phase === 'cards') { const set = findSet(s, id); if (set && (me.hand.length >= 10 || rnd() < 0.7)) return { type: 'cash', cards: set }; return { type: 'endCards' }; }
    if (t.phase === 'reinforce' && t.pool === 0) return { type: 'endReinforce' }; // FR-13: Next Phase: Attack
    if (t.phase === 'reinforce' || t.placePool > 0) {
      if (t.phase === 'attack' && me.hand.length >= 10) return { type: 'cash', cards: findSet(s, id) };
      const front = mine().filter((c) => map.neighbours[c].some((n) => s.countries[n].owner !== id));
      const pickc = (front.length ? front : mine())[Math.floor(rnd() * (front.length || mine().length))];
      const left = t.phase === 'reinforce' ? t.pool : t.placePool;
      return { type: 'place', country: pickc, count: 1 + Math.floor(rnd() * left) };
    }
    if (t.phase === 'attack') {
      if (me.hand.length >= 10) return { type: 'cash', cards: findSet(s, id) };
      if (t.pendingMove) return { type: 'move', count: Math.floor(rnd() * (t.pendingMove.extraMax + 1)) };
      const opts = [];
      for (const c of mine()) if (s.countries[c].troops >= 2) for (const n of map.neighbours[c]) if (s.countries[n].owner !== id) opts.push([c, n]);
      if (opts.length && rnd() < 0.93 && (t.attacksUsed < s.config.attacksPerTurn || t.currentAttack)) {
        const [f, to] = t.currentAttack && s.countries[t.currentAttack.from].troops >= 2 && s.countries[t.currentAttack.to].owner !== id && rnd() < 0.8 ? [t.currentAttack.from, t.currentAttack.to] : opts[Math.floor(rnd() * opts.length)];
        if (!(t.attacksUsed >= s.config.attacksPerTurn && !(t.currentAttack && t.currentAttack.from === f && t.currentAttack.to === to)))
          return { type: 'attack', from: f, to, dice: Math.min(3, s.countries[f].troops - 1) };
      }
      return { type: 'endAttack' };
    }
    if (t.phase === 'fortify') {
      if (rnd() < 0.4 && t.fortificationsUsed < s.config.fortificationsPerTurn) {
        const srcs = mine().filter((c) => s.countries[c].troops > 1);
        if (srcs.length) { const f = srcs[0]; const to = map.neighbours[f].find((n) => s.countries[n].owner === id); if (to !== undefined) return { type: 'fortify', from: f, to, count: 1 }; }
      }
      return { type: 'endTurn' };
    }
    return null;
  }
  let seed = 1; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const results = { won: 0, abandoned: 0, stuck: 0, actions: 0, eliminations: 0, timeouts: 0, cashes: 0 };
  for (let g = 0; g < GAMES; g++) {
    const n = 2 + (g % 5);
    const cfg = { map: g % 5, turnMode: g % 2 ? 'nonsequential' : 'sequential', assignment: g % 3 === 0 ? 'draft' : 'deal', startingCards: g % 4, fog: ['off', 'troops', 'full'][g % 3],
      maxConsecutiveSkips: g % 7 === 0 ? 1 : 3, attacksPerTurn: 30, startingTroops: 2, maxCardIncreases: g % 2 ? 0 : 5, adjacentFortifyOnly: g % 4 === 1 };
    let now = T0;
    const s = createInitialState('g' + g, validateConfig({ minPlayers: n, maxPlayers: n, ...cfg }), P(n), new Date(now), 'Bot game');
    beginGame(s, newCtx(now));
    let steps = 0;
    while (s.stage !== 'finished' && steps < 40000) {
      steps++;
      // occasionally let a timer run out instead of acting
      if (rnd() < 0.004) { now = nextDeadline(s) + 1; const c = newCtx(now); processTimeouts(s, c); results.timeouts++; invariants(s, `game ${g} timeout`); continue; }
      const ids = s.stage === 'draft' || s.config.turnMode === 'sequential' ? [s.turn.player] : (s.turn.player !== null ? [s.turn.player] : s.players.filter((p) => p.status === 'active' && !s.turn.played.includes(p.id)).map((p) => p.id));
      const id = ids[Math.floor(rnd() * ids.length)];
      if (id == null) { now = nextDeadline(s) + 1; processTimeouts(s, newCtx(now)); continue; }
      const a = bot(s, id, now, rnd);
      if (!a) { now = nextDeadline(s) + 1; processTimeouts(s, newCtx(now)); continue; }
      try { const c = newCtx(now); applyAction(s, id, a, c); results.actions++; if (c.log.some((l) => l.type === 'eliminated')) results.eliminations++; if (a.type === 'cash') results.cashes++; }
      catch (e) { if (!(e instanceof RuleError)) throw e; ok(false, `game ${g}: bot made an illegal move ${JSON.stringify(a)}: ${e.message} (phase ${s.turn.phase})`); break; }
      if (steps % 25 === 0) invariants(s, `game ${g} step ${steps}`);
      for (const p of s.players) viewFor(s, { playerId: p.id });
    }
    invariants(s, `game ${g} end`);
    if (s.stage !== 'finished' && s.turn.round < 100) ok(false, `game ${g} stalled at round ${s.turn.round}`);
    if (s.stage !== 'finished') { results.stuck++; if (process.env.DIAG) console.log('unfinished', g, JSON.stringify({ stage: s.stage, mode: s.config.turnMode, round: s.turn.round, phase: s.turn.phase, player: s.turn.player, alive: s.players.map((p) => p.status + ':' + ownedBy(s, p.id).length + 'c/' + ownedBy(s, p.id).reduce((n, c) => n + s.countries[c].troops, 0) + 't/' + p.hand.length + 'h') })); }
    else results[s.endReason]++;
  }
  ok(results.won + results.abandoned >= Math.floor(GAMES * 0.8), `bot games: ${results.won} won, ${results.abandoned} abandoned, ${results.stuck} still going after 40,000 moves (each past round 100)`);
  console.log(`bots: ${GAMES} games, ${results.actions} moves, ${results.eliminations} knock-outs, ${results.cashes} sets cashed, ${results.timeouts} timeouts; ${results.won} won, ${results.abandoned} abandoned, ${results.stuck} long stalemates`);
});
