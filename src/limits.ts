// Cloudflare Workers Free daily limits (INFRASTRUCTURE.md → Usage and limits). Not hit on Workers Paid; kept in case.
// When D1 or Durable Objects refuse work because the account has used its
// allowance for the day, players get a clear "back at …" message instead of a
// generic error. Everything already saved stays saved; limits reset at 00:00 UTC.

// D1: "Your account has exceeded D1's free tier daily row read limit…" (and "row write").
// Durable Objects and other products use similar wording ("exceeded … daily … limit").
const LIMIT_PATTERNS = [
  /exceeded D1's free tier daily/i,
  /exceeded .*free tier/i,
  /exceeded .*daily .*limit/i,
  /daily .*limit .*exceeded/i,
];

/** True when an error (from D1, a Durable Object or a fetch) is a free-plan daily limit. */
export function isLimitError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err ?? "");
  return LIMIT_PATTERNS.some((re) => re.test(message));
}

/** The next 00:00 UTC, when free-plan daily limits reset. */
export function nextReset(now = Date.now()): Date {
  const d = new Date(now);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
}

export const LIMIT_MESSAGE =
  "Revolution Game has used up its free daily allowance on Cloudflare. Nothing is lost: everything is saved, and the site will be back when the allowance resets.";

/** 503 telling the page the site is paused until the daily reset. Pages show a banner for it (js/common.js). */
export function limitResponse(now = Date.now()): Response {
  const resetsAt = nextReset(now);
  return new Response(JSON.stringify({ error: LIMIT_MESSAGE, dailyLimit: true, resetsAt: resetsAt.toISOString() }), {
    status: 503,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "retry-after": String(Math.max(60, Math.ceil((resetsAt.getTime() - now) / 1000))),
      "cache-control": "no-store",
    },
  });
}
