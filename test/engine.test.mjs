// The rules engine (RULES.md §4.2, §5–§11), rule by rule.
import { test } from "node:test";
import { turns, viewFor, validateConfig, setValue, ok, rejects, T0, game, act, shapes, setBoard, invariants } from "./support/engine.mjs";

const { newCtx, processTimeouts, reinforcementBreakdown, ownedBy, findSet, isSet, nextDeadline } = turns;

test("game start and reinforcements (§6)", () => {
  const { s, ctx } = game({});
  const first = s.turnOrder[0];
  ok(s.stage === 'playing' && s.turn.player === first && s.turn.phase === 'cards', 'sequential: first player begins in the cards phase, even with no cards');
  rejects(() => act(s, first, { type: 'place', country: ownedBy(s, first)[0], count: 1 }), /no troops/, 'cannot place before leaving the cards phase');
  act(s, first, { type: 'endCards' });
  ok(s.turn.phase === 'reinforce', 'Next Phase: reinforce');
  const b = reinforcementBreakdown(s, first);
  ok(s.turn.pool === b.total && b.total === 3 + Math.floor(21 / 3) + b.continents.reduce((n, c) => n + c.bonus, 0), `pool = min 3 + floor(21/3) + continents = ${b.total}`);
  ok(ctx.alerts.some((a) => a.kind === 'gameStart') && ctx.alerts.some((a) => a.kind === 'turn' && a.players[0] === first), 'start + turn alerts');
  const other = s.turnOrder[1];
  rejects(() => act(s, other, { type: 'place', country: ownedBy(s, other)[0], count: 1 }), /not your turn/, 'other player cannot act');
  rejects(() => act(s, first, { type: 'place', country: ownedBy(s, other)[0], count: 1 }), /own/, 'cannot place on enemy');
  rejects(() => act(s, first, { type: 'attack', from: 0, to: 1, dice: 1 }), /reinforcements first/, 'cannot attack before placing');
  rejects(() => act(s, first, { type: 'endTurn' }), /reinforcements/, 'cannot end turn before placing');
  const mine = ownedBy(s, first)[0], before = s.countries[mine].troops, pool = s.turn.pool;
  act(s, first, { type: 'place', country: mine, count: 2 });
  ok(s.countries[mine].troops === before + 2 && s.turn.pool === pool - 2 && s.turn.phase === 'reinforce', 'place 2, still reinforcing');
  rejects(() => act(s, first, { type: 'place', country: mine, count: pool }), /Place 1 to/, 'cannot over-place');
  act(s, first, { type: 'place', country: mine, count: pool - 2 });
  ok(s.turn.phase === 'reinforce' && s.turn.pool === 0, 'all placed: still in reinforce until the player moves on (FR-13)');
  rejects(() => act(s, first, { type: 'place', country: mine, count: 1 }), /All your troops are placed/, 'nothing left to place');
  rejects(() => act(s, first, { type: 'attack', from: 0, to: 1, dice: 1 }), /Go on to the attack phase/, 'cannot attack before Next Phase');
  act(s, first, { type: 'endReinforce' });
  ok(s.turn.phase === 'attack', 'Next Phase: Attack');
  rejects(() => act(s, first, { type: 'endReinforce' }), /not in the reinforce phase/, 'only once');
  const v = viewFor(s, { playerId: first });
  ok(v.myReinforcements && v.myReinforcements.total === b.total && v.seq === 0 && v.limits.attacks === 10, 'view has reinforcement maths and limits');
});

test("attacks, dice, conquest, move-in and the card (§7)", () => {
  const { s } = game({ attacksPerTurn: 2 });
  const [a, d] = s.turnOrder;
  // Shapes: 0-1, 0-2 adjacent. a owns 0 (20 troops), d owns 1 (1 troop) and 2.
  setBoard(s, { 1: d, 2: d, 5: d }, 3); s.countries[0].troops = 20; s.countries[1].troops = 1; s.countries[2].troops = 30;
  s.turn.phase = 'attack'; s.turn.pool = 0;
  rejects(() => act(s, a, { type: 'attack', from: 0, to: 3, dice: 3 }), /neighbouring|someone else/, 'non-adjacent/own target rejected');
  rejects(() => act(s, a, { type: 'attack', from: 0, to: 1, dice: 4 }), /1 to 3/, '4 dice rejected');
  s.countries[0].troops = 2;
  rejects(() => act(s, a, { type: 'attack', from: 0, to: 1, dice: 2 }), /at least 3/, 'need dice+1 troops');
  s.countries[0].troops = 20;
  let c = act(s, a, { type: 'attack', from: 0, to: 1, dice: 3 });
  const r = s.turn.lastRoll;
  ok(r.defender.length === 1 && r.attacker.length === 3 && r.attackerLost + r.defenderLost === 1, 'defender with 1 troop rolls 1 die; 1 comparison');
  ok(r.attacker.join() === [...r.attacker].sort((x, y) => y - x).join(), 'dice sorted high to low');
  if (r.conquered) {
    ok(s.countries[1].owner === a && s.countries[1].troops === 3 && s.countries[0].troops === 17 && s.turn.pendingMove.extraMax === 16, 'conquest: min 3 moved in, up to 16 more');
    rejects(() => act(s, a, { type: 'attack', from: 0, to: 2, dice: 3 }), /move into/, 'must settle move-in first');
    rejects(() => act(s, a, { type: 'move', count: 17 }), /0 to 16/, 'cannot move too many');
    act(s, a, { type: 'move', count: 5 });
    ok(s.countries[1].troops === 8 && s.countries[0].troops === 12 && !s.turn.pendingMove, 'moved 5 more');
    ok(s.turn.conquered && s.turn.attacksUsed === 1, 'conquered flag, 1 attack used');
  } else {
    ok(s.countries[0].troops === 19 && s.countries[1].troops === 1, 'defender won the tie/higher: attacker lost 1');
  }
  // §7.3 attack counting
  const { s: s2 } = game({ attacksPerTurn: 2 });
  const [a2, d2] = s2.turnOrder;
  setBoard(s2, { 1: d2, 2: d2 }, 3); s2.countries[0].troops = 500; s2.countries[1].troops = 400; s2.countries[2].troops = 400;
  s2.turn.phase = 'attack'; s2.turn.pool = 0;
  act(s2, a2, { type: 'attack', from: 0, to: 1, dice: 3 }); act(s2, a2, { type: 'attack', from: 0, to: 1, dice: 3 }); act(s2, a2, { type: 'attack', from: 0, to: 1, dice: 2 });
  ok(s2.turn.attacksUsed === 1, 'repeated rolls on the same pair = 1 attack');
  ok(s2.turn.lastRoll.defender.length === 2, 'defender with 2+ troops rolls 2 dice');
  act(s2, a2, { type: 'attack', from: 0, to: 2, dice: 3 });
  ok(s2.turn.attacksUsed === 2, 'switching target = new attack');
  rejects(() => act(s2, a2, { type: 'attack', from: 0, to: 1, dice: 3 }), /all 2 attacks/, 'coming back to the first pair counts again, over limit');
  act(s2, a2, { type: 'attack', from: 0, to: 2, dice: 3 });
  ok(s2.turn.attacksUsed === 2, 'continuing current pair still allowed at limit');
  // dice statistics: d6 3v2 sanity over many rolls
  let aw = 0, n = 0;
  for (let i = 0; i < 3000; i++) { s2.countries[0].troops = 500; s2.countries[2].troops = 400; act(s2, a2, { type: 'attack', from: 0, to: 2, dice: 3 }); aw += s2.turn.lastRoll.defenderLost; n += 2; }
  ok(aw / n > 0.5 && aw / n < 0.6, `3v2 d6: attacker wins ${(aw / n * 100).toFixed(1)}% of comparisons (expected ~54%)`);
  // card award once at end of attack
  const { s: s3 } = game({});
  const [a3, d3] = s3.turnOrder;
  setBoard(s3, { 1: d3, 2: d3, 40: d3 }, 3); s3.countries[0].troops = 50; s3.countries[1].troops = 1;
  s3.turn.phase = 'attack'; s3.turn.pool = 0;
  while (s3.countries[1].owner !== a3) { s3.countries[0].troops = 50; act(s3, a3, { type: 'attack', from: 0, to: 1, dice: 3 }); }
  act(s3, a3, { type: 'move', count: 0 });
  s3.countries[2].troops = 1;
  while (s3.countries[2].owner !== a3) { s3.countries[0].troops = 50; s3.turn.currentAttack = { from: 0, to: 2 }; act(s3, a3, { type: 'attack', from: 0, to: 2, dice: 3 }); }
  if (s3.turn.pendingMove) act(s3, a3, { type: 'move', count: 0 });
  const handBefore = s3.players.find((p) => p.id === a3).hand.length;
  act(s3, a3, { type: 'endAttack' });
  ok(s3.players.find((p) => p.id === a3).hand.length === handBefore + 1 && s3.turn.phase === 'fortify', 'exactly 1 card for 2 conquests, at end of attack');
  invariants(s3, 'card award');
});

test("fortification (§10)", () => {
  const { s } = game({ fortificationsPerTurn: 2 });
  const [a, d] = s.turnOrder;
  // a owns 0,1,2,3 (0-1,0-2,1-2,2-3 adjacent), d owns the rest.
  const own = {}; for (const id of shapes.countryIds) own[id] = d; own[0] = own[1] = own[2] = own[3] = a;
  setBoard(s, own, 5);
  s.turn.phase = 'fortify';
  rejects(() => act(s, a, { type: 'fortify', from: 0, to: 4, count: 1 }), /own/, 'cannot fortify into enemy');
  rejects(() => act(s, a, { type: 'fortify', from: 0, to: 1, count: 5 }), /1 to 4/, 'must leave 1 behind');
  act(s, a, { type: 'fortify', from: 0, to: 3, count: 4 });
  ok(s.countries[0].troops === 1 && s.countries[3].troops === 9, 'fortify along a chain of own countries (0→2→3)');
  act(s, a, { type: 'fortify', from: 3, to: 0, count: 8 });
  ok(s.countries[0].troops === 9, 'troops moved earlier can move again');
  rejects(() => act(s, a, { type: 'fortify', from: 1, to: 2, count: 1 }), /all 2 fortifications/, 'fortification limit');
  // not connected
  const { s: s2 } = game({});
  const [a2, d2] = s2.turnOrder;
  const own2 = {}; for (const id of shapes.countryIds) own2[id] = d2; own2[0] = a2; own2[3] = a2;
  setBoard(s2, own2, 5); s2.turn.phase = 'fortify';
  rejects(() => act(s2, a2, { type: 'fortify', from: 0, to: 3, count: 1 }), /aren't connected/, 'unconnected rejected');
  const { s: s3 } = game({ adjacentFortifyOnly: true });
  const [a3, d3] = s3.turnOrder;
  const own3 = {}; for (const id of shapes.countryIds) own3[id] = d3; own3[0] = own3[2] = own3[3] = a3;
  setBoard(s3, own3, 5); s3.turn.phase = 'fortify';
  rejects(() => act(s3, a3, { type: 'fortify', from: 0, to: 3, count: 1 }), /neighbouring/, 'adjacent-only: chain rejected');
  act(s3, a3, { type: 'fortify', from: 0, to: 2, count: 1 });
  ok(s3.countries[2].troops === 6, 'adjacent-only: neighbour allowed');
});

test("turn order and rounds (§11.1)", () => {
  const { s } = game({}, 3);
  const order = [...s.turnOrder];
  const play = (id) => { act(s, id, { type: 'endCards' }); act(s, id, { type: 'place', country: ownedBy(s, id)[0], count: s.turn.pool }); act(s, id, { type: 'endTurn' }); };
  play(order[0]); ok(s.turn.player === order[1] && s.turn.round === 1, 'next player, same round');
  play(order[1]); play(order[2]);
  ok(s.turn.player === order[0] && s.turn.round === 2, 'wraps to first player, round 2');
  ok(s.players.every((p) => p.consecutiveSkips === 0), 'no skips');
});

test("cards: sets, escalation, country bonus, 10-card limit (§8)", () => {
  const { s } = game({ armiesPerSet: 5, cardIncrement: 2, maxCardIncreases: 2, cardCountryBonus: 2 });
  const [a, d] = s.turnOrder;
  const me = s.players.find((p) => p.id === a);
  const byType = (t, owner) => s.deck.map((c, i) => ({ ...c, i })).filter((c) => c.type === t && s.countries[c.country].owner === owner && s.drawPile.includes(c.i));
  const take = (cards) => { for (const c of cards) { s.drawPile.splice(s.drawPile.indexOf(c.i), 1); me.hand.push(c.i); } };
  const mixed = [byType(0, a)[0], byType(1, a)[0], byType(2, d)[0]];
  take(mixed);
  ok(isSet([0, 1, 2]) && isSet([1, 1, 1]) && !isSet([0, 0, 1]), 'set rules');
  // restart the turn so it begins in the cards phase
  s.turn.phase = 'cards'; s.turn.pool = 0; s.turn.cardArmies = 0;
  const own0 = s.countries[mixed[0].country].troops, foe = s.countries[mixed[2].country].troops;
  act(s, a, { type: 'cash', cards: mixed.map((c) => c.i) });
  ok(s.turn.cardArmies === 5 && s.setsCashed === 1, 'first set worth 5');
  ok(s.countries[mixed[0].country].troops === own0 + 2 && s.countries[mixed[2].country].troops === foe, '+2 on own card country, none on enemy country');
  ok(me.hand.length === 0 && s.drawPile.length === s.deck.length - s.players.reduce((n, p) => n + p.hand.length, 0), 'cards back in the pile');
  rejects(() => act(s, a, { type: 'cash', cards: [0, 1, 2] }), /from your hand/, 'cannot cash cards you do not hold');
  act(s, a, { type: 'endCards' });
  ok(s.turn.phase === 'reinforce' && s.turn.pool === reinforcementBreakdown(s, a).total + 5, 'card armies added to the reinforcement pool');
  ok([0, 1, 2, 3, 4].map((n) => setValue(s.config, n)).join() === '5,7,9,9,9', 'escalation capped after 2 increases');
  // 10 cards: must cash before reinforcing
  const { s: s2 } = game({});
  const [b] = s2.turnOrder; const me2 = s2.players.find((p) => p.id === b);
  me2.hand = s2.drawPile.splice(0, 10);
  s2.turn.phase = 'cards'; s2.turn.pool = 0;
  rejects(() => act(s2, b, { type: 'endCards' }), /must cash/, '10 cards: cannot skip cashing');
  act(s2, b, { type: 'cash', cards: findSet(s2, b) });
  act(s2, b, { type: 'endCards' });
  ok(s2.turn.phase === 'reinforce', 'after cashing to 7 cards, can reinforce');
  invariants(s2, 'cards');
});

test("elimination, forced cash and winning (§9)", () => {
  const { s } = game({}, 3);
  const [a, d, e] = s.turnOrder;
  const own = {}; for (const id of shapes.countryIds) own[id] = e; own[0] = a; own[1] = d;
  setBoard(s, own, 3); s.countries[0].troops = 300; s.countries[1].troops = 1;
  const A = s.players.find((p) => p.id === a), D = s.players.find((p) => p.id === d);
  A.hand = s.drawPile.splice(0, 5); D.hand = s.drawPile.splice(0, 6);
  s.turn.phase = 'attack'; s.turn.pool = 0;
  while (s.countries[1].owner !== a) { s.countries[0].troops = 300; act(s, a, { type: 'attack', from: 0, to: 1, dice: 3 }); }
  ok(D.status === 'eliminated' && A.hand.length === 11 && D.hand.length === 0, 'eliminated: cards taken (5 + 6 = 11)');
  ok(s.stage === 'playing', 'game goes on with a third player left');
  act(s, a, { type: 'move', count: 0 });
  rejects(() => act(s, a, { type: 'attack', from: 0, to: 2, dice: 3 }), /10 or more cards/, 'must cash before attacking on');
  act(s, a, { type: 'cash', cards: findSet(s, a) });
  ok(A.hand.length === 8 && s.turn.placePool > 0, 'forced cash: troops to place now');
  rejects(() => act(s, a, { type: 'attack', from: 0, to: 2, dice: 3 }), /Place your troops/, 'must place before attacking on');
  const pp = s.turn.placePool;
  act(s, a, { type: 'place', country: 1, count: pp });
  ok(s.turn.placePool === 0 && s.turn.phase === 'attack', 'placed mid-attack, still attacking');
  invariants(s, 'elimination');
  // win
  const { s: w } = game({});
  const [wa, wd] = w.turnOrder;
  const own2 = {}; for (const id of shapes.countryIds) own2[id] = wa; own2[1] = wd;
  setBoard(w, own2, 3); w.countries[0].troops = 300; w.countries[1].troops = 1; w.turn.phase = 'attack'; w.turn.pool = 0;
  let ctx;
  while (w.stage !== 'finished') { w.countries[0].troops = 300; ctx = act(w, wa, { type: 'attack', from: 0, to: 1, dice: 3 }); }
  ok(w.winner === wa && w.endReason === 'won' && ctx.alerts.some((x) => x.kind === 'gameEnd'), 'last player standing wins; game-end alert');
  rejects(() => act(w, wa, { type: 'endTurn' }), /over/, 'no actions after the end');
  ok(nextDeadline(w) === null, 'no timers after the end');
  ok(viewFor(w, { playerId: wd }).countries[5].troops !== null, 'finished game: fog lifted');
});

test("cash any set after a knockout (FR-19, §9)", () => {
  // Three players: a knocks d out, taking d's 3 cards (a set) into a hand of 5: under 10, so no forced cash.
  const setup = (cashAfterKnockout) => {
    const { s } = game({ cashAfterKnockout }, 3);
    const [a, d, e] = s.turnOrder;
    const own = {}; for (const id of shapes.countryIds) own[id] = e; own[0] = a; own[1] = d;
    setBoard(s, own, 3); s.countries[0].troops = 300; s.countries[1].troops = 1;
    const A = s.players.find((p) => p.id === a), D = s.players.find((p) => p.id === d);
    const ofType = (t) => s.drawPile.filter((i) => s.deck[i].type === t);
    const set = ofType(0).slice(0, 3);
    s.drawPile = s.drawPile.filter((i) => !set.includes(i));
    D.hand = set; A.hand = [ofType(1)[0], ofType(2)[0]]; s.drawPile = s.drawPile.filter((i) => !A.hand.includes(i));
    s.turn.phase = 'attack'; s.turn.pool = 0;
    while (s.countries[1].owner !== a) { s.countries[0].troops = 300; act(s, a, { type: 'attack', from: 0, to: 1, dice: 3 }); }
    return { s, a, A, set };
  };
  {
    const { s, a, set } = setup(false);
    ok(!s.turn.knockoutCash, 'option off: no chance to cash');
    act(s, a, { type: 'move', count: 0 });
    rejects(() => act(s, a, { type: 'cash', cards: set }), /start of your turn/, 'option off: the set waits for next turn');
  }
  {
    const { s, a, A, set } = setup(true);
    ok(s.turn.knockoutCash === true && A.hand.length === 5, 'option on: chance to cash after the knockout');
    rejects(() => act(s, a, { type: 'cash', cards: set }), /move into the country/, 'move in first');
    act(s, a, { type: 'move', count: 0 });
    const sets = s.setsCashed;
    rejects(() => act(s, a, { type: 'attack', from: 0, to: 99, dice: 3 }), /./, 'a refused attack...');
    ok(s.turn.knockoutCash === true, '...keeps the chance open');
    act(s, a, { type: 'cash', cards: set });
    ok(A.hand.length === 2 && s.turn.placePool > 0 && s.setsCashed === sets + 1, 'any set cashed (2 cards left), troops to place now, counts toward escalation');
    rejects(() => act(s, a, { type: 'attack', from: 0, to: 2, dice: 3 }), /Place your troops/, 'place before attacking on');
    act(s, a, { type: 'place', country: 1, count: s.turn.placePool });
    act(s, a, { type: 'attack', from: 0, to: 2, dice: 3 });
    ok(s.turn.knockoutCash === false, 'the next attack ends the chance');
    invariants(s, 'knockout cash');
  }
  {
    const { s, a } = setup(true);
    act(s, a, { type: 'move', count: 0 });
    act(s, a, { type: 'endAttack' });
    ok(s.turn.knockoutCash === false && s.turn.phase === 'fortify', 'leaving the attack phase ends it too');
    rejects(() => act(s, a, { type: 'cash', cards: findSet(s, a) }), /start of your turn/, 'no cashing in fortify');
  }
  ok(validateConfig({}).cashAfterKnockout === false && validateConfig({ cashAfterKnockout: true }).cashAfterKnockout === true, 'config: off by default');
});

test("timers, skips, removal, passive players, abandoned games (§11)", () => {
  const { s } = game({ maxConsecutiveSkips: 2, skipTimerDays: 1 }, 3);
  const [a, b, c] = s.turnOrder;
  const day = 86400000;
  let now = T0;
  const timeout = () => { now = nextDeadline(s) + 1; const ctx = newCtx(now); processTimeouts(s, ctx); return ctx; };
  const before = ownedBy(s, a).reduce((n, id) => n + s.countries[id].troops, 0);
  const pool = reinforcementBreakdown(s, a).total;
  let ctx = timeout();
  ok(s.turn.player === b && ownedBy(s, a).reduce((n, id) => n + s.countries[id].troops, 0) === before + pool, 'timeout: troops auto-placed, next player');
  ok(s.players.find((p) => p.id === a).consecutiveSkips === 1 && ctx.log.some((l) => l.type === 'skipped'), 'untouched turn = skip 1');
  // b acts then times out: not a skip
  act(s, b, { type: 'endCards' }, now); act(s, b, { type: 'place', country: ownedBy(s, b)[0], count: 1 }, now);
  timeout();
  ok(s.players.find((p) => p.id === b).consecutiveSkips === 0 && s.turn.player === c, 'partly played turn that times out is not a skip');
  // c plays normally
  act(s, c, { type: 'endCards' }, now); act(s, c, { type: 'place', country: ownedBy(s, c)[0], count: s.turn.pool }, now); act(s, c, { type: 'endTurn' }, now);
  ok(s.turn.player === a && s.turn.round === 2, 'back to a, round 2');
  ctx = timeout();
  const A = s.players.find((p) => p.id === a);
  ok(A.status === 'passive' && A.passiveReason === 'removed' && ctx.log.some((l) => l.type === 'removed'), '2nd skip in a row: removed, passive');
  // a's turns now happen automatically
  act(s, b, { type: 'endCards' }, now); act(s, b, { type: 'place', country: ownedBy(s, b)[0], count: s.turn.pool }, now); act(s, b, { type: 'endTurn' }, now);
  const aTroops = ownedBy(s, a).reduce((n, id) => n + s.countries[id].troops, 0);
  act(s, c, { type: 'endCards' }, now); act(s, c, { type: 'place', country: ownedBy(s, c)[0], count: s.turn.pool }, now); ctx = act(s, c, { type: 'endTurn' }, now);
  ok(s.turn.player === b && s.turn.round === 4 - 1 && ctx.log.some((l) => l.type === 'autoReinforce' && l.players[0] === a), 'passive player auto-reinforced and passed over');
  ok(ownedBy(s, a).reduce((n, id) => n + s.countries[id].troops, 0) > aTroops, 'passive player got troops');
  rejects(() => act(s, a, { type: 'endTurn' }, now), /can't take turns/, 'removed player cannot act');
  // everyone else resigns → abandoned
  act(s, c, { type: 'resign' }, now);
  ok(s.stage === 'playing', 'one active player left: game goes on (passives must be conquered)');
  ctx = act(s, b, { type: 'resign' }, now);
  ok(s.stage === 'finished' && s.winner === null && s.endReason === 'abandoned' && ctx.alerts.some((x) => x.kind === 'gameEnd'), 'no active players left: ends with no winner');
  invariants(s, 'timeouts');
});

test("non-sequential rounds, board lock, idle timeout (§11.2)", () => {
  const { s, ctx: c0 } = game({ turnMode: 'nonsequential', turnTimerDays: 1, maxConsecutiveSkips: 3 }, 3);
  const [a, b, c] = s.turnOrder;
  ok(s.turn.player === null && s.turn.round === 1 && c0.alerts.some((x) => x.kind === 'turn' && x.players.length === 3), 'round 1: nobody holds the lock; all alerted');
  rejects(() => act(s, a, { type: 'place', country: ownedBy(s, a)[0], count: 1 }), /Start your turn/, 'must start turn first');
  act(s, b, { type: 'start' });
  ok(s.turn.player === b && s.turn.phase === 'cards' && s.turn.lockExpires, 'b takes the lock (cards phase first)');
  rejects(() => act(s, a, { type: 'start' }), /taking their turn/, 'board locked for others');
  act(s, b, { type: 'endCards' }); act(s, b, { type: 'place', country: ownedBy(s, b)[0], count: s.turn.pool }); act(s, b, { type: 'endTurn' });
  ok(s.turn.player === null && s.turn.played.includes(b), 'b played; lock free');
  rejects(() => act(s, b, { type: 'start' }), /already played/, 'one turn per round');
  // a starts and goes idle 15 min with nothing done → skip
  act(s, a, { type: 'start' }, T0 + 1000);
  let ctx = newCtx(T0 + 1000 + 15 * 60000 + 1); processTimeouts(s, ctx);
  ok(s.turn.player === null && s.turn.played.includes(a) && s.players.find((p) => p.id === a).consecutiveSkips === 1, 'idle 15 min: turn ends, counts as played, untouched = skip');
  // c never plays; round timer runs out
  ctx = newCtx(Date.parse(s.turn.deadline) + 1); processTimeouts(s, ctx);
  ok(s.turn.round === 2 && s.turn.played.length === 0 && s.players.find((p) => p.id === c).consecutiveSkips === 1, 'round timer: c auto-reinforced + skip; round 2');
  ok(ctx.alerts.some((x) => x.kind === 'turn' && /Round 2/.test(x.text)), 'round 2 alert');
  // everyone plays → new round immediately
  for (const id of [a, b, c]) { act(s, id, { type: 'start' }, ctx.now); act(s, id, { type: 'endCards' }, ctx.now); act(s, id, { type: 'place', country: ownedBy(s, id)[0], count: s.turn.pool }, ctx.now); act(s, id, { type: 'endTurn' }, ctx.now); }
  ok(s.turn.round === 3 && s.players.every((p) => p.consecutiveSkips === 0), 'all played: round 3 straight away, skips reset');
  // the last unplayed player resigning ends the round
  act(s, a, { type: 'start' }, ctx.now); act(s, a, { type: 'endCards' }, ctx.now); act(s, a, { type: 'place', country: ownedBy(s, a)[0], count: s.turn.pool }, ctx.now); act(s, a, { type: 'endTurn' }, ctx.now);
  act(s, b, { type: 'start' }, ctx.now); act(s, b, { type: 'endCards' }, ctx.now); act(s, b, { type: 'place', country: ownedBy(s, b)[0], count: s.turn.pool }, ctx.now); act(s, b, { type: 'endTurn' }, ctx.now);
  act(s, c, { type: 'resign' }, ctx.now);
  ok(s.turn.round === 4, 'last waiting player resigns: next round starts');
  invariants(s, 'nonseq');
});

test("snake draft (§4.2)", () => {
  const { s, ctx } = game({ assignment: 'draft', skipTimerDays: 1 }, 3);
  const order = s.turnOrder;
  ok(s.stage === 'draft' && s.turn.player === order[0] && ctx.alerts.some((x) => /pick/.test(x.text)), 'draft: first picker alerted');
  rejects(() => act(s, order[1], { type: 'pick', country: 0 }), /not your pick/, 'out of turn pick rejected');
  act(s, order[0], { type: 'pick', country: 0 });
  rejects(() => act(s, order[1], { type: 'pick', country: 0 }), /already taken/, 'taken country rejected');
  act(s, order[1], { type: 'pick', country: 1 }); act(s, order[2], { type: 'pick', country: 2 });
  ok(s.turn.player === order[2], 'snake: last player picks twice');
  const c2 = newCtx(Date.parse(s.turn.deadline) + 1); processTimeouts(s, c2);
  ok(s.turn.player === order[1] && c2.log.some((l) => l.type === 'pick' && l.auto), 'pick timer: random pick made');
  let guard = 0;
  while (s.stage === 'draft' && guard++ < 100) {
    const free = Object.entries(s.countries).find(([, c]) => c.owner === null)[0];
    act(s, s.turn.player, { type: 'pick', country: Number(free) });
  }
  const counts = order.map((id) => ownedBy(s, id).length);
  ok(s.stage === 'playing' && s.turn.player === order[0] && s.turn.phase === 'cards' && counts.reduce((x, y) => x + y) === 42, `draft done (${counts.join('/')}), first turn begins`);
  ok(Object.values(s.countries).every((c) => c.troops === s.config.startingTroops), 'each picked country got starting troops');
});

test("full fog hides other players' card counts (§12.2)", () => {
  for (const [fog, hidden] of [["full", true], ["troops", false], ["off", false]]) {
    const { s } = game({ fog, startingCards: 2 });
    const [me, other] = s.turnOrder;
    const v = viewFor(s, { playerId: me });
    const card = (id) => v.players.find((p) => p.id === id).cardCount;
    ok(card(me) === 2, `${fog}: you always see your own count`);
    ok(hidden ? card(other) === null : card(other) === 2, `${fog}: other players' counts ${hidden ? "hidden" : "shown"}`);
    ok(viewFor(s, { playerId: null }).players.every((p) => (hidden ? p.cardCount === null : p.cardCount === 2)), `${fog}: spectators the same`);
    if (hidden) {
      s.stage = "finished";
      ok(viewFor(s, { playerId: me }).players.every((p) => p.cardCount === 2), "full fog: counts come back when the game ends");
    }
  }
});
