// Tells the server the player is really here (RULES.md §2.5): when a page loads, including
// coming back to one with Back or Forward. Clicking, scrolling or switching back to a tab
// that's already open doesn't count, so a page left open goes inactive after a while.
// (Making a move and sending a message also count; the server records those itself.)

function ping() {
  fetch("/api/me/active", { method: "POST", headers: { "content-type": "application/json" }, body: "{}", keepalive: true }).catch(() => {});
}

export function trackActivity() {
  ping();
  // A page restored from the back/forward cache doesn't run its scripts again, but it is a page load.
  addEventListener("pageshow", (e) => { if (e.persisted) ping(); });
}
