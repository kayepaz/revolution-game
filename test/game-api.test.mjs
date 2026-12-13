// End to end: whole games through the real Worker and GameRoom code (fake storage):
// actions, timers on the alarm, alerts, results and stats, fog in the log, the
// draft and non-sequential locks, whose turn in the menu, and the dice stats.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build, fakeWorld } from "./support/fakes.mjs";

const { mapById } = await build("maps.js");

test("games played through the API", { timeout: 10 * 60 * 1000 }, async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  const { sql, emails, pushes, alarms, rooms, settle, call } = w;
  const ok = (c, msg) => assert.ok(c, msg);
  const names = ["Kaye", "Mark", "Ann"];
  // Inactivity alerts off here, so each alarm is a timer running out (test/activity.test.mjs covers them).
  await w.player("Kaye", { ntfy_topic: "kaye-topic", alert_email_game_start: 1, inactivity_alert_minutes: 0 });
  await w.player("Mark", { alert_email_game_start: 0, inactivity_alert_minutes: 0 });
  await w.player("Ann", { inactivity_alert_minutes: 0 });
  const idOf = (n) => names.indexOf(n) + 1;
  const doAct = (who, g, a) => call(who, "POST", `/api/games/${g}/action`, a);

  // ---------------------------------------------------------------- sequential 2-player game
  let r = await call('Kaye', 'POST', '/api/games', { name: 'Test war', map: 3, minPlayers: 2, maxPlayers: 2, skipTimerDays: 1, maxConsecutiveSkips: 2, startingCards: 0 });
  const g = r[1].game.id;
  r = await call('Mark', 'POST', `/api/games/${g}/join`); await settle();
  ok(r[1].game.status === 'active', 'full lobby starts');
  // The creator also hears that Mark joined (FR-5); that's not a start email.
  ok(emails.some((e) => e.to === 'kaye@example.com' && e.subject === 'Mark joined Test war (2 of 2 seats filled).'), 'Kaye hears that Mark joined');
  const startEmails = emails.splice(0).filter((e) => !/ joined /.test(e.subject));
  // First player: one merged "your turn" email. The other only gets "game started" if that preference is on (Mark's is off).
  const bb = (await call('Kaye', 'GET', `/api/games/${g}/board`))[1];
  const expected = bb.turn.player === 1 ? 1 : 2;
  ok(startEmails.length === expected && !startEmails.some((e) => e.to === 'mark@example.com' && bb.turn.player !== 2), `start emails follow preferences (${startEmails.length}/${expected}): ${startEmails.map((e) => e.to + ': ' + e.subject).join(' | ')}`);
  ok(pushes.some((p) => p.url.endsWith('/kaye-topic')), 'ntfy push to Kaye');
  let b = (await call('Kaye', 'GET', `/api/games/${g}/board`))[1];
  const first = b.turn.player, firstName = names[first - 1], second = names.find((n) => idOf(n) !== first);
  ok(b.stage === 'playing' && b.turn.phase === 'cards' && b.log.some((l) => l.type === 'turn'), 'board shows turn 1 (in the cards phase), log has entries');
  ok(startEmails.some((e) => e.to === firstName.toLowerCase() + '@example.com' && /your turn/i.test(e.subject)), 'first player\'s email leads with "your turn"');
  ok(alarms.get(g) === Date.parse(b.turn.deadline), 'alarm set for the skip timer');
  r = await call('Kaye', 'GET', `/api/games/${g}/board?since=${b.seq}`); ok(r[1].unchanged === true, 'polling: unchanged since seq');
  r = await doAct(second, g, { type: 'endTurn' }); ok(r[0] === 400 && /not your turn/.test(r[1].error), 'wrong player: 400 with reason');
  r = await call('Ann', 'POST', `/api/games/${g}/action`, { type: 'endTurn' }); ok(r[0] === 403, 'outsider cannot act');
  const mine = Number(Object.entries(b.countries).find(([, c]) => c.owner === first)[0]);
  r = await doAct(firstName, g, { type: 'endCards' });
  const pool = r[1].view.turn.pool;
  ok(r[0] === 200 && r[1].view.turn.phase === 'reinforce' && pool > 0, 'Next Phase from cards: reinforce');
  r = await doAct(firstName, g, { type: 'place', country: mine, count: pool });
  ok(r[0] === 200 && r[1].view.turn.phase === 'reinforce' && r[1].view.turn.pool === 0 && r[1].view.countries[mine].troops === 3 + pool, 'place via API; view returned');
  r = await doAct(firstName, g, { type: 'endTurn' });
  ok(r[1].view.turn.player === idOf(second), 'turn passes');
  await settle(); ok(emails.splice(0).some((e) => e.to === second.toLowerCase() + '@example.com'), 'next player emailed');
  // second player times out twice → removed → passive; first player alone active
  await w.fireAlarm(g);
  b = (await call(firstName, 'GET', `/api/games/${g}/board`))[1];
  ok(b.turn.player === first && b.log.some((l) => l.type === 'skipped'), 'alarm: timeout processed, skip logged');
  r = await doAct(firstName, g, { type: 'endCards' });
  r = await doAct(firstName, g, { type: 'place', country: mine, count: r[1].view.turn.pool }); r = await doAct(firstName, g, { type: 'endTurn' });
  await w.fireAlarm(g);
  b = (await call(firstName, 'GET', `/api/games/${g}/board`))[1];
  ok(b.players.find((p) => p.id === idOf(second)).status === 'passive' && b.log.some((l) => l.type === 'removed'), 'second skip: removed');
  // first player resigns → abandoned (no active players)
  r = await doAct(firstName, g, { type: 'resign' }); await settle();
  ok(r[1].view.stage === 'finished' && r[1].view.endReason === 'abandoned', 'resign of last active player: game over, no winner');
  const row = sql.prepare('SELECT status, winner_id FROM games WHERE id=?').get(g);
  const res = sql.prepare('SELECT player_id, result FROM game_players WHERE game_id=? ORDER BY player_id').all(g).map((x) => x.result).join();
  ok(row.status === 'finished' && row.winner_id === null && /resigned/.test(res) && /removed/.test(res), `D1: finished, results ${res}`);
  const stats = sql.prepare('SELECT games_played, wins, losses FROM players WHERE id IN (1,2)').all();
  ok(stats.every((x) => x.games_played === 1 && x.losses === 1 && x.wins === 0), 'stats: played 1, lost 1 each');
  ok(alarms.get(g) === undefined, 'no alarm after the end');
  await settle(); ok(emails.splice(0).length >= 1, 'game-end emails');
  r = await call('Kaye', 'GET', '/api/games?view=mine'); ok(r[1].games.find((x) => x.id === g).status === 'finished', 'menu shows finished');
  // FR-26: the games page's filters.
  ok(!(await call('Kaye', 'GET', '/api/games?view=mine&when=current'))[1].games.some((x) => x.id === g), 'current: not the finished game');
  ok((await call('Kaye', 'GET', '/api/games?view=mine&when=finished'))[1].games.every((x) => x.status === 'finished'), 'finished only');
  ok((await call('Kaye', 'GET', '/api/games?view=all&when=all'))[1].games.some((x) => x.id === g), 'all games includes it');
  ok((await call('Kaye', 'GET', '/api/games?view=all&when=all&tournament=nosuchtourney'))[1].games.length === 0, 'tournament filter');
  ok((await call('Kaye', 'GET', '/api/games?view=mine&when=soon'))[0] === 400, 'bad filter refused');

  // ---------------------------------------------------------------- full game to a winner, fog on, via API
  r = await call('Kaye', 'POST', '/api/games', { name: 'Fight to the end', map: 3, minPlayers: 2, maxPlayers: 2, fog: 'full', attacksPerTurn: 100, startingTroops: 1 });
  const g2 = r[1].game.id;
  await call('Ann', 'POST', `/api/games/${g2}/join`); await settle(); emails.length = 0;
  const map = mapById(3);
  let guard = 0, view, fogChecks = 0, attacksOnMeSeen = 0;
  while (guard++ < 8000) {
    const who = (await call('Kaye', 'GET', `/api/games/${g2}/board`))[1];
    if (who.stage === 'finished') { view = who; break; }
    const pid = who.turn.player, pn = names[pid - 1];
    let v = (await call(pn, 'GET', `/api/games/${g2}/board`))[1];
    const t = v.turn;
    const own0 = Object.entries(v.countries).filter(([, c]) => c.owner === pid).map(([k]) => Number(k));
    // Put troops on the strongest front-line country, so the bot actually pushes.
    const front = own0.filter((c) => map.neighbours[c].some((n) => v.countries[n].owner !== pid)).sort((x, y) => v.countries[y].troops - v.countries[x].troops);
    const own = front.length ? front : own0;
    let a;
    if (t.phase === 'cards') a = v.myHand.length >= 3 ? null : { type: 'endCards' };
    if (t.phase === 'cards' && !a) {
      const h = v.myHand; let set = null;
      for (let i = 0; i < h.length && !set; i++) for (let j = i + 1; j < h.length && !set; j++) for (let k = j + 1; k < h.length && !set; k++) { const ts = new Set([h[i].type, h[j].type, h[k].type]); if (ts.size !== 2) set = [h[i].id, h[j].id, h[k].id]; }
      a = set ? { type: 'cash', cards: set } : { type: 'endCards' };
    } else if (t.phase === 'reinforce') a = t.pool > 0 ? { type: 'place', country: own[0], count: t.pool } : { type: 'endReinforce' };
    else if (t.phase === 'attack') {
      if (t.pendingMove) a = { type: 'move', count: t.pendingMove.extraMax };
      else if (v.myHand.length >= 10) { const h = v.myHand; let set; for (let i = 0; i < h.length && !set; i++) for (let j = i + 1; j < h.length && !set; j++) for (let k = j + 1; k < h.length && !set; k++) { const ts = new Set([h[i].type, h[j].type, h[k].type]); if (ts.size !== 2) set = [h[i].id, h[j].id, h[k].id]; } a = { type: 'cash', cards: set }; }
      else if (t.placePool > 0) a = { type: 'place', country: own[0], count: t.placePool };
      else {
        let best = null;
        for (const c of own) if (v.countries[c].troops >= 2) for (const n of map.neighbours[c]) if (v.countries[n].owner !== pid && (!best || v.countries[c].troops > v.countries[best[0]].troops)) best = [c, n];
        a = best ? { type: 'attack', from: best[0], to: best[1], dice: Math.min(3, v.countries[best[0]].troops - 1) } : { type: 'endAttack' };
      }
    } else if (t.phase === 'fortify') a = { type: 'endTurn' };
    r = await doAct(pn, g2, a);
    if (r[0] !== 200) { ok(false, `API game: ${JSON.stringify(a)} → ${r[1].error}`); break; }
    // fog: the other player's view never shows hidden owners/troops for far countries
    if (guard % 50 === 0) {
      const other = names[(pid === 1 ? 3 : 1) - 1];
      const ov = (await call(other, 'GET', `/api/games/${g2}/board`))[1];
      if (ov.stage !== 'finished') {
        const hidden = Object.values(ov.countries).filter((c) => c.owner === null && c.troops === null).length;
        const logLeak = ov.log.some((l) => l.type === 'cash' && l.players[0] !== (pid === 1 ? 3 : 1) && l.cards);
        if (logLeak) ok(false, 'fog: opponent cash cards leaked in log');
        // Full fog (§12.1): another player's turns show only the outline; anything about you stays in full.
        const me = pid === 1 ? 3 : 1;
        const outline = new Set(['start', 'round', 'turn', 'won', 'abandoned', 'eliminated', 'resigned', 'banned', 'removed', 'skipped', 'timeout', 'idle', 'cardAwarded', 'cash', 'pick']);
        const detail = ov.log.find((l) => !l.players?.includes(me) && !outline.has(l.type));
        if (detail) ok(false, `full fog: opponent detail in log: ${JSON.stringify(detail)}`);
        if (guard % 200 === 0) fogChecks++;
        if (ov.log.some((l) => l.type === 'attack' && l.players.includes(me))) attacksOnMeSeen++;
        void hidden;
      }
    }
  }
  await settle();
  ok(view && view.stage === 'finished' && view.endReason === 'won', `API game played to a winner in ${guard} requests`);
  const won = sql.prepare('SELECT winner_id, status FROM games WHERE id=?').get(g2);
  ok(won.status === 'finished' && won.winner_id === view.winner, 'D1 has the winner');
  const wst = sql.prepare('SELECT wins FROM players WHERE id=?').get(view.winner);
  ok(wst.wins === 1, 'winner credited a win');
  ok(view.log.some((l) => l.type === 'won'), 'log shows the win');
  ok(fogChecks > 0 && attacksOnMeSeen > 0, `full fog log checked (${fogChecks}), attacks on you still shown in full (${attacksOnMeSeen})`);
  ok(emails.some((e) => /won/.test(e.subject)), 'game-end email says who won');

  // FR-21: everyone who opens the won game is celebrated once (RULES.md §13).
  const seen = async (who) => (await call(who, 'GET', `/api/games/${g2}`))[1].game.you.celebrate;
  const spectator = names.find((n) => !sql.prepare('SELECT 1 FROM game_players gp JOIN players p ON p.id = gp.player_id WHERE gp.game_id = ? AND p.name = ?').get(g2, n));
  const winnerName = sql.prepare('SELECT name FROM players WHERE id=?').get(view.winner).name;
  ok(await seen(winnerName) === true, 'the winner has a celebration due');
  if (spectator) ok(await seen(spectator) === true, 'so does a spectator');
  ok((await call(winnerName, 'POST', `/api/games/${g2}/celebrated`))[0] === 200, 'celebration marked as seen');
  ok((await call(winnerName, 'POST', `/api/games/${g2}/celebrated`))[0] === 200, 'marking it twice is fine');
  ok(await seen(winnerName) === false, 'it does not play on its own again');
  if (spectator) ok(await seen(spectator) === true, 'others still have theirs');
  ok((await call('Kaye', 'POST', `/api/games/${g}/celebrated`))[0] === 409, 'a game with no winner has no celebration');

  // FR-7: the won game is rated: places, rating changes, and the game-end message says so.
  const seats2 = sql.prepare('SELECT gp.player_id, gp.place, p.rating, p.rated_games FROM game_players gp JOIN players p ON p.id = gp.player_id WHERE game_id = ?').all(g2);
  const w2 = seats2.find((x) => x.place === 1);
  ok(w2 && w2.player_id === view.winner && seats2.every((x) => x.rated_games >= 1), 'won game: places saved, players rated');
  ok(w2.rating > 1500 && seats2.find((x) => x.place === 2).rating < 1500, 'winner up, loser down');
  ok(sql.prepare('SELECT COUNT(*) AS n FROM rating_changes WHERE game_id = ?').get(g2).n === 2, 'rating changes saved');
  ok(sql.prepare('SELECT COUNT(*) AS n FROM game_players WHERE game_id = ? AND place IS NOT NULL').get(g).n === 0, 'a game with no winner is not rated');
  const desc = (await call(winnerName, 'GET', `/api/games/${g2}`))[1].game;
  ok(desc.players.every((p) => typeof p.rating === 'number' && p.provisional === true && p.change !== null), 'game shows ratings, provisional, and the change');
  const endMsg = sql.prepare("SELECT body FROM chat_messages WHERE game_id = ? AND body LIKE '%Your rating:%'").all(g2);
  ok(endMsg.length === 2 && /Your rating: 1500 → \d+ \([+−]\d+\)/.test(endMsg[0].body), `game-end message has the change: ${endMsg[0]?.body}`);
  // Recalculating from scratch gives the same ratings.
  const ratingsBefore = sql.prepare("SELECT id, rating FROM players ORDER BY id").all();
  sql.prepare("UPDATE players SET is_admin = 1 WHERE name = 'Kaye'").run();
  sql.prepare('UPDATE game_players SET place = NULL WHERE game_id = ?').run(g2); // as if it predated ratings
  const rc = await call('Kaye', 'POST', '/api/admin/ratings/recalculate', {});
  ok(rc[0] === 200 && rc[1].placesFound === 1 && rc[1].games === 1, `recalculate finds the places from the log: ${JSON.stringify(rc[1])}`);
  const ratingsAfter = sql.prepare("SELECT id, rating FROM players ORDER BY id").all();
  ok(ratingsAfter.every((p, i) => Math.abs(p.rating - ratingsBefore[i].rating) < 1e-9), 'recalculated ratings match');
  const lb = (await call(winnerName, 'GET', '/api/leaderboard'))[1];
  ok(lb.players.length === 0 && lb.you.ratedGames === 1, 'leaderboard: nobody has 5 rated games yet');
  const pl = (await call(winnerName, 'GET', '/api/players'))[1].players;
  ok(pl.some((p) => p.rating > 1500 && p.provisional), 'players page has ratings');
  ok((await call('Kaye', 'GET', `/api/games/${g}`))[1].game.you.celebrate === false, 'nor one due');

  // ---------------------------------------------------------------- non-sequential + draft through the API
  r = await call('Kaye', 'POST', '/api/games', { name: 'Draft night', map: 3, minPlayers: 3, maxPlayers: 3, turnMode: 'nonsequential', turnTimerDays: 0.5, assignment: 'draft' });
  const g3 = r[1].game.id;
  await call('Mark', 'POST', `/api/games/${g3}/join`); await call('Ann', 'POST', `/api/games/${g3}/join`); await settle();
  b = (await call('Kaye', 'GET', `/api/games/${g3}/board`))[1];
  ok(b.stage === 'draft' && b.turn.player !== null, 'draft in progress');
  const [o1, o2, o3] = b.turnOrder;
  ok(JSON.stringify(b.draft.upcoming) === JSON.stringify([o1, o2, o3, o3, o2, o1, o1, o2]), `next picks in snake order: ${b.draft.upcoming}`);
  // let every pick time out (alarm)
  for (let i = 0; i < 60 && b.stage === 'draft'; i++) { await w.fireAlarm(g3); b = (await call('Kaye', 'GET', `/api/games/${g3}/board`))[1]; }
  ok(b.stage === 'playing' && Object.values(b.countries).every((c) => c.owner !== null), 'draft finished by timeouts; round 1 open');
  r = await doAct('Mark', g3, { type: 'start' }); ok(r[0] === 200 && r[1].view.turn.player === 2, 'Mark takes the lock');
  r = await doAct('Ann', g3, { type: 'start' }); ok(r[0] === 400 && /Mark is taking their turn/.test(r[1].error), 'Ann sees who holds the lock');
  await settle();
  // ---------------------------------------------------------------- whose turn in the menu
  let mm = (await call('Mark', 'GET', '/api/games?view=mine'))[1].games.find((x) => x.id === g3);
  let km = (await call('Kaye', 'GET', '/api/games?view=mine'))[1].games.find((x) => x.id === g3);
  ok(mm.you.myTurn === true && mm.turn.label === 'Your turn', 'menu: Mark (holding the lock) sees "Your turn"');
  ok(km.you.myTurn === false && km.turn.label === "Mark's turn", `menu: Kaye sees "${km.turn.label}"`);
  await doAct('Mark', g3, { type: 'endCards' });
  await doAct('Mark', g3, { type: 'place', country: Number(Object.entries(mm && (await call('Mark', 'GET', `/api/games/${g3}/board`))[1].countries).find(([, c]) => c.owner === 2)[0]), count: (await call('Mark', 'GET', `/api/games/${g3}/board`))[1].turn.pool });
  await doAct('Mark', g3, { type: 'endTurn' }); await settle();
  km = (await call('Kaye', 'GET', '/api/games?view=mine'))[1].games.find((x) => x.id === g3);
  const am = (await call('Ann', 'GET', '/api/games?view=mine'))[1].games.find((x) => x.id === g3);
  mm = (await call('Mark', 'GET', '/api/games?view=mine'))[1].games.find((x) => x.id === g3);
  ok(km.you.myTurn && am.you.myTurn && !mm.you.myTurn && mm.turn.label === '2 players to play', `non-sequential: Kaye and Ann can play, Mark sees "${mm.turn.label}"`);
  const fin = (await call('Kaye', 'GET', '/api/games?view=mine'))[1].games.find((x) => x.id === g2);
  ok(fin.turn === null && !fin.you.myTurn, 'finished game: no turn');

  // ---------------------------------------------------------------- dice stats
  let attacks = 0, dice = 0, pendingLeft = 0;
  for (const [, r] of rooms) {
    for (const row of r.ctx.storage.sql.exec("SELECT entry FROM log").toArray()) { const e = JSON.parse(row.entry); if (e.type === 'attack') { attacks++; dice += e.attacker.length + e.defender.length; } }
    try { pendingLeft += r.ctx.storage.sql.exec("SELECT COALESCE(SUM(n),0) AS n FROM dice_pending").toArray()[0].n; } catch {}
  }
  const dbRolls = sql.prepare('SELECT COALESCE(SUM(count),0) AS n FROM dice_rolls').get().n;
  const dbDice = sql.prepare('SELECT COALESCE(SUM(count),0) AS n FROM dice_faces').get().n;
  ok(attacks > 50 && dbRolls === attacks && dbDice === dice && pendingLeft === 0, `every roll recorded once: ${attacks} attacks / ${dbRolls} in D1, ${dice} dice / ${dbDice} in D1, ${pendingLeft} pending`);
  const st = (await call(undefined, 'GET', '/api/stats/dice'))[1];
  const m6 = st.bySides[6].matchups;
  const sumRolls = Object.values(m6).reduce((n, x) => n + x.rolls, 0);
  ok(st.totalRolls === attacks && sumRolls === attacks && st.totalDice === dice, 'stats API totals match (no login needed)');
  ok(Object.values(m6).every((x) => x.rolls === 0 || (x.expected.comparisons === 2 ? x.actual.attackerWinsBoth + x.actual.split + x.actual.defenderWinsBoth : x.actual.attackerWins + x.actual.defenderWins) === x.rolls), 'each matchup\'s outcomes add up to its rolls');
  // Recount patterns and outcomes straight from the logs and compare with the stats API.
  const recount = { a3: 0, a3same: 0, a3two: 0, d2: 0, d2same: 0, out: {} };
  for (const [, r] of rooms) for (const row of r.ctx.storage.sql.exec("SELECT entry FROM log").toArray()) {
    const e = JSON.parse(row.entry); if (e.type !== 'attack') continue;
    if (e.attacker.length === 3) { recount.a3++; const u = new Set(e.attacker).size; if (u === 1) recount.a3same++; if (u < 3) recount.a3two++; }
    if (e.defender.length === 2) { recount.d2++; if (e.defender[0] === e.defender[1]) recount.d2same++; }
    const k = `${e.attacker.length}v${e.defender.length}:${e.attackerLost}/${e.defenderLost}`; recount.out[k] = (recount.out[k] ?? 0) + 1;
  }
  const pa = st.bySides[6].patterns;
  ok(pa.attacker3.rolls === recount.a3 && pa.attacker3.allSame === recount.a3same && pa.attacker3.atLeastTwoSame === recount.a3two && pa.defender2.rolls === recount.d2 && pa.defender2.allSame === recount.d2same,
    `patterns match the logs: 3-dice ${pa.attacker3.atLeastTwoSame}/${pa.attacker3.rolls} vs ${recount.a3two}/${recount.a3}, triples ${pa.attacker3.allSame} vs ${recount.a3same}`);
  ok((m6['3v2'].actual.attackerWinsBoth === (recount.out['3v2:0/2'] ?? 0)) && (m6['3v2'].actual.split === (recount.out['3v2:1/1'] ?? 0)), '3v2 outcomes match the logs');
  ok(Math.abs(m6['3v2'].expected.attackerWinsBoth - 0.371656) < 1e-6 && st.bySides[6].patterns.attacker3.expected.allSame === 1 / 36, 'exact odds included');
  // A game from before dice stats: wipe its counted flag and the totals, then load it once.
  const before = sql.prepare('SELECT COALESCE(SUM(count),0) AS n FROM dice_rolls').get().n;
  const r2 = w.rooms.get(g2); const g2attacks = r2.ctx.storage.sql.exec("SELECT entry FROM log").toArray().filter((x) => JSON.parse(x.entry).type === 'attack').length;
  r2.ctx.storage.sql.exec("DELETE FROM meta WHERE key = 'dice_counted'");
  await call('Kaye', 'GET', `/api/games/${g2}/board`); await settle();
  const after = sql.prepare('SELECT COALESCE(SUM(count),0) AS n FROM dice_rolls').get().n;
  ok(after - before === g2attacks, `older game's past rolls counted once on first load (${after - before}/${g2attacks})`);
  await call('Kaye', 'GET', `/api/games/${g2}/board`); await settle();
  ok(sql.prepare('SELECT COALESCE(SUM(count),0) AS n FROM dice_rolls').get().n === after, '...and not again on the next load');
});
