// Cloudflare usage against the Workers Free plan's limits (INFRASTRUCTURE.md → Daily limits).
// Read from Cloudflare's GraphQL Analytics API with a read-only token, shown on the admin
// page (/api/admin/usage), and checked hourly by the cron to email the admins at 80% and 95%.
// The figures run a few minutes behind and can be sampled, so treat them as close, not exact.

import { SITE_URL } from "./alerts";
import { sendEmail, type EmailEnv } from "./email";
import { nextReset } from "./limits";

export interface UsageEnv {
  /** Secret: a Cloudflare API token with Account → Account Analytics → Read. */
  CF_API_TOKEN?: string;
  /** Secret: the Cloudflare account ID (Workers & Pages → Overview → Account ID). */
  CF_ACCOUNT_ID?: string;
}

const GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql";
const CACHE_MS = 60 * 1000;
const ALERT_LEVELS = [95, 80];

export interface Meter {
  key: string;
  label: string;
  /** "day" limits reset at 00:00 UTC; "total" ones (storage) don't. */
  period: "day" | "total";
  unit: "count" | "bytes" | "gb-s";
  limit: number;
  used: number | null;
  /** Set when this figure couldn't be read. */
  error?: string;
}

export interface UsageReport {
  configured: boolean;
  /** The UTC day the daily figures cover (YYYY-MM-DD). */
  day: string;
  resetsAt: string;
  checkedAt: string;
  meters: Meter[];
}

const GB = 1024 ** 3;

type Acct = Record<string, Array<Record<string, Record<string, number | string>>>>;

interface MeterQuery {
  /** GraphQL selection inside viewer.accounts(...). */
  query: (t: { day: string; yesterday: string; start: string; end: string }) => string;
  meters: Array<Omit<Meter, "used" | "error"> & { pick: (a: Acct) => number }>;
}

const sum = (rows: Acct[string] | undefined, group: string, field: string) =>
  (rows ?? []).reduce((n, r) => n + Number(r[group]?.[field] ?? 0), 0);

/** Latest stored size per database / namespace, added up. */
function latestTotal(rows: Acct[string] | undefined, idField: string, field: string) {
  const latest = new Map<string, { date: string; v: number }>();
  for (const r of rows ?? []) {
    const id = String(r.dimensions?.[idField] ?? ""), date = String(r.dimensions?.date ?? ""), v = Number(r.max?.[field] ?? 0);
    const cur = latest.get(id);
    if (!cur || date > cur.date) latest.set(id, { date, v });
  }
  return [...latest.values()].reduce((n, x) => n + x.v, 0);
}

// One GraphQL request per dataset, so a dataset that fails only blanks its own rows.
// Limits: https://developers.cloudflare.com/workers/platform/pricing/ (Workers Free).
const QUERIES: MeterQuery[] = [
  {
    query: ({ start, end }) =>
      `workersInvocationsAdaptive(limit: 10000, filter: { datetime_geq: "${start}", datetime_lt: "${end}" }) { sum { requests } }`,
    meters: [
      { key: "workerRequests", label: "Worker requests", period: "day", unit: "count", limit: 100_000,
        pick: (a) => sum(a.workersInvocationsAdaptive, "sum", "requests") },
    ],
  },
  {
    query: ({ day }) =>
      `d1AnalyticsAdaptiveGroups(limit: 10000, filter: { date_geq: "${day}", date_leq: "${day}" }) { sum { rowsRead rowsWritten } }`,
    meters: [
      { key: "d1RowsRead", label: "Database rows read", period: "day", unit: "count", limit: 5_000_000,
        pick: (a) => sum(a.d1AnalyticsAdaptiveGroups, "sum", "rowsRead") },
      { key: "d1RowsWritten", label: "Database rows written", period: "day", unit: "count", limit: 100_000,
        pick: (a) => sum(a.d1AnalyticsAdaptiveGroups, "sum", "rowsWritten") },
    ],
  },
  {
    query: ({ day }) =>
      `durableObjectsInvocationsAdaptiveGroups(limit: 10000, filter: { date_geq: "${day}", date_leq: "${day}" }) { sum { requests } }`,
    meters: [
      { key: "doRequests", label: "Game & chat requests (Durable Objects)", period: "day", unit: "count", limit: 100_000,
        pick: (a) => sum(a.durableObjectsInvocationsAdaptiveGroups, "sum", "requests") },
    ],
  },
  {
    query: ({ day }) =>
      `durableObjectsPeriodicGroups(limit: 10000, filter: { date_geq: "${day}", date_leq: "${day}" }) { sum { duration } }`,
    meters: [
      { key: "doDuration", label: "Game & chat running time (Durable Objects)", period: "day", unit: "gb-s", limit: 13_000,
        pick: (a) => sum(a.durableObjectsPeriodicGroups, "sum", "duration") },
    ],
  },
  {
    query: ({ yesterday, day }) =>
      `d1StorageAdaptiveGroups(limit: 10000, filter: { date_geq: "${yesterday}", date_leq: "${day}" }) { max { databaseSizeBytes } dimensions { databaseId date } }`,
    meters: [
      { key: "d1Storage", label: "Database storage", period: "total", unit: "bytes", limit: 5 * GB,
        pick: (a) => latestTotal(a.d1StorageAdaptiveGroups, "databaseId", "databaseSizeBytes") },
    ],
  },
  {
    query: ({ yesterday, day }) =>
      `durableObjectsStorageGroups(limit: 10000, filter: { date_geq: "${yesterday}", date_leq: "${day}" }) { max { storedBytes } dimensions { date } }`,
    meters: [
      { key: "doStorage", label: "Game & chat storage (Durable Objects)", period: "total", unit: "bytes", limit: 5 * GB,
        pick: (a) => latestTotal(a.durableObjectsStorageGroups, "_", "storedBytes") },
    ],
  },
];

let cache: { at: number; report: UsageReport } | null = null;

/** Today's usage against each free-plan limit. Cached for a minute. */
export async function usageReport(env: UsageEnv, { fresh = false } = {}): Promise<UsageReport> {
  const now = Date.now();
  if (!fresh && cache && now - cache.at < CACHE_MS) return cache.report;

  const d = new Date(now);
  const startMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const day = new Date(startMs).toISOString().slice(0, 10);
  const t = {
    day,
    yesterday: new Date(startMs - 86_400_000).toISOString().slice(0, 10),
    start: new Date(startMs).toISOString(),
    end: nextReset(now).toISOString(),
  };
  const base = { day, resetsAt: t.end, checkedAt: new Date(now).toISOString() };

  const configured = Boolean(env.CF_API_TOKEN && env.CF_ACCOUNT_ID);
  if (!configured) {
    return { ...base, configured, meters: QUERIES.flatMap((q) => q.meters.map(({ pick: _p, ...m }) => ({ ...m, used: null }))) };
  }

  const groups = await Promise.all(
    QUERIES.map(async (q) => {
      try {
        const acct = await graphql(env, q.query(t));
        return q.meters.map(({ pick, ...m }) => ({ ...m, used: Math.round(pick(acct) * 100) / 100 }));
      } catch (err) {
        const error = (err as Error).message.slice(0, 300);
        return q.meters.map(({ pick: _p, ...m }) => ({ ...m, used: null, error }));
      }
    }),
  );
  const report = { ...base, configured, meters: groups.flat() };
  cache = { at: now, report };
  return report;
}

async function graphql(env: UsageEnv, selection: string): Promise<Acct> {
  const query = `query { viewer { accounts(filter: { accountTag: "${env.CF_ACCOUNT_ID!.replace(/[^a-f0-9]/gi, "")}" }) { ${selection} } } }`;
  const res = await fetch(GRAPHQL_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${env.CF_API_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ query }),
  });
  const body = (await res.json().catch(() => null)) as
    | { data?: { viewer?: { accounts?: Acct[] } }; errors?: Array<{ message: string }> | null }
    | null;
  if (body?.errors?.length) throw new Error(body.errors.map((e) => e.message).join("; "));
  if (!res.ok || !body?.data) throw new Error(`Cloudflare API: HTTP ${res.status}`);
  const acct = body.data.viewer?.accounts?.[0];
  if (!acct) throw new Error("Cloudflare API: account not found (check CF_ACCOUNT_ID and the token's account)");
  return acct;
}

// ---------------------------------------------------------------- hourly alert

export interface UsageAlertEnv extends UsageEnv, EmailEnv {
  DB: D1Database;
}

/** Highest alert level (80 or 95) a meter has reached, or 0. */
export const levelFor = (m: Meter) => (m.used === null ? 0 : ALERT_LEVELS.find((l) => m.used! >= (m.limit * l) / 100) ?? 0);

/**
 * Hourly (cron): emails every admin once per day per meter when it passes 80%, and again at 95%.
 * If the database itself is over its limit this can't record or look up admins; Cloudflare
 * also emails the account owner when a D1 daily limit is reached.
 */
export async function checkUsageAndAlert(env: UsageAlertEnv) {
  const report = await usageReport(env, { fresh: true });
  if (!report.configured) return;

  const crossed: Array<{ meter: Meter; level: number }> = [];
  for (const meter of report.meters) {
    const level = levelFor(meter);
    if (!level) continue;
    const res = await env.DB.prepare("INSERT OR IGNORE INTO usage_alerts (day, meter, level, sent_at) VALUES (?, ?, ?, ?)")
      .bind(report.day, meter.key, level, report.checkedAt)
      .run();
    if (res.meta.changes === 1) crossed.push({ meter, level });
  }
  if (crossed.length === 0) return;

  const { results: admins } = await env.DB.prepare("SELECT email FROM players WHERE is_admin = 1 AND banned_at IS NULL").all<{ email: string }>();
  const lines = crossed.map(({ meter, level }) => `${meter.label}: ${formatAmount(meter, meter.used!)} of ${formatAmount(meter, meter.limit)} (over ${level}%)`);
  const top = Math.max(...crossed.map((c) => c.level));
  const subject = `Revolution Game is at ${top}% of a Cloudflare free limit`;
  const resetNote = crossed.some((c) => c.meter.period === "day")
    ? "Daily limits reset at 00:00 UTC. If one runs out before then, the site pauses and players see a message saying when it'll be back."
    : "Storage doesn't reset daily: old data needs deleting, or the plan upgrading.";
  const text = `${lines.join("\n")}\n\n${resetNote}\n\nUsage: ${SITE_URL}/admin.html\nUpgrading to Workers Paid (US$5/month) removes the daily limits.`;
  const html = `<!doctype html><html><body style="font-family:Georgia,serif;color:#222;max-width:32rem">
<p>${lines.map(escape).join("<br>")}</p><p>${escape(resetNote)}</p>
<p><a href="${SITE_URL}/admin.html">See usage on the admin page</a>. Upgrading to Workers Paid (US$5/month) removes the daily limits.</p>
</body></html>`;
  const out = await Promise.allSettled(admins.map((a) => sendEmail(env, a.email, subject, text, html)));
  for (const o of out) if (o.status === "rejected") console.error("usage alert failed", String(o.reason));
}

export function formatAmount(m: Pick<Meter, "unit">, n: number) {
  if (m.unit === "bytes") return n >= GB ? `${(n / GB).toFixed(2)} GB` : `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (m.unit === "gb-s") return `${Math.round(n).toLocaleString("en-US")} GB-s`;
  return Math.round(n).toLocaleString("en-US");
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
