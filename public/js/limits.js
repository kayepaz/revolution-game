// The "daily allowance used up" banner (src/limits.ts, INFRASTRUCTURE.md → Daily limits).
// The Worker answers 503 { dailyLimit: true, resetsAt } when D1 or Durable Objects hit a
// Cloudflare free-plan daily limit. When the Worker itself is over its daily request limit,
// Cloudflare answers with its own "Error 1027" page instead, so that's recognised too.

/** The next 00:00 UTC, when the limits reset. */
const nextReset = () => {
  const d = new Date();
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString();
};

/** True when a failed response (its text and parsed JSON) means a daily limit was reached. */
export function isDailyLimit(status, text, data) {
  if (data && data.dailyLimit) return true;
  return (status === 429 || status >= 500) && /\b1027\b/.test(text || "");
}

/** "4:00 PM" in the player's own time zone. */
export function backAt(resetsAt) {
  return new Date(resetsAt || nextReset()).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** Shows the banner (once) and returns an Error to throw with the same message. */
export function limitError(resetsAt) {
  const when = backAt(resetsAt);
  const text = `Revolution Game has used up its free daily allowance on Cloudflare. Nothing is lost: everything is saved. It'll be back at ${when} your time.`;
  showBanner(text);
  const e = new Error(text);
  e.status = 503;
  e.dailyLimit = true;
  return e;
}

function showBanner(text) {
  let b = document.getElementById("daily-limit-banner");
  if (!b) {
    b = document.createElement("div");
    b.id = "daily-limit-banner";
    b.setAttribute("role", "alert");
    b.style.cssText =
      "background:#5a2a22;color:#fff3ee;padding:.7rem 1.2rem;font:500 .95rem/1.4 system-ui,sans-serif;text-align:center;border-bottom:1px solid #8a3b2e";
    document.body.prepend(b);
  }
  b.textContent = text;
}
