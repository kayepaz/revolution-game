// Playing a started game: board clicks, phase controls, cards, log, polling.
// The server enforces every rule; this only offers what's allowed and sends intents.

import { $, api, esc, ratingHtml, say, setValues } from "/js/common.js";
import { ask } from "/js/dialog.js";
import { boardSvg, colourFor, loadMap, setLook, slotFor, swatchSvg } from "/js/board.js";
import { attachZoom } from "/js/zoom.js";
import { notify } from "/js/notify.js";
import { play, preload, rollSound } from "/js/sound.js";
import { celebrate, celebrationEl } from "/js/celebrate.js";

let gameId, game, map, board;
let names = {}, neighbours = {}, byId = new Map(), colour = () => "#888", slot = () => 0;
let sel = { src: null, dst: null };
let amount = 1, picked = new Set(), busy = false, phaseKey = "", zoom = null;
let wasWaiting = null, handSize = null; // for the turn and card sounds
// FR-1: countries highlighted from the game log (pointing at a line, or tapping it).
let logHover = [], logPinned = [], logKey = "", logOpen = new Map();
// FR-2: the "replay since my last turn" animation, when it's running.
let replay = null;
// FR-21: celebrate a win once (the server remembers who has seen it), or when the game ends while watching.
let celebrateDue = false, wasFinished = null;

/** The logged-in player (alert settings, map colours); fetched once. */
const mePromise = api("/api/me");
mePromise.catch(() => {});

const POLL_MS = 4000;
// While the game page socket is open, board changes arrive instantly (chat.js), and
// polling only runs now and then as a safety net.
const LIVE_POLL_MS = 60000;
let live = false, lastPoll = 0;

/** The game page socket is open (or closed again). */
export function setLive(on) { live = on; }

/** The server says the board changed. */
export function boardChanged(seq) { if (board && seq !== board.seq) poll(true); }

export async function startPlay(id, g) {
  gameId = id; game = g;
  board = await api(`/api/games/${id}/board`);
  map = await loadMap(board.mapSlug);
  // FR-24: this player's map colours (palette, patterns and shapes), before the first draw.
  try { const { player } = await mePromise; setLook(player.palette, player.patterns); } catch { /* logged out: default colours */ }
  names = Object.fromEntries(map.countries.map((c) => [c.id, c.name]));
  for (const c of map.countries) neighbours[c.id] = [];
  for (const [a, b] of map.adjacency) { neighbours[a].push(b); neighbours[b].push(a); }

  celebrateDue = !!g.you?.celebrate;
  wasFinished = board.stage === "finished";
  zoom = attachZoom($("board"));
  $("board").addEventListener("click", onBoardClick);
  preload("click");
  $("board").addEventListener("mousemove", onHover);
  $("board").addEventListener("mouseleave", () => ($("tip").hidden = true));
  $("controls").addEventListener("click", onControl);
  $("controls").addEventListener("input", onControlInput);
  $("hand").addEventListener("click", onHandClick);
  // FR-1: point at (or tap) a log line to see its countries on the map; remember which turns are open.
  $("log").addEventListener("mouseover", (e) => setLogHover(e.target.closest("[data-c]")));
  $("log").addEventListener("mouseleave", () => setLogHover(null));
  $("log").addEventListener("focusin", (e) => setLogHover(e.target.closest("[data-c]")));
  $("log-panel").addEventListener("click", (e) => {
    const r = e.target.closest("[data-replay-turn]");
    if (r) return r.dataset.replayTurn === "since" ? startReplay() : replayTurn(r.dataset.replayTurn);
  });
  $("log").addEventListener("click", (e) => {
    const el = e.target.closest("li[data-c]");
    if (!el) return;
    const cs = countriesOf(el);
    logPinned = logPinned.join() === cs.join() ? [] : cs;
    syncLegendPins(); renderBoard();
  });
  // FR-22: point at (or tap) a continent in the legend to see it on the map.
  $("legend").addEventListener("mouseover", (e) => setLogHover(e.target.closest("[data-c]")));
  $("legend").addEventListener("mouseleave", () => setLogHover(null));
  $("legend").addEventListener("focusin", (e) => setLogHover(e.target.closest("[data-c]")));
  $("legend").addEventListener("focusout", () => setLogHover(null));
  const pinLegend = (el) => {
    const cs = countriesOf(el);
    logPinned = logPinned.join() === cs.join() ? [] : cs;
    syncLegendPins(); renderBoard();
  };
  $("legend").addEventListener("click", (e) => { const el = e.target.closest("li[data-c]"); if (el) pinLegend(el); });
  $("legend").addEventListener("keydown", (e) => {
    const el = e.target.closest("li[data-c]");
    if (el && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); pinLegend(el); }
  });
  $("log").addEventListener("toggle", (e) => { if (e.target.dataset.key) logOpen.set(e.target.dataset.key, e.target.open); }, true);
  $("resign").addEventListener("click", async () => {
    if (!(await ask("Resign from this game?", "Your countries stay on the board and get troops automatically each turn, but you can't play again in this game, and it counts as a loss.", { ok: "Resign", cancel: "Keep playing", danger: true }))) return;
    await act({ type: "resign" });
  });
  render();
  setInterval(poll, POLL_MS);
  setInterval(tick, 1000);
}

// ---------------------------------------------------------------- server

async function poll(now = false) {
  if (busy || (!now && (document.hidden || (live && Date.now() - lastPoll < LIVE_POLL_MS)))) return;
  lastPoll = Date.now();
  try {
    const r = await api(`/api/games/${gameId}/board?since=${board.seq}`);
    if (r.unchanged) return;
    board = r;
    render();
  } catch { /* try again next time */ }
}

async function act(action) {
  if (busy) return;
  busy = true; say("act-msg", "");
  try {
    const r = await api(`/api/games/${gameId}/action`, action);
    board = r.view;
    if (action.type === "attack" && board.turn.lastRoll) play(rollSound(board.turn.lastRoll));
  } catch (err) {
    say("act-msg", err.message, "error");
  }
  busy = false;
  render();
}

// ---------------------------------------------------------------- derived state

const me = () => board.players.find((p) => p.isMe) ?? null;
const t = () => board.turn;
const mine = (cid) => { const m = me(); return m && board.countries[cid]?.owner === m.id; };
const troopsOf = (cid) => board.countries[cid]?.troops ?? 0;
const nameOf = (pid) => (pid == null ? "Someone" : byId.get(pid)?.name ?? "Someone");
const myTurn = () => { const m = me(); return !!m && board.stage !== "finished" && t().player === m.id; };
const handFull = () => (board.myHand?.length ?? 0) >= 10;
const placing = () => myTurn() && ((t().phase === "reinforce" && t().pool > 0) || (t().phase === "attack" && t().placePool > 0 && !handFull()));
// FR-19: right after a knockout (in games with that option), any set can be cashed until the next attack.
const knockoutCash = () => myTurn() && t().phase === "attack" && !!t().knockoutCash && !t().pendingMove && hasSet(board.myHand ?? []);
const cashing = () => myTurn() && (t().phase === "cards" || (t().phase === "attack" && handFull()) || knockoutCash());
const attacking = () => myTurn() && t().phase === "attack" && !t().pendingMove && !handFull() && t().placePool === 0;
const fortifying = () => myTurn() && t().phase === "fortify";
/** FR-13: the button that moves on to the next phase, always in the bottom right of the turn box. */
const nextPhase = (action, label, { primary = true, disabled = false } = {}) =>
  `<div class="row next-phase"><button class="btn${primary ? " primary" : ""}" data-do="${action}"${disabled ? " disabled" : ""}>${label}</button></div>`;

/** A set is 3 of a kind or one of each type (RULES.md §8.2); with 3 types, any 3 cards except "2 + 1" are a set. */
function hasSet(hand) {
  const n = [0, 0, 0];
  for (const c of hand) n[c.type]++;
  return n.some((x) => x >= 3) || n.every((x) => x >= 1);
}

const nextSetValue = () => {
  const c = game.config, steps = c.maxCardIncreases > 0 ? Math.min(board.setsCashed, c.maxCardIncreases) : board.setsCashed;
  return c.armiesPerSet + c.cardIncrement * steps;
};

function reachable(from) {
  const m = me(); if (!m) return new Set();
  if (board.limits.adjacentOnly) return new Set(neighbours[from].filter((n) => mine(n)));
  const seen = new Set([from]), q = [from];
  while (q.length) for (const n of neighbours[q.shift()]) if (!seen.has(n) && mine(n)) { seen.add(n); q.push(n); }
  seen.delete(from);
  return seen;
}

/** Countries that are worth clicking right now. */
function clickable() {
  const out = new Set();
  const all = Object.keys(board.countries).map(Number);
  if (board.stage === "draft") { if (myTurn()) all.filter((c) => board.countries[c].owner === null).forEach((c) => out.add(c)); return out; }
  if (placing()) all.filter(mine).forEach((c) => out.add(c));
  else if (attacking()) {
    all.filter((c) => mine(c) && troopsOf(c) >= 2 && neighbours[c].some((n) => !mine(n))).forEach((c) => out.add(c));
    if (sel.src !== null) neighbours[sel.src].filter((n) => !mine(n) && board.countries[n].owner !== null).forEach((c) => out.add(c));
  } else if (fortifying() && t().fortificationsUsed < board.limits.fortifications) {
    all.filter((c) => mine(c) && troopsOf(c) >= 2 && reachable(c).size).forEach((c) => out.add(c));
    if (sel.src !== null) reachable(sel.src).forEach((c) => out.add(c));
  }
  return out;
}

// ---------------------------------------------------------------- input

function onBoardClick(e) {
  const path = e.target.closest("path.c");
  if (!path || busy || zoom.justDragged()) return; // a drag or pinch isn't a tap
  const cid = Number(path.dataset.id);
  if (!clickable().has(cid)) return;
  say("act-msg", "");
  if (board.stage === "draft") return act({ type: "pick", country: cid });
  // From here on the country is a valid source or destination for this phase (§13.2).
  if (placing()) {
    play("click");
    const left = t().phase === "reinforce" ? t().pool : t().placePool;
    return act({ type: "place", country: cid, count: amount === "all" ? left : Math.min(amount, left) });
  }
  if (attacking()) {
    // FR-17: clicking the selected attacking country again lets go of it, as in fortify.
    if (mine(cid)) sel = cid === sel.src ? { src: null, dst: null } : { src: cid, dst: null };
    else if (sel.src !== null) sel.dst = cid;
    if (sel.src !== null) play("click"); // not when the click just let go of the source
    return render();
  }
  if (fortifying()) {
    if (sel.src !== null && cid !== sel.src && reachable(sel.src).has(cid)) sel.dst = cid;
    else sel = cid === sel.src ? { src: null, dst: null } : { src: cid, dst: null };
    if (sel.src !== null) play("click"); // not when the click just let go of the source
    return render();
  }
}

function onControl(e) {
  const b = e.target.closest("[data-do]");
  if (!b || b.disabled) return;
  const d = b.dataset.do;
  if (d === "amount") { amount = b.dataset.n === "all" ? "all" : Number(b.dataset.n); return render(); }
  if (d === "start") return act({ type: "start" });
  if (d === "endCards") return act({ type: "endCards" });
  if (d === "cash") { const cards = [...picked]; picked = new Set(); return act({ type: "cash", cards }); }
  if (d === "roll") return act({ type: "attack", from: sel.src, to: sel.dst, dice: Number(b.dataset.n) });
  if (d === "move") return act({ type: "move", count: Number($("move-n").value) });
  if (d === "endReinforce") return act({ type: "endReinforce" });
  if (d === "endAttack") { sel = { src: null, dst: null }; return act({ type: "endAttack" }); }
  if (d === "fortify") { const n = Number($("fort-n").value); const a = { type: "fortify", from: sel.src, to: sel.dst, count: n }; sel = { src: null, dst: null }; return act(a); }
  if (d === "endTurn") { sel = { src: null, dst: null }; return act({ type: "endTurn" }); }
  if (d === "clear") { sel = { src: null, dst: null }; return render(); }
  if (d === "celebrate") return celebrateWin(true);
}

function onControlInput(e) {
  if (e.target.id === "move-n") $("move-label").textContent = e.target.value;
  if (e.target.id === "fort-n") $("fort-label").textContent = e.target.value;
}

function onHandClick(e) {
  const card = e.target.closest("[data-card]");
  if (!card || !cashing()) return;
  const idx = Number(card.dataset.card);
  if (picked.has(idx)) picked.delete(idx); else if (picked.size < 3) picked.add(idx);
  render();
}

function onHover(e) {
  const path = e.target.closest("path.c"), tip = $("tip");
  if (!path) { tip.hidden = true; return; }
  const cid = Number(path.dataset.id), st = board.countries[cid];
  const owner = st.owner === null ? (board.stage === "draft" ? "Unclaimed" : "Hidden") : nameOf(st.owner);
  tip.textContent = `${names[cid]} · ${owner}${st.troops !== null && st.owner !== null ? ` · ${st.troops} troops` : ""}`;
  // Keep the tip inside the map: centred above the pointer, but pushed in from the edges, and below the
  // pointer when there's no room above.
  const r = $("board").getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  tip.hidden = false;
  const w = tip.offsetWidth, h = tip.offsetHeight, gap = 12, pad = 4;
  const left = Math.max(pad, Math.min(x - w / 2, r.width - w - pad));
  const top = y - h - gap >= pad ? y - h - gap : Math.min(y + gap + 8, r.height - h - pad);
  tip.style.left = `${left}px`; tip.style.top = `${top}px`;
}

// ---------------------------------------------------------------- render

function render() {
  byId = new Map(board.players.map((p) => [p.id, p]));
  colour = colourFor(board); slot = slotFor(board);
  const key = `${board.stage}:${t().player}:${t().phase}:${t().round}:${t().pendingMove ? 1 : 0}`;
  if (key !== phaseKey) { phaseKey = key; sel = { src: null, dst: null }; picked = new Set(); }
  // Drop a selection that no longer makes sense (e.g. source too weak after a roll).
  if (sel.src !== null && (!mine(sel.src) || troopsOf(sel.src) < 2)) sel = { src: null, dst: null };
  if (sel.dst !== null && attacking() && mine(sel.dst)) sel.dst = null;

  sounds();
  renderBoard();
  celebrateWin();
  renderTurnPanel();
  renderHand();
  renderPlayers();
  renderLog();
  renderLegend();
  tick();

  const finished = board.stage === "finished";
  $("status").innerHTML = statusBadge();
  const n = $("notice");
  if (finished) {
    n.hidden = false; n.className = "notice win";
    n.textContent = board.winner !== null ? `${nameOf(board.winner)} won the game!` : "The game ended with no winner: nobody active was left.";
  } else n.hidden = true;
  const m = me();
  $("resign-row").hidden = !m || m.status !== "active" || finished;
}

/** Is the game waiting for me: my turn or pick, or (non-sequential) a round I haven't played yet? */
function waitingOnMe() {
  const m = me();
  if (!m || m.status !== "active" || board.stage === "finished") return false;
  if (board.stage === "playing" && game.config.turnMode === "nonsequential") return !t().played.includes(m.id);
  return t().player === m.id;
}

/** Turn and card sounds, when the board changes under us (not on the first load). */
function sounds() {
  const waiting = waitingOnMe(), cards = board.myHand?.length ?? null;
  // The same turn also arrives as a system message (chat.js); `once` plays it only once.
  if (wasWaiting === false && waiting) play("turn", { once: `turn:${gameId}`, within: 10000 });
  // A little later, so it doesn't land on top of the roll that knocked someone out.
  if (handSize !== null && cards !== null && cards > handSize) setTimeout(() => play("card"), 400);
  wasWaiting = waiting; handSize = cards;
}

/** FR-21: the celebration, when the game was won since this page opened, or this player hasn't seen it. */
function celebrateWin(again = false) {
  const finished = board.stage === "finished";
  const justWon = finished && wasFinished === false;
  wasFinished = finished;
  if (!finished || board.winner === null || !(again || celebrateDue || justWon)) return;
  celebrateDue = false;
  const winner = byId.get(board.winner);
  celebrate($("board"), winner?.isMe ? "You win!" : `${nameOf(board.winner)} wins!`);
  if (!again) api(`/api/games/${gameId}/celebrated`, {}).catch(() => {}); // seen: not on its own again
}

/** The badge at the top: whose turn it is. */
const DOING = { cards: "cashing cards", reinforce: "placing troops", attack: "attacking", fortify: "fortifying" };
const listNames = (ps) => ps.length <= 1 ? (ps[0] ?? "") : `${ps.slice(0, -1).join(", ")} and ${ps.at(-1)}`;

/**
 * FR-4: who the game is waiting for, and whether they've started. Sequential: started once they've
 * done anything this turn. Non-sequential: started while they hold the board.
 */
function whoseTurnText() {
  const tt = t(), m = me();
  if (game.config.turnMode === "sequential") {
    return tt.acted
      ? `${esc(nameOf(tt.player))} is playing their turn (${DOING[tt.phase] ?? "playing"}).`
      : `Waiting for ${esc(nameOf(tt.player))} to start their turn.`;
  }
  const left = board.players.filter((p) => p.status === "active" && !tt.played.includes(p.id) && p.id !== tt.player && p.id !== m?.id);
  const still = left.length ? ` Still to play round ${tt.round}: ${esc(listNames(left.map((p) => p.name)))}.` : "";
  if (tt.player !== null) return `${esc(nameOf(tt.player))} is playing their turn (${DOING[tt.phase] ?? "playing"}); the board is locked until they finish.${still}`;
  return left.length ? `Waiting for ${esc(listNames(left.map((p) => p.name)))} to start ${left.length === 1 ? "their turn" : "their turns, in any order"}.` : "";
}

function statusBadge() {
  if (board.stage === "finished") return `<span class="badge">Finished</span>`;
  const tt = t(), m = me();
  const yours = (text) => `<span class="badge yours">${esc(text)}</span>`, theirs = (text) => `<span class="badge active">${esc(text)}</span>`;
  if (board.stage === "draft") return myTurn() ? yours("Your pick") : theirs(`${nameOf(tt.player)} is picking`);
  if (game.config.turnMode === "sequential") return myTurn() ? yours("Your turn") : theirs(tt.acted ? `${nameOf(tt.player)} is playing` : `Waiting for ${nameOf(tt.player)} to start`);
  if (tt.player !== null) return myTurn() ? yours("Your turn") : theirs(`${nameOf(tt.player)} is playing`);
  const left = board.players.filter((p) => p.status === "active" && !tt.played.includes(p.id));
  if (m && left.some((p) => p.id === m.id)) return yours("Your turn");
  return theirs(left.length === 1 ? `Waiting for ${left[0].name} to start` : `Round ${tt.round}: ${left.length} to play`);
}

function renderBoard() {
  const tip = $("tip");
  $("board").innerHTML = boardSvg(map, board);
  $("board").append(tip);
  const fx = celebrationEl(); if (fx) $("board").append(fx); // FR-21: keep the celebration over the new map
  zoom.apply(); // keep the player's zoom across redraws
  const can = replay ? new Set() : clickable(); // no clicks while the replay plays
  const highlighted = highlightedCountries();
  $("board").classList.toggle("clickable", can.size > 0);
  for (const p of $("board").querySelectorAll("path.c")) {
    const cid = Number(p.dataset.id);
    if (can.has(cid)) p.classList.add("can");
    if (cid === sel.src) p.classList.add("src");
    if (cid === sel.dst) p.classList.add("target");
    const last = t().lastRoll;
    if (sel.src === null && last && myTurn() && t().phase === "attack" && (cid === last.from || cid === last.to)) p.classList.add(cid === last.from ? "src" : "target");
    if (highlighted.has(cid)) p.classList.add("hl");
  }
  if (replay?.step?.from != null && replay.step.to != null) drawArrow(replay.step.from, replay.step.to);
}

/**
 * Countries to highlight in yellow: the replay's current step, else the log line pointed at or tapped,
 * plus the countries on the cards picked for cashing (so you can see which ones give the country bonus).
 */
function highlightedCountries() {
  if (replay?.step) return new Set(replay.step.countries);
  const set = new Set(logHover.length ? logHover : logPinned);
  for (const c of board.myHand ?? []) if (picked.has(c.id)) set.add(c.country);
  return set;
}

/** An arrow on the map from one country to another (FR-2), from label to label. */
function drawArrow(from, to) {
  const a = map.countries.find((c) => c.id === from)?.label, b = map.countries.find((c) => c.id === to)?.label;
  const svg = $("board").querySelector("svg");
  if (!a || !b || !svg) return;
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]], len = Math.hypot(dx, dy) || 1, cut = Math.min(18, len / 3);
  svg.insertAdjacentHTML("beforeend", `<g class="replay-arrow" pointer-events="none">
    <defs><marker id="rg-arrow" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0 0 10 5 0 10z" fill="#ffd84d"/></marker></defs>
    <line x1="${a[0] + (dx / len) * cut}" y1="${a[1] + (dy / len) * cut}" x2="${b[0] - (dx / len) * cut}" y2="${b[1] - (dy / len) * cut}" marker-end="url(#rg-arrow)"/></g>`);
}

function phases(active) {
  const order = ["cards", "reinforce", "attack", "fortify"], i = order.indexOf(active);
  $("phases").hidden = i < 0;
  [...$("phases").children].forEach((s, j) => { s.className = j === i ? "on" : j < i ? "done" : ""; });
}

function diceHtml(r, small = false) {
  const n = Math.min(r.attacker.length, r.defender.length);
  const a = r.attacker.map((v, i) => `<span class="die a${i < n && v <= r.defender[i] ? " lost" : ""}">${v}</span>`).join("");
  const d = r.defender.map((v, i) => `<span class="die d${i < n && r.attacker[i] > v ? " lost" : ""}">${v}</span>`).join("");
  return `<span class="dice">${a}<span class="vs">vs</span>${d}</span>`;
}

function amountPicker(left) {
  const opts = [1, 3, 5, "all"].filter((n) => n === "all" || n < left);
  if (amount !== "all" && amount >= left) amount = "all";
  return `<div class="row amounts">${opts.map((n) => `<button class="btn${amount === n ? " on" : ""}" data-do="amount" data-n="${n}">${n === "all" ? `All ${left}` : n}</button>`).join("")}</div>`;
}

function renderTurnPanel() {
  const m = me(), tt = t(), c = $("controls");
  const panel = $("turn-panel");
  panel.classList.toggle("mine", myTurn());
  let title = "", html = "";
  phases(myTurn() && board.stage === "playing" ? tt.phase : null);

  if (board.stage === "finished") {
    title = "Game over";
    const mine = game.players.find((x) => x.isMe);
    const myChange = mine?.change != null ? `<p class="small">Your rating: ${ratingHtml(mine.rating, mine.provisional, mine.change)}</p>` : "";
    html = `<p>${board.winner !== null ? `${esc(nameOf(board.winner))} won.` : "Nobody won."} Every country is now visible.</p>${myChange}<div class="row"><a class="btn" href="/menu.html">Back to games</a>${board.winner !== null ? `<button class="btn" data-do="celebrate">Celebrate again</button>` : ""}</div>`;
  } else if (!m) {
    title = "Watching";
    html = `<p class="muted">${board.stage === "draft" ? `${esc(nameOf(tt.player))} is picking a country.` : whoseTurnText() || "Players are taking their turns."}</p>`;
  } else if (m.status === "eliminated") {
    title = "You're out";
    html = `<p class="muted">You've lost all your countries. You can keep watching until the end.</p>`;
  } else if (m.status === "passive") {
    title = m.passiveReason === "resigned" ? "You resigned" : m.passiveReason === "banned" ? "You were banned" : "You were removed";
    html = `<p class="muted">Your countries get troops automatically each turn, but you don't attack or fortify. Other players still have to conquer them.</p>`;
  } else if (board.stage === "draft") {
    title = myTurn() ? "Your pick" : "Draft";
    html = myTurn()
      ? `<p>Click any unclaimed (grey) country to claim it. It starts with ${game.config.startingTroops} troops.</p><p class="muted small">${board.draft.picksLeft} countries left.</p>${draftHelp(m.id)}`
      : `<p class="muted">Waiting for ${esc(nameOf(tt.player))} to pick. ${board.draft.picksLeft} countries left.</p>${draftHelp(m.id)}`;
  } else if (!myTurn()) {
    if (game.config.turnMode === "nonsequential") {
      const who = whoseTurnText();
      if (tt.played.includes(m.id)) { title = "Done for this round"; html = `<p class="muted">You've played round ${tt.round}. The next round starts when everyone has played, or when the timer runs out.</p>${who ? `<p class="muted">${who}</p>` : ""}`; }
      else if (tt.player !== null) { title = "Board in use"; html = `<p class="muted">${who} Yours can start when they're done.</p>`; }
      else { title = "Your turn is ready"; html = `<p>Take your turn for round ${tt.round} whenever you like before the round ends. While you play, the board is locked for others (15 minutes of inactivity ends your turn).</p>${who ? `<p class="muted small">${who}</p>` : ""}<div class="row"><button class="btn primary big" data-do="start">Take my turn</button></div>`; }
    } else {
      title = "Waiting";
      html = `<p class="muted">${whoseTurnText()}</p>`;
    }
  } else {
    title = "Your turn";
    const hand = board.myHand ?? [];
    if (tt.phase === "cards") {
      const forced = hand.length >= 10, canCash = hasSet(hand);
      // Every turn starts here, even with no set to cash; the player moves on with Next Phase (FR-13 format).
      const next = nextPhase("endCards", "Next Phase: Reinforce", { primary: !canCash, disabled: forced });
      if (!canCash) {
        html = `<p class="cant">${hand.length ? `You can't cash a set yet: you need 3 cards of a kind, or one of each.` : "You have no cards to cash."}</p>
          ${tt.cardArmies ? `<p class="muted small">${tt.cardArmies} troops from cards so far.</p>` : ""}${next}`;
      } else {
        html = `<p>${forced ? "<strong>You have 10 or more cards, so you must cash a set.</strong>" : "You can cash a set of 3 cards for troops, or keep them for later."}</p>
          <p class="muted small">Pick 3 cards below: 3 of a kind, or one of each. The next set is worth <strong>${nextSetValue()}</strong>.</p>
          <div class="row"><button class="btn primary" data-do="cash" ${picked.size === 3 ? "" : "disabled"}>Cash set for ${nextSetValue()}</button></div>
          ${tt.cardArmies ? `<p class="muted small">${tt.cardArmies} troops from cards so far.</p>` : ""}${next}`;
      }
    } else if (tt.phase === "reinforce") {
      const b = board.myReinforcements;
      const parts = b ? [`${b.min} base`, `${b.fromCountries} for countries`, ...b.continents.map((x) => `${x.bonus} for ${esc(x.name)}`)] : [];
      html = tt.pool > 0
        ? `<p><span class="big-num">${tt.pool}</span> troops to place</p>
          <p class="muted small">${parts.join(" + ")}${tt.pool > (b?.total ?? 0) ? " + cards" : ""}. Click your countries to place them.</p>
          ${amountPicker(tt.pool)}`
        : `<p>All your troops are placed.</p>`;
      html += nextPhase("endReinforce", "Next Phase: Attack", { disabled: tt.pool > 0 });
    } else if (tt.phase === "attack") {
      if (hand.length >= 10) {
        html = `<p><strong>You took another player's cards and have ${hand.length}.</strong> Cash sets until you have fewer than 10; you'll place the troops straight away.</p>
          <div class="row"><button class="btn primary" data-do="cash" ${picked.size === 3 ? "" : "disabled"}>Cash set for ${nextSetValue()}</button></div>`;
      } else if (tt.placePool > 0) {
        html = `<p><span class="big-num">${tt.placePool}</span> troops from your cards to place now</p><p class="muted small">Click your countries.</p>${amountPicker(tt.placePool)}`;
      } else if (tt.pendingMove) {
        const pm = tt.pendingMove;
        html = `<p>You took <strong>${esc(names[pm.to])}</strong>! Move more troops in from ${esc(names[pm.from])}?</p>
          <input type="range" id="move-n" min="0" max="${pm.extraMax}" value="${pm.extraMax}">
          <p class="muted small">Moving <strong id="move-label">${pm.extraMax}</strong> more (0–${pm.extraMax}).</p>
          <div class="row"><button class="btn primary" data-do="move">Move</button></div>`;
      } else {
        const used = `${tt.attacksUsed} of ${board.limits.attacks} attacks used`;
        let body;
        if (sel.src !== null && sel.dst !== null) {
          const max = Math.min(3, troopsOf(sel.src) - 1);
          const continuing = tt.currentAttack && tt.currentAttack.from === sel.src && tt.currentAttack.to === sel.dst;
          const out = !continuing && tt.attacksUsed >= board.limits.attacks;
          body = `<p>Attack <strong>${esc(names[sel.dst])}</strong> (${troopsOf(sel.dst) ?? "?"}) from <strong>${esc(names[sel.src])}</strong> (${troopsOf(sel.src)})</p>
            <div class="row">${[1, 2, 3].filter((n) => n <= max).reverse().map((n) => `<button class="btn${n === max ? " primary" : ""}" data-do="roll" data-n="${n}" ${out ? "disabled" : ""}>Roll ${n} ${n === 1 ? "die" : "dice"}</button>`).join("")}
            <button class="btn" data-do="clear">Change</button></div>
            ${max < 3 ? `<p class="muted small">${max + 2} armies are needed to roll ${max + 1} dice: one always stays behind.</p>` : ""}
            ${out ? `<p class="cant small">No attacks left this turn.</p>` : continuing ? `<p class="muted small">Rolling again continues this attack.</p>` : ""}`;
        } else if (sel.src !== null) {
          body = `<p>Attacking from <strong>${esc(names[sel.src])}</strong> (${troopsOf(sel.src)}). Now click a neighbouring enemy country.</p>`;
        } else {
          body = `<p>Click one of your countries with 2 or more troops, then a neighbouring enemy country.</p>`;
        }
        const r = tt.lastRoll;
        const roll = r ? `<div style="margin-top:.6rem"><p class="muted small" style="margin:0">Last roll: ${esc(names[r.from])} → ${esc(names[r.to])}</p>${diceHtml(r)}
          <p class="small" style="margin:.2rem 0">${r.conquered ? "<strong>Conquered!</strong>" : `You lost ${r.attackerLost}, they lost ${r.defenderLost}.`}</p></div>` : "";
        // FR-19: the chance to cash after a knockout, above the attack controls (attacking again ends it).
        const offer = knockoutCash() ? `<div class="offer"><p><strong>You knocked a player out and took their cards.</strong> You can cash a set now and place the troops straight away, or keep your cards. The chance ends with your next attack.</p>
          <p class="muted small">Pick 3 cards below: 3 of a kind, or one of each.</p>
          <div class="row"><button class="btn primary" data-do="cash" ${picked.size === 3 ? "" : "disabled"}>Cash set for ${nextSetValue()}</button></div></div>` : "";
        html = `${offer}${body}${roll}<p class="muted small">${used}.${tt.conquered ? " You'll get a card at the end of this phase." : ""}</p>
          ${nextPhase("endAttack", "Next Phase: Fortify", { primary: sel.dst === null })}`;
      }
      // Cashing, placing or moving in comes first; the button stays in its place, greyed out.
      if (hand.length >= 10 || tt.placePool > 0 || tt.pendingMove) html += nextPhase("endAttack", "Next Phase: Fortify", { primary: false, disabled: true });
    } else if (tt.phase === "fortify") {
      const used = `${tt.fortificationsUsed} of ${board.limits.fortifications} moves used${board.limits.adjacentOnly ? ", neighbours only" : ""}`;
      let body;
      if (sel.src !== null && sel.dst !== null) {
        const max = troopsOf(sel.src) - 1;
        body = `<p>Move troops from <strong>${esc(names[sel.src])}</strong> to <strong>${esc(names[sel.dst])}</strong></p>
          <input type="range" id="fort-n" min="1" max="${max}" value="${max}">
          <p class="muted small">Moving <strong id="fort-label">${max}</strong> (1–${max}).</p>
          <div class="row"><button class="btn primary" data-do="fortify">Move</button><button class="btn" data-do="clear">Change</button></div>`;
      } else if (sel.src !== null) {
        body = `<p>Moving from <strong>${esc(names[sel.src])}</strong>. Click one of your highlighted countries to move to.</p>`;
      } else {
        body = tt.fortificationsUsed >= board.limits.fortifications
          ? `<p class="cant">No moves left this turn.</p>`
          : `<p>Optionally move troops: click one of your countries, then where to move them.</p>`;
      }
      html = `${body}<p class="muted small">${used}.</p>${nextPhase("endTurn", "End turn", { primary: sel.dst === null })}`;
    }
  }
  $("turn-title").textContent = title;
  c.innerHTML = html;
}

function renderHand() {
  const hand = board.myHand;
  $("hand-panel").hidden = !hand || board.stage === "finished";
  if (!hand) return;
  const pickable = cashing();
  for (const i of [...picked]) if (!hand.some((c) => c.id === i)) picked.delete(i);
  $("hand").innerHTML = hand.length
    ? hand.map((c) => {
        const ty = board.cardTypes[c.type];
        return `<div class="rgcard small${pickable ? " pick" : ""}${picked.has(c.id) ? " on" : ""}" data-card="${c.id}">
          <img src="/img/cards/${esc(ty.image)}" width="200" height="160" alt=""><div class="type">${esc(ty.name)}</div><div class="country">${esc(names[c.country])}</div></div>`;
      }).join("")
    : `<span class="muted small">No cards yet. Take at least one country in a turn to earn one.</span>`;
  $("set-info").textContent = `Next set is worth ${nextSetValue()} (${setValues(game.config)}).${pickable ? " Click cards to pick a set." : ""}`;
}

/** FR-7: a player's rating beside their name, with this game's change once it's over (none in anonymous games until they end). */
function ratingOf(pid) {
  const s = game.players.find((x) => x.id === pid);
  return s ? ratingHtml(s.rating, s.provisional, board.stage === "finished" ? s.change : null) : "";
}

/** FR-7: once a game ends, fetch it again for the rating changes (once per page). */
let refetchedEnd = false;
function refreshAfterEnd() {
  if (board.stage !== "finished" || refetchedEnd || game.status === "finished" && game.players.some((x) => x.change != null)) return;
  refetchedEnd = true;
  // Ratings are worked out as the game ends; give that a moment.
  setTimeout(() => api(`/api/games/${gameId}`).then((r) => { game = r.game; render(); }).catch(() => {}), 1500);
}

function renderPlayers() {
  refreshAfterEnd();
  const owned = {}, troops = {};
  for (const c of Object.values(board.countries)) {
    if (c.owner === null) continue;
    owned[c.owner] = (owned[c.owner] ?? 0) + 1;
    if (c.troops !== null) troops[c.owner] = (troops[c.owner] ?? 0) + c.troops;
  }
  const tt = t(), nonseq = game.config.turnMode === "nonsequential";
  // Full fog (§12.1): you only know about the countries you can see, and nobody's cards.
  const fullFog = board.fog === "full";
  const playerStats = (pid, p) => fullFog
    ? `${owned[pid] ?? 0} visible ${(owned[pid] ?? 0) === 1 ? "country" : "countries"}`
    : `${owned[pid] ?? 0} countries${board.fog === "off" ? ` · ${troops[pid] ?? 0} troops` : ""} · ${p.cardCount} cards`;
  $("players").innerHTML = board.turnOrder.map((pid) => {
    const p = byId.get(pid);
    const now = pid === tt.player && board.stage !== "finished";
    const tag = p.status === "eliminated" ? "knocked out" : p.status === "passive" ? (p.passiveReason ?? "removed") :
      board.winner === pid ? "winner" : nonseq && board.stage === "playing" && tt.played.includes(pid) ? "played" : now ? (board.stage === "draft" ? "picking" : "playing") : "";
    return `<li class="${now ? "now" : ""} ${p.status !== "active" ? "out" : ""}">${swatchSvg(slot(pid), { label: `${p.name}'s colour` })}
      <span>${esc(p.name)}${p.isMe ? " <span class='muted'>(you)</span>" : ""}${tag ? ` <span class="tag">· ${tag}</span>` : ""}${ratingOf(pid) ? `<br>${ratingOf(pid)}` : ""}</span>
      <span class="stats">${playerStats(pid, p)}</span></li>`;
  }).join("");
  $("turn-info").textContent = board.stage === "draft" ? `Draft · dice 1D${board.diceSides}` : `Round ${tt.round} · dice 1D${board.diceSides}`;
}

function logText(e) {
  const P = (i = 0) => `<span class="who">${esc(nameOf(e.players?.[i]))}</span>`;
  const C = (id) => esc(names[id] ?? "?");
  switch (e.type) {
    case "start": return "The game started.";
    case "round": return `Round ${e.round} started.`;
    case "turn": return `${P()}'s turn.`;
    case "pick": return `${P()} picked ${C(e.country)}${e.auto ? " (picked at random)" : ""}.`;
    case "cash": return `${P()} cashed a set for ${e.value} troops${e.bonusCountries?.length ? `, +${e.bonus} on ${e.bonusCountries.map(C).join(", ")}` : ""}.`;
    case "place": return `${P()} placed ${e.count} on ${C(e.country)}.`;
    case "autoPlace": return `${e.troops} of ${P()}'s troops were placed at random.`;
    case "autoReinforce": return `${P()} got ${e.troops} troops automatically.`;
    case "attack": return `${P(0)} attacked ${C(e.to)} from ${C(e.from)} ${diceHtml(e, true)} ${e.conquered ? "" : `(−${e.attackerLost} / −${e.defenderLost})`}`;
    case "conquer": return `${P(0)} took ${C(e.country)} from ${P(1)}.`;
    case "moveIn": return `${P()} moved ${e.count} more into ${C(e.to)}.`;
    case "eliminated": return `${P(1)} knocked out ${P(0)}${e.cardsTaken ? ` and took ${e.cardsTaken} cards` : ""}.`;
    case "cardAwarded": return `${P()} earned a card.`;
    case "fortify": return `${P()} moved ${e.count} from ${C(e.from)} to ${C(e.to)}.`;
    case "timeout": return `${P()}'s time ran out.`;
    case "idle": return `${P()} was idle for 15 minutes, so their turn ended.`;
    case "skipped": return `${P()} missed a turn (${e.count} in a row).`;
    case "removed": return `${P()} was removed for missing too many turns. Their countries now play automatically.`;
    case "resigned": return `${P()} resigned.`;
    case "banned": return `${P()} was banned. Their countries now play automatically.`;
    case "won": return `<strong>${P()} won the game!</strong>`;
    case "abandoned": return "The game ended with no winner.";
    default: return esc(e.type);
  }
}

// ---------------------------------------------------------------- FR-2: replay since my last turn

const REPLAY_TOTAL_MS = 20_000, STEP_MIN_MS = 450, STEP_MAX_MS = 1500;

/** Turns log entries into replay steps: repeated rolls on one attack (and the conquest) become one step. */
function replaySteps(entries) {
  const steps = [];
  let turnOf = null;
  for (const e of entries) {
    if (e.type === "turn") { turnOf = e.players?.[0]; continue; }
    if (e.type === "round") continue;
    const prev = steps.at(-1);
    const who = e.players?.[0];
    if (e.type === "attack" && prev?.kind === "attack" && prev.from === e.from && prev.to === e.to && prev.who === who && !prev.conquered) {
      prev.rolls++; prev.aLost += e.attackerLost; prev.dLost += e.defenderLost; prev.conquered = e.conquered; prev.last = e;
      continue;
    }
    if (e.type === "conquer" && prev?.kind === "attack" && prev.to === e.country) { prev.took = true; continue; }
    if (e.type === "moveIn" && prev?.kind === "attack" && prev.to === e.to) { prev.moved = e.count; continue; }
    if (e.type === "place" && prev?.kind === "place" && prev.who === who && prev.country === e.country) { prev.count += e.count; continue; }
    const step = { kind: e.type, who, turnOf, from: e.from ?? null, to: e.to ?? null, country: e.country ?? null,
      countries: [...new Set([...(e.countries ?? []), ...(e.country != null ? [e.country] : [])])], e };
    if (e.type === "attack") Object.assign(step, { rolls: 1, aLost: e.attackerLost, dLost: e.defenderLost, conquered: e.conquered, last: e });
    if (e.type === "place") step.count = e.count;
    steps.push(step);
  }
  return steps;
}

/**
 * The sound a replay step makes, as the player would have heard it (§13.2): the attack's last
 * roll, a click for placing and moving troops, a card for an earned or captured hand.
 * Rolls are heard from your side when you were the one attacked, so a roll you lost sounds bad.
 */
function stepSound(st) {
  switch (st.kind) {
    case "attack": {
      const r = st.last;
      return st.e.players?.[1] === me()?.id ? `roll-${r.attackerLost}-${r.defenderLost}` : rollSound(r);
    }
    case "place": case "fortify": return "click";
    case "cardAwarded": return "card";
    case "eliminated": return st.e.cardsTaken ? "card" : null;
    default: return null;
  }
}

function stepText(st) {
  const P = (id) => `<b>${esc(nameOf(id))}</b>`, C = (id) => esc(names[id] ?? "?");
  switch (st.kind) {
    case "attack":
      return st.took
        ? `${P(st.who)} attacked ${C(st.to)} from ${C(st.from)} and took it${st.moved ? `, moving ${st.moved} more in` : ""}.`
        : `${P(st.who)} attacked ${C(st.to)} from ${C(st.from)}: ${st.rolls} ${st.rolls === 1 ? "roll" : "rolls"}, lost ${st.aLost}, killed ${st.dLost}.`;
    case "place": return `${P(st.who)} placed ${st.count} on ${C(st.country)}.`;
    default: return logText(st.e);
  }
}

/** Replay since my last turn: what other players did, from the server (it knows turns older than the log keeps). */
async function startReplay() {
  stopReplay();
  let entries;
  try { entries = (await api(`/api/games/${gameId}/replay`)).entries; } catch (err) { return say("log-msg", err.message, "error"); }
  playSteps(replaySteps(entries), "Nothing has happened since your last turn.");
}

/** Replay one turn from the log. */
function replayTurn(key) {
  stopReplay();
  const x = logItems(board.log ?? []).find((i) => !i.single && i.key === key);
  if (!x) return;
  playSteps(replaySteps([{ type: "turn", players: [x.owner] }, ...x.lines]), "Nothing to replay in that turn.");
}

function playSteps(steps, empty) {
  say("log-msg", "");
  if (!steps.length) return say("log-msg", empty);
  const ms = Math.max(STEP_MIN_MS, Math.min(STEP_MAX_MS, REPLAY_TOTAL_MS / steps.length));
  preload(...new Set(steps.map(stepSound).filter(Boolean))); // so the first steps aren't silent while loading
  replay = { steps, i: 0, ms, paused: false, timer: null, step: null };
  sel = { src: null, dst: null };
  showStep();
  $("replay-bar")?.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function showStep() {
  if (!replay) return;
  if (replay.i >= replay.steps.length) return stopReplay();
  replay.step = replay.steps[replay.i];
  const sound = stepSound(replay.step);
  if (sound) play(sound);
  renderReplayBar();
  render();
  clearTimeout(replay.timer);
  if (!replay.paused) replay.timer = setTimeout(() => { replay.i++; showStep(); }, replay.ms);
}

function stopReplay() {
  if (!replay) return;
  clearTimeout(replay.timer);
  replay = null;
  $("replay-bar")?.remove();
  render();
}

function renderReplayBar() {
  let bar = $("replay-bar");
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "replay-bar"; bar.className = "replay-bar";
    bar.setAttribute("role", "group"); bar.setAttribute("aria-label", "Replay");
    bar.innerHTML = `<p class="replay-text"></p><div class="replay-ctl"><span class="replay-n"></span>
      <button type="button" class="btn" data-replay="prev" aria-label="Previous">‹</button>
      <button type="button" class="btn" data-replay="pause"></button>
      <button type="button" class="btn" data-replay="next" aria-label="Next">›</button>
      <button type="button" class="btn" data-replay="stop">Close</button></div>`;
    bar.addEventListener("click", (e) => {
      const d = e.target.closest("[data-replay]")?.dataset.replay;
      if (!d || !replay) return;
      if (d === "stop") return stopReplay();
      if (d === "pause") replay.paused = !replay.paused;
      if (d === "next") replay.i = Math.min(replay.i + 1, replay.steps.length - 1);
      if (d === "prev") replay.i = Math.max(replay.i - 1, 0);
      showStep();
    });
    $("board").before(bar);
  }
  const st = replay.step;
  bar.querySelector(".replay-text").innerHTML = `${st.turnOf != null ? `<span class="muted">${esc(nameOf(st.turnOf))}'s turn · </span>` : ""}${stepText(st)}`;
  bar.querySelector(".replay-n").textContent = `${replay.i + 1} / ${replay.steps.length}`;
  bar.querySelector("[data-replay=pause]").textContent = replay.paused ? "Play" : "Pause";
}

// Log entries that stand on their own, outside any player's turn.
const LOG_SINGLE = new Set(["start", "round", "won", "abandoned", "pick"]);

/**
 * FR-1: the log grouped by turn. Each "Mark's turn" holds what happened in it (oldest first);
 * the turns (and the lines that aren't part of one) are listed newest first.
 */
function logItems(entries) {
  const items = [];
  let cur = null;
  for (const e of [...entries].reverse()) {
    if (e.type === "turn") { cur = { owner: e.players?.[0], round: e.round, at: e.at, key: String(e.seq), lines: [] }; items.push(cur); continue; }
    if (LOG_SINGLE.has(e.type)) { if (e.type === "round") cur = null; items.push({ single: e }); continue; }
    // The log only keeps recent lines, so the oldest turn may have lost its heading.
    if (!cur && e.players?.length) { cur = { owner: e.players[0], at: e.at, key: `p${e.seq}`, lines: [], partial: true }; items.push(cur); }
    if (cur && e.players?.includes(cur.owner)) cur.lines.push(e); else items.push({ single: e });
  }
  return items.reverse();
}

const countriesOf = (el) => (el?.dataset.c ? el.dataset.c.split(",").map(Number) : []);
function setLogHover(el) {
  const cs = countriesOf(el);
  if (cs.join() === logHover.join()) return;
  logHover = cs;
  renderBoard();
}

/** FR-22: the map's continents and their bonuses, with who holds each one (when the fog lets you see it). */
function renderLegend() {
  const colourOf = new Map(map.countries.map((c) => [c.id, c.color]));
  const html = [...map.continents].sort((a, b) => b.bonus - a.bonus || a.name.localeCompare(b.name)).map((ct) => {
    const owners = new Set(ct.countries.map((id) => board.countries[id]?.owner ?? null));
    const holder = owners.size === 1 && !owners.has(null) ? byId.get([...owners][0]) : null;
    return `<li role="button" tabindex="0" data-c="${ct.countries.join(",")}" aria-pressed="false"
      title="${esc(ct.name)}: ${ct.countries.length} countries">
      <span class="chip" style="background:${colourOf.get(ct.countries[0]) ?? "#888"}" aria-hidden="true"></span>
      <span>${esc(ct.name)}</span> <span class="bonus">+${ct.bonus}</span>${holder ? ` <span class="held">· ${esc(holder.name)}</span>` : ""}</li>`;
  }).join("");
  // Only rebuild when something changed (a new holder), so keyboard focus stays put.
  if (html !== legendHtml) { $("legend").innerHTML = legendHtml = html; }
  syncLegendPins();
}

/** The continent pinned by a click (or Enter) stays highlighted, and says so. */
function syncLegendPins() {
  for (const li of $("legend").children) {
    const on = li.dataset.c === logPinned.join(",");
    li.classList.toggle("pinned", on); li.setAttribute("aria-pressed", on);
  }
}
let legendHtml = "";

function renderLog() {
  // Replay since my last turn: for players, once the game is under way.
  $("replay-since").hidden = !(me() && board.stage !== "draft");
  const entries = board.log ?? [];
  const key = `${entries[0]?.seq ?? 0}:${entries.length}`;
  if (key === logKey) return; // unchanged: keep what's open and where it's scrolled
  logKey = key;
  const fmt = (iso) => {
    const d = new Date(iso), today = new Date().toDateString() === d.toDateString();
    return today ? d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }) : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  };
  const cs = (e) => [...new Set([...(e.countries ?? []), ...(e.country != null ? [e.country] : [])])];
  const line = (e) => { const c = cs(e); return `<li${c.length ? ` data-c="${c.join(",")}" tabindex="0"` : ""}><time>${fmt(e.at)}</time><span>${logText(e)}</span></li>`; };
  const items = logItems(entries);
  // The latest turn with something in it starts open (a turn that has only just begun has nothing to show).
  // A turn gets a Replay button only if something in it happened on the map (in full fog, other players'
  // turns often have nothing you can see, §12.1).
  const newest = items.find((x) => !x.single && x.lines.length);
  const html = items.map((x) => {
    if (x.single) return line(x.single);
    const open = logOpen.has(x.key) ? logOpen.get(x.key) : x === newest;
    const all = [...new Set(x.lines.flatMap(cs))];
    const n = x.lines.length;
    return `<li class="turn"><details data-key="${x.key}"${open ? " open" : ""}>
      <summary${all.length ? ` data-c="${all.join(",")}"` : ""}><time>${fmt(x.at)}</time><span><span class="who">${esc(nameOf(x.owner))}</span>'s turn${x.partial ? " (continued)" : ""}<span class="muted">${x.round ? ` · round ${x.round}` : ""} · ${n} ${n === 1 ? "event" : "events"}</span></span></summary>
      <ul class="log">${x.lines.map(line).join("") || `<li class="muted"><span>Nothing yet.</span></li>`}</ul></details>${all.length ? `
      <button type="button" class="btn turn-replay" data-replay-turn="${x.key}" aria-label="Replay ${esc(nameOf(x.owner))}'s turn${x.round ? `, round ${x.round}` : ""}" title="Replay this turn">▶ Replay</button>` : ""}</li>`;
  }).join("");
  const el = $("log"), top = el.scrollTop;
  el.innerHTML = html || `<li class="muted">Nothing yet.</li>`;
  el.scrollTop = top;
}

function left(iso) {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return "any moment";
  const m = Math.floor(ms / 60000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (d >= 1) return `${d}d ${h % 24}h`;
  if (h >= 1) return `${h}h ${m % 60}m`;
  return `${m}m ${Math.floor(ms / 1000) % 60}s`;
}

// ---------------------------------------------------------------- inactivity countdown (RULES.md §13)

const COUNTDOWN_MS = 5 * 60 * 1000;
const baseTitle = document.title;
let alertMinutes = null, browserAlert = false, notified = new Set(), flashOn = false;
mePromise.then((r) => {
  alertMinutes = r.player.inactivityAlertMinutes;
  browserAlert = !!r.player.alerts?.inactivity?.browser;
}).catch(() => {});

/** The timeout that ends my turn soonest: the idle lock (non-sequential) or the turn / pick timer. */
function myTimeout() {
  if (!board || board.stage === "finished") return null;
  const m = me(), tt = t();
  if (!m || m.status !== "active") return null;
  const mine = board.stage === "draft" || game.config.turnMode === "sequential"
    ? tt.player === m.id
    : !tt.played.includes(m.id) && (tt.player === null || tt.player === m.id);
  if (!mine) return null;
  const options = [{ at: Date.parse(tt.deadline), idle: false }];
  if (tt.lockExpires && tt.player === m.id) options.push({ at: Date.parse(tt.lockExpires), idle: true });
  return options.sort((a, b) => a.at - b.at)[0];
}

function countdown() {
  let el = document.getElementById("turn-countdown");
  if (!el) {
    el = document.createElement("span");
    el.id = "turn-countdown"; el.className = "countdown"; el.hidden = true;
    el.setAttribute("role", "timer");
    document.querySelector(".top nav")?.before(el);
  }
  const to = myTimeout(), ms = to ? to.at - Date.now() : -1;
  if (!to || ms <= 0 || ms > Math.max(COUNTDOWN_MS, (alertMinutes ?? 0) * 60_000)) {
    el.hidden = true; document.title = baseTitle; return;
  }
  const clock = `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
  // The browser notification, at the player's chosen number of minutes before.
  const key = `${to.idle ? "idle" : "turn"}|${to.at}`;
  if (browserAlert && alertMinutes > 0 && ms <= alertMinutes * 60_000 && !notified.has(key)) {
    notified.add(key);
    // Same key and tag as the server's inactivity notice (chat.js), so it shows once.
    notify({
      key: `timeout:${gameId}`, tag: `rg-timeout-${gameId}`, within: 10 * 60_000,
      body: to.idle ? `You've been idle in your turn in ${game.name}. Make a move within ${Math.ceil(ms / 60000)} min or your turn ends.`
        : `Your turn in ${game.name} times out in ${Math.ceil(ms / 60000)} min.`,
    });
  }
  if (ms > COUNTDOWN_MS) { el.hidden = true; document.title = baseTitle; return; }
  // Bold red countdown in the top bar for the last 5 minutes, and a flashing tab title.
  el.hidden = false;
  el.textContent = `${to.idle ? "Idle timeout" : "Turn ends"} in ${clock}`;
  flashOn = !flashOn;
  document.title = flashOn ? `⏰ ${clock} left!` : baseTitle;
}


/** §4.2: explains the snake order, and shows who picks next. */
function draftHelp(meId) {
  const order = board.turnOrder, n = order.length;
  const up = board.draft.upcoming ?? [];
  const who = (id) => (id === meId ? "<strong>You</strong>" : esc(nameOf(id)));
  const twice = up.length >= 2 && up[0] === meId && up[1] === meId;
  const pass = order.map(who).join(", "), back = [...order].reverse().map(who).join(", ");
  const example = n >= 2 ? `${pass}, then back: ${back}, then ${pass}…` : "";
  return `<p class="muted small">Picks go back and forth like a snake, in turn order: ${example}
    Whoever ends one pass starts the next, so they pick <strong>twice in a row</strong>. It evens out who gets first choice.</p>
    ${twice ? `<p class="small"><strong>You pick twice in a row:</strong> this pick and the next one.</p>` : ""}
    ${up.length ? `<p class="muted small">Next picks: ${up.map(who).join(" → ")}${board.draft.picksLeft > up.length ? " …" : ""}</p>` : ""}`;
}

function tick() {
  countdown();
  if (!board || board.stage === "finished") { $("timer").textContent = ""; return; }
  const tt = t(), parts = [];
  if (board.stage === "draft") parts.push(`Pick timer: ${left(tt.deadline)}`);
  else if (game.config.turnMode === "sequential") parts.push(`${myTurn() ? "Your" : "Turn"} timer: ${left(tt.deadline)}`);
  else {
    parts.push(`Round ends in ${left(tt.deadline)}`);
    if (myTurn() && tt.lockExpires) parts.push(`idle timeout in ${left(tt.lockExpires)}`);
  }
  $("timer").textContent = parts.join(" · ");
}
