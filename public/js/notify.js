// Browser notifications (RULES.md §13): the "Browser" column of the alerts grid.
// Shown by the site's own pages, so they only arrive while a Revolution Game page is
// open in some tab, and only once the player has allowed notifications in this browser.

const SEEN = "rg.notifySeen";

export const notifySupported = () => "Notification" in window;
export const notifyAllowed = () => notifySupported() && Notification.permission === "granted";

/** Asks for permission. Must be called from a click. Returns the new permission. */
export async function askPermission() {
  if (!notifySupported()) return "unsupported";
  try { return await Notification.requestPermission(); } catch { return Notification.permission; }
}

/**
 * Has another open tab (or this one) already shown `key` in the last `ms`? If not, claims it,
 * so a player with three tabs open gets one notification, not three.
 */
function claim(key, ms) {
  let seen = {};
  try { seen = JSON.parse(localStorage.getItem(SEEN) ?? "{}"); } catch { /* start over */ }
  const now = Date.now();
  for (const k of Object.keys(seen)) if (now - seen[k] > 10 * 60_000) delete seen[k];
  if (seen[key] && now - seen[key] < ms) return false;
  seen[key] = now;
  try { localStorage.setItem(SEEN, JSON.stringify(seen)); } catch { /* private mode: tags still merge them */ }
  return true;
}

/**
 * Shows a notification once across tabs. `tag` makes a newer one replace an older one
 * (e.g. "game started" then "your turn" for the same game). Skipped when this tab is
 * the one the player is looking at, since they can already see it. `onClick` runs after
 * the tab is brought to the front.
 */
export function notify({ key, title = "Revolution Game", body, tag, href, onClick, within = 5 * 60_000, evenIfLooking = false }) {
  if (!notifyAllowed()) return;
  const looking = document.visibilityState === "visible" && document.hasFocus();
  // The tab being looked at still claims the key, so background tabs don't pop it up either.
  if (!claim(key, within) || (looking && !evenIfLooking)) return;
  try {
    const n = new Notification(title, { body, tag, icon: "/img/icon.svg", badge: "/img/icon.svg" });
    n.onclick = () => {
      window.focus();
      n.close();
      if (onClick) onClick();
      else if (href) location.href = href;
    };
  } catch { /* some mobile browsers only allow notifications from a service worker */ }
}
