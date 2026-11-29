// Tells the server the player is really here (RULES.md §2.5): on page load, and on
// clicks, key presses, taps and scrolling, at most once a minute. Background polling
// and the chat connection don't count, so a tab left open on its own goes inactive.

const EVERY_MS = 60_000;
let last = 0;

function ping() {
  if (document.hidden || Date.now() - last < EVERY_MS) return;
  last = Date.now();
  fetch("/api/me/active", { method: "POST", headers: { "content-type": "application/json" }, body: "{}", keepalive: true }).catch(() => {});
}

export function trackActivity() {
  ping();
  for (const ev of ["pointerdown", "keydown", "wheel", "touchstart", "scroll"]) {
    addEventListener(ev, ping, { passive: true, capture: true });
  }
  document.addEventListener("visibilitychange", ping);
}
