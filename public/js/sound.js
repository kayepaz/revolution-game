// Sounds (RULES.md §13.2): dice rolls, your turn, new messages and new cards, in the
// player's chosen sound pack. The choice is kept in this browser, so a player can
// have sound on at home and off at work. The files are built by design/sounds/build_sounds.py.

export const PACKS = { bells: "Bells", war: "War", off: "Off" };
export const DEFAULT_PACK = "bells";
const KEY = "rg.soundPack", SEEN = "rg.soundSeen";

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode etc. */ } },
};

export function getPack() {
  const p = store.get(KEY);
  return p && p in PACKS ? p : DEFAULT_PACK;
}
export function setPack(p) { if (p in PACKS) store.set(KEY, p); }

const cache = new Map(); // "pack/name" → <audio>
let rolling = null;      // the dice sound playing now, cut off by the next roll

/**
 * Has another tab (or this one) already played `key` in the last `ms`? If not, claims it.
 * Stops two open tabs, or the game page's board and its "your turn" notice, both playing.
 */
function claim(key, ms) {
  let seen = {};
  try { seen = JSON.parse(store.get(SEEN) ?? "{}"); } catch { /* start over */ }
  const now = Date.now();
  for (const k of Object.keys(seen)) if (now - seen[k] > 120000) delete seen[k];
  if (seen[key] && now - seen[key] < ms) return false;
  seen[key] = now;
  store.set(SEEN, JSON.stringify(seen));
  return true;
}

/**
 * Plays one of the pack's sounds: roll-2-0, roll-1-0, roll-1-1, roll-0-1, roll-0-2, turn, message, card, click.
 * `once` gives the event a key, so it plays at most once across tabs within `within` ms.
 * Browsers may block sound until the player has clicked on the page; then it's skipped quietly.
 */
export function play(name, { once, within = 30000, pack = getPack() } = {}) {
  if (pack === "off" || !(pack in PACKS)) return;
  if (once && !claim(once, within)) return;
  const a = audio(pack, name);
  const isRoll = name.startsWith("roll-");
  if (isRoll && rolling && rolling !== a) { rolling.pause(); }
  a.currentTime = 0;
  a.play().catch(() => {});
  if (isRoll) rolling = a;
}

function audio(pack, name) {
  const src = `/sounds/${pack}/${name}.mp3`;
  let a = cache.get(src);
  if (!a) { a = new Audio(src); a.preload = "auto"; cache.set(src, a); }
  return a;
}

/** Loads sounds ahead of time, for ones that must play the instant the player clicks. */
export function preload(...names) {
  const pack = getPack();
  if (pack !== "off") for (const n of names) audio(pack, n);
}

/** The sound for an attack roll, from the attacker's side: 2-0 is the best, 0-2 the worst. */
export function rollSound(r) {
  return `roll-${r.defenderLost}-${r.attackerLost}`;
}
