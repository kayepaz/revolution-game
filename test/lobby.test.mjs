// Game settings (RULES.md §3), game start (§4), what each player sees (§12),
// and the lobby API: create, join, leave, start, cancel, expiry, names.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build, fakeWorld } from "./support/fakes.mjs";

const { createInitialState, snakeOrder } = await build("engine/setup.js");
const { viewFor } = await build("engine/view.js");
const { validateConfig, setValue, defaultConfig } = await build("config.js");
const { MAPS } = await build("maps.js");
const ok = (c, msg) => assert.ok(c, msg);
const throws = (f, re, msg) => { try { f(); assert.fail(msg + " (no error)"); } catch (e) { if (e.code === "ERR_ASSERTION") throw e; ok(re.test(e.message), msg + ": " + e.message); } };

test("settings, game setup on every map, and what each player sees", () => {
  // ---------- config
  ok(defaultConfig(2).armiesPerSet===3 && defaultConfig(4).armiesPerSet===7 && defaultConfig(4).maxCardIncreases===4, 'card defaults follow the map (Henon 3, USA 7, cap 4)');
  const c0=validateConfig({}); ok(c0.map==='random' && c0.armiesPerSet===5 && c0.cardIncrement===2 && c0.maxCardIncreases===5,'empty request = random-map defaults');
  ok(validateConfig({map:4}).armiesPerSet===7,'map 4 default set value 7');
  ok(validateConfig({map:4, armiesPerSet:10}).armiesPerSet===10,'creator can override');
  throws(()=>validateConfig({minPlayers:5,maxPlayers:4}),/less than min/,'max<min rejected');
  throws(()=>validateConfig({maxPlayers:11}),/2 to 10/,'11 players rejected');
  throws(()=>validateConfig({skipTimerDays:0.01}),/1 hour/,'timer under 1 hour rejected');
  throws(()=>validateConfig({turnMode:'nonsequential',turnTimerDays:15}),/14 days/,'non-seq timer max 14');
  ok(validateConfig({turnMode:'nonsequential',turnTimerDays:0.5,skipTimerDays:999}).turnTimerDays===0.5,'other mode timer ignored');
  throws(()=>validateConfig({style:'team'}),/Team/,'team rejected');
  throws(()=>validateConfig({map:9}),/Pick a map/,'bad map rejected');
  throws(()=>validateConfig({dice:'d20'}),/Dice/,'bad dice rejected');
  ok([0,1,2,3,4,5,6,7].map(n=>setValue({armiesPerSet:5,cardIncrement:2,maxCardIncreases:5},n)).join()==='5,7,9,11,13,15,15,15','set values cap after 5 increases');
  ok(setValue({armiesPerSet:5,cardIncrement:3,maxCardIncreases:0},10)===35,'0 = no cap');
  ok(snakeOrder([1,2,3],8).join()==='1,2,3,3,2,1,1,2','snake draft order');

  // ---------- setup
  const lobby=[{id:11,slot:1,name:'A'},{id:12,slot:2,name:'B'},{id:13,slot:3,name:'C'}];
  for (const m of MAPS) {
    const st=createInitialState('g1',validateConfig({map:m.id,minPlayers:3,maxPlayers:3,startingCards:2,startingTroops:4}),lobby);
    const owners=Object.values(st.countries).map(c=>c.owner), counts=[11,12,13].map(p=>owners.filter(o=>o===p).length);
    const types=[0,1,2].map(t=>st.deck.filter(c=>c.type===t).length);
    const allCards=[...st.drawPile,...st.players.flatMap(p=>p.hand)].sort((a,b)=>a-b);
    ok(owners.every(o=>o!==null) && Math.max(...counts)-Math.min(...counts)<=1 && Object.values(st.countries).every(c=>c.troops===4)
       && st.deck.length===m.countryIds.length && Math.max(...types)-Math.min(...types)<=1
       && st.players.every(p=>p.hand.length===2) && allCards.join()===st.deck.map((_,i)=>i).join()
       && st.cardTypes[0].name===m.cardTypes[0].name,
       `${m.name}: dealt ${counts.join('/')} countries, card types ${types.join('/')}, 2 cards each, deck intact`);
  }
  const big=createInitialState('g2',validateConfig({map:1,maxPlayers:10,minPlayers:10,startingCards:5}),Array.from({length:10},(_,i)=>({id:i+1,slot:i+1,name:'P'+i})));
  ok(big.drawPile.length===0 && big.players.reduce((n,p)=>n+p.hand.length,0)===32,'starting cards stop when the 32-card deck runs out');
  const dr=createInitialState('g3',validateConfig({map:3,assignment:'draft',minPlayers:3,maxPlayers:3}),lobby);
  ok(dr.stage==='draft' && Object.values(dr.countries).every(c=>c.owner===null) && dr.draft.order.length===42,'draft: nothing assigned, 42 picks queued');
  // random map & dice resolve; turn order varies
  const seen=new Set(), dice=new Set(), firsts=new Set();
  for(let i=0;i<60;i++){ const s=createInitialState('r',validateConfig({dice:'random',minPlayers:3,maxPlayers:3}),lobby); seen.add(s.mapId); dice.add(s.diceSides); firsts.add(s.turnOrder[0]); }
  ok(seen.size===5 && dice.size===3 && firsts.size===3,'random map, random dice and turn order all vary');
  // view: fog + anonymity + hands
  const fs1=createInitialState('f',validateConfig({map:3,fog:'full',anonymous:true,startingCards:1,minPlayers:3,maxPlayers:3}),lobby);
  const v=viewFor(fs1,{playerId:11});
  const mine=Object.entries(fs1.countries).filter(([,c])=>c.owner===11).map(([k])=>+k);
  const hidden=Object.entries(v.countries).filter(([,c])=>c.troops===null);
  ok(mine.every(id=>v.countries[id].troops===4||v.countries[id].troops===3) && hidden.length>0 && hidden.every(([,c])=>c.owner===null),'full fog hides far countries (owner and troops)');
  ok(v.players.every(p=>/^Player \d$/.test(p.name)) && v.myHand.length===1 && !('hand' in v.players[0]) && v.players.every(p=>p.cardCount===(p.isMe?1:null)),'anonymous names, own hand only, no counts for others in full fog');
  const spec=viewFor(fs1,{playerId:null}); ok(Object.values(spec.countries).every(c=>c.troops===null) && spec.myHand===null,'spectator in fog sees nothing');
  const th=viewFor(createInitialState('t',validateConfig({map:3,fog:'troops',minPlayers:3,maxPlayers:3}),lobby),{playerId:12});
  ok(Object.values(th.countries).every(c=>c.owner!==null) && Object.values(th.countries).some(c=>c.troops===null),'troops-hidden: owners shown, far troops hidden');
  ok(!JSON.stringify(v).includes('"deck"') && !JSON.stringify(v).includes('drawPile"'),'deck order never sent');
});

test("lobbies through the API", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  for (const n of ["Kaye", "Mark", "Ann", "Bob", "Cat"]) await w.player(n);
  const { sql, call } = w;
  let initCalls = 0;
  const get = w.env.GAME.get;
  w.env.GAME.get = (n) => { const s = get(n); return { fetch: (u, i) => { if (String(u).includes("/init")) initCalls++; return s.fetch(u, i); } }; };
  let r;
  r=await call('Kaye','GET','/api/maps'); ok(r[0]===200 && r[1].maps.length===5 && r[1].maps[4].cardTypes[2].name==='Prison' && r[1].defaults.map==='random','GET /api/maps');
  r=await call('Kaye','GET','/api/maps/shapes'); ok(r[0]===200 && r[1].countries[0].path.startsWith('M'),'map JSON served for drawing');
  r=await call(undefined,'GET','/api/games'); ok(r[0]===401,'games need login');
  r=await call('Kaye','POST','/api/games',{name:'  Friday   night  ',map:4,minPlayers:2,maxPlayers:3}); ok(r[0]===201 && r[1].game.players.length===1 && r[1].game.players[0].isCreator && r[1].game.config.armiesPerSet===7 && r[1].game.you.canCancel && !r[1].game.you.canStart,'create: creator auto-joins slot 1, map defaults applied');
  const g1=r[1].game.id;
  r=await call('Kaye','POST','/api/games',{name:'Bad',maxPlayers:1}); ok(r[0]===400,'bad config rejected: '+r[1].error);
  r=await call('Kaye','POST',`/api/games/${g1}/leave`); ok(r[0]===400 && /cancel/.test(r[1].error),'creator cannot leave');
  r=await call('Mark','GET','/api/games?view=open'); ok(r[1].games.some(g=>g.id===g1 && g.you.canJoin),'listed as open for others');
  r=await call('Kaye','GET','/api/games?view=open'); ok(!r[1].games.some(g=>g.id===g1),'own lobby not in open list');
  r=await call('Mark','POST',`/api/games/${g1}/join`); ok(r[0]===200 && r[1].game.playerCount===2 && r[1].game.status==='lobby','join');
  r=await call('Mark','POST',`/api/games/${g1}/join`); ok(r[0]===409,'cannot join twice');
  r=await call('Mark','POST',`/api/games/${g1}/start`); ok(r[0]===403,'only creator can start');
  r=await call('Mark','POST',`/api/games/${g1}/leave`); ok(r[0]===200 && r[1].game.playerCount===1,'non-creator leaves');
  r=await call('Ann','POST',`/api/games/${g1}/join`); r=await call('Mark','POST',`/api/games/${g1}/join`);
  ok(r[1].game.players.map(p=>p.name+p.slot).join()==='Kaye1,Ann2,Mark3' && r[1].game.status==='active','freed slot reused; full lobby auto-starts');
  ok(initCalls===1,'GameRoom initialised once');
  r=await call('Bob','POST',`/api/games/${g1}/join`); ok(r[0]===409,'cannot join a started game');
  r=await call('Ann','GET',`/api/games/${g1}/board`); const b=r[1];
  ok(r[0]===200 && b.mapSlug==='united-states-of-advertising' && b.players.length===3 && b.myHand.length===0 && Object.keys(b.countries).length===48 && b.cardTypes[0].name==='Fast Food','board for a player');
  r=await call('Bob','GET',`/api/games/${g1}/board`); ok(r[0]===200 && r[1].myHand===null,'spectator can view (allowed)');
  r=await call('Kaye','GET','/api/games?view=mine'); ok(r[1].games[0].id===g1 && r[1].games[0].status==='active' && r[1].games[0].map.name==='United States of Advertising','my games lists active game with its map');
  // early start + no spectators + anonymous + random map
  r=await call('Kaye','POST','/api/games',{name:'Secret war',minPlayers:2,maxPlayers:5,anonymous:true,noSpectatorsUntilFinished:true}); const g2=r[1].game.id;
  r=await call('Kaye','POST',`/api/games/${g2}/start`); ok(r[0]===409 && /at least 2/.test(r[1].error),'cannot start below min');
  await call('Bob','POST',`/api/games/${g2}/join`);
  r=await call('Cat','GET',`/api/games/${g2}`); ok(r[1].game.players.every(p=>/^Player \d$/.test(p.name)),'anonymous lobby hides names');
  r=await call('Kaye','POST',`/api/games/${g2}/start`); ok(r[0]===200 && r[1].game.status==='active' && r[1].game.map.name!=='Random','creator starts early; random map resolved');
  r=await call('Cat','GET',`/api/games/${g2}/board`); ok(r[0]===403,'no spectators until finished');
  r=await call('Kaye','POST',`/api/games/${g2}/start`); ok(r[0]===409,'cannot start twice'); ok(initCalls===2,'still one init per game');
  // cancel + cap + expiry
  r=await call('Cat','POST','/api/games',{name:'Quick game'}); const g3=r[1].game.id; await call('Bob','POST',`/api/games/${g3}/join`);
  r=await call('Bob','POST',`/api/games/${g3}/cancel`); ok(r[0]===403,'only creator cancels');
  r=await call('Cat','POST',`/api/games/${g3}/cancel`); ok(r[0]===200 && sql.prepare('SELECT COUNT(*) n FROM game_players WHERE game_id=?').get(g3).n===0,'cancel deletes lobby and seats');
  r=await call('Cat','GET',`/api/games/${g3}`); ok(r[0]===404,'cancelled game gone');
  for(let i=0;i<10;i++) await call('Cat','POST','/api/games',{name:'Quick game'});
  r=await call('Cat','POST','/api/games',{name:'Quick game'}); ok(r[0]===429,'10 open lobbies cap');
  sql.prepare("UPDATE games SET created_at='2020-01-01T00:00:00.000Z' WHERE creator_id=5").run();
  r=await call('Bob','GET','/api/games?view=open'); ok(!r[1].games.some(g=>g.players[0]?.name==='Cat'),'expired lobbies hidden');
  { const jobs=[]; await w.worker.scheduled({}, w.env, {waitUntil:p=>jobs.push(p)}); await Promise.all(jobs); }
  ok(sql.prepare('SELECT COUNT(*) n FROM games WHERE creator_id=5').get().n===0 && sql.prepare('SELECT COUNT(*) n FROM games').get().n===2,'daily clean-up deletes only expired lobbies');
  r=await call('Kaye','POST',`/api/games/${g1}/join`,{} ); ok(r[0]===409,'started game join blocked');
  r=await call('Kaye','POST',`/api/games/${g1}/start`,undefined,{origin:'https://evil.com'}); ok(r[0]===403,'cross-site POST blocked');
  r=await call('Kaye','GET','/api/health'); ok(r[0]===200,'health still ok');

  // ---- game names
  r=await call('Ann','POST','/api/games',{}); ok(r[0]===400 && /name/.test(r[1].error),'name required: '+r[1].error);
  r=await call('Ann','POST','/api/games',{name:'ab'}); ok(r[0]===400,'2-char name rejected');
  r=await call('Ann','POST','/api/games',{name:'x'.repeat(41)}); ok(r[0]===400,'41-char name rejected');
  r=await call('Ann','POST','/api/games',{name:'bad\u0007name'}); ok(r[0]===400,'control characters rejected');
  r=await call('Ann','POST','/api/games',{name:'Friday night'}); ok(r[0]===201 && r[1].game.name==='Friday night','duplicate names allowed');
  r=await call('Kaye','GET',`/api/games/${g1}`); ok(r[1].game.name==='Friday night','spaces tidied: "'+r[1].game.name+'"');
  r=await call('Bob','GET','/api/games?view=open'); ok(r[1].games.every(g=>typeof g.name==='string' && g.name.length>=3),'names in open list');

});
