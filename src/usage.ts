// Cloudflare usage against what the Workers Paid plan includes each month, and emails against the daily
// sending quota (INFRASTRUCTURE.md → Usage and limits). Cloudflare figures come from its GraphQL Analytics API
// with a read-only token; email counts from our own email_days table (src/email.ts). Shown on the admin page
// (/api/admin/usage), and checked hourly by the cron to email the admins at 80% and 95%.
// The Cloudflare figures run a few minutes behind and can be sampled, so treat them as close, not exact.
// Going over a monthly amount doesn't stop the site: Cloudflare bills the extra. Running out of the daily
// email quota does stop emails (login codes included) until 00:00 UTC.

import { SITE_URL } from "./alerts";
import { emailsToday, sendEmail, utcDay, type EmailEnv } from "./email";
import { nextReset } from "./limits";

export interface UsageEnv {
  /** Secret: a Cloudflare API token with Account → Account Analytics → Read. */
  CF_API_TOKEN?: string;
  /** Secret: the Cloudflare account ID (Workers & Pages → Overview → Account ID). */
  CF_ACCOUNT_ID?: string;
  /** For the email counts. */
  DB?: D1Database;
}

/** Emails included in Workers Paid each month (Email Sending pricing). */
const EMAILS_PER_MONTH = 3_000;

const GRAPHQL_URL = "https://api.cloudflare.com/client/v4/graphql";
const CACHE_MS = 60 * 1000;
const ALERT_LEVELS = [95, 80];

export interface Meter {
  key: string;
  label: string;
  /** "day": resets at 00:00 UTC and stops emails when used up. "month": included in the plan this calendar month
   * (UTC); more is billed, nothing stops. "total": stored now; more is billed. */
  period: "day" | "month" | "total";
  unit: "count" | "bytes" | "gb-s";
  limit: number;
  used: number | null;
  /** Set when this figure couldn't be read. */
  error?: string;
  /** Emails today only: alerts held back near the limit, sends refused at it, and when it was hit. */
  skipped?: number;
  refused?: number;
  limitHitAt?: string | null;
}

export interface UsageReport {
  configured: boolean;
  /** The UTC day the daily figures cover (YYYY-MM-DD). */
  day: string;
  /** The calendar month (UTC) the monthly figures cover (YYYY-MM). */
  month: string;
  resetsAt: string;
  checkedAt: string;
  meters: Meter[];
}

const GB = 1024 ** 3;

type Acct = Record<string, Array<Record<string, Record<string, number | string>>>>;

interface MeterQuery {
  /** GraphQL selection inside viewer.accounts(...). */
  query: (t: { day: string; yesterday: string; monthStartDay: string; monthStart: string; end: string }) => string;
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
// Included amounts: https://developers.cloudflare.com/workers/platform/pricing/ (Workers Paid, per month).
const QUERIES: MeterQuery[] = [
  {
    query: ({ monthStart, end }) =>
      `workersInvocationsAdaptive(limit: 10000, filter: { datetime_geq: "${monthStart}", datetime_lt: "${end}" }) { sum { requests } }`,
    meters: [
      { key: "workerRequests", label: "Worker requests", period: "month", unit: "count", limit: 10_000_000,
        pick: (a) => sum(a.workersInvocationsAdaptive, "sum", "requests") },
    ],
  },
  {
    query: ({ monthStartDay, day }) =>
      `d1AnalyticsAdaptiveGroups(limit: 10000, filter: { date_geq: "${monthStartDay}", date_leq: "${day}" }) { sum { rowsRead rowsWritten } }`,
    meters: [
      { key: "d1RowsRead", label: "Database rows read", period: "month", unit: "count", limit: 25_000_000_000,
        pick: (a) => sum(a.d1AnalyticsAdaptiveGroups, "sum", "rowsRead") },
      { key: "d1RowsWritten", label: "Database rows written", period: "month", unit: "count", limit: 50_000_000,
        pick: (a) => sum(a.d1AnalyticsAdaptiveGroups, "sum", "rowsWritten") },
    ],
  },
  {
    query: ({ monthStartDay, day }) =>
      `durableObjectsInvocationsAdaptiveGroups(limit: 10000, filter: { date_geq: "${monthStartDay}", date_leq: "${day}" }) { sum { requests } }`,
    meters: [
      { key: "doRequests", label: "Game & chat requests (Durable Objects)", period: "month", unit: "count", limit: 1_000_000,
        pick: (a) => sum(a.durableObjectsInvocationsAdaptiveGroups, "sum", "requests") },
    ],
  },
  {
    query: ({ monthStartDay, day }) =>
      `durableObjectsPeriodicGroups(limit: 10000, filter: { date_geq: "${monthStartDay}", date_leq: "${day}" }) { sum { duration } }`,
    meters: [
      { key: "doDuration", label: "Game & chat running time (Durable Objects)", period: "month", unit: "gb-s", limit: 400_000,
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

/** Emails today against the daily quota, and this month against the included amount (our own counts). */
async function emailMeters(db: D1Database | undefined, day: string, monthStartDay: string): Promise<Meter[]> {
  const base: Omit<Meter, "used">[] = [
    { key: "emailsToday", label: "Emails sent today", period: "day", unit: "count", limit: 0 },
    { key: "emailsMonth", label: "Emails sent this month", period: "month", unit: "count", limit: EMAILS_PER_MONTH },
  ];
  if (!db) return base.map((m) => ({ ...m, used: null, error: "no database" }));
  try {
    const [today, month] = await Promise.all([
      emailsToday(db, day),
      db.prepare("SELECT COALESCE(SUM(sent), 0) AS n FROM email_days WHERE day >= ? AND day <= ?").bind(monthStartDay, day).first<{ n: number }>(),
    ]);
    return [
      { ...base[0], limit: today.limit, used: today.sent, skipped: today.skipped, refused: today.refused, limitHitAt: today.limitHitAt },
      { ...base[1], used: month?.n ?? 0 },
    ];
  } catch (err) {
    return base.map((m) => ({ ...m, used: null, error: (err as Error).message.slice(0, 300) }));
  }
}

let cache: { at: number; report: UsageReport } | null = null;

/** This month's usage against the plan, today's emails against the quota, and storage. Cached for a minute. */
export async function usageReport(env: UsageEnv, { fresh = false } = {}): Promise<UsageReport> {
  const now = Date.now();
  if (!fresh && cache && now - cache.at < CACHE_MS) return cache.report;

  const d = new Date(now);
  const startMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const day = utcDay(startMs);
  const monthStartMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  const t = {
    day,
    yesterday: utcDay(startMs - 86_400_000),
    monthStartDay: utcDay(monthStartMs),
    monthStart: new Date(monthStartMs).toISOString(),
    end: nextReset(now).toISOString(),
  };
  const base = { day, month: day.slice(0, 7), resetsAt: t.end, checkedAt: new Date(now).toISOString() };
  const emails = await emailMeters(env.DB, day, t.monthStartDay);

  const configured = Boolean(env.CF_API_TOKEN && env.CF_ACCOUNT_ID);
  if (!configured) {
    return { ...base, configured, meters: [...emails, ...QUERIES.flatMap((q) => q.meters.map(({ pick: _p, ...m }) => ({ ...m, used: null })))] };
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
  const report = { ...base, configured, meters: [...emails, ...groups.flat()] };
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

/** Which day or month an alert level counts for: daily meters alert once a day, the others once a month. */
const alertPeriod = (m: Meter, r: UsageReport) => (m.period === "day" ? r.day : r.month);

/**
 * Hourly (cron): emails every admin when a meter passes 80%, and again at 95%: once per UTC day for the daily
 * email quota, once per calendar month for the rest. These emails may use the last of the email quota.
 */
export async function checkUsageAndAlert(env: UsageAlertEnv) {
  const report = await usageReport(env, { fresh: true });

  const crossed: Array<{ meter: Meter; level: number }> = [];
  for (const meter of report.meters) {
    const level = levelFor(meter);
    if (!level) continue;
    const res = await env.DB.prepare("INSERT OR IGNORE INTO usage_alerts (day, meter, level, sent_at) VALUES (?, ?, ?, ?)")
      .bind(alertPeriod(meter, report), meter.key, level, report.checkedAt)
      .run();
    if (res.meta.changes === 1) crossed.push({ meter, level });
  }
  if (crossed.length === 0) return;

  const { results: admins } = await env.DB.prepare("SELECT email FROM players WHERE is_admin = 1 AND banned_at IS NULL AND deleted_at IS NULL").all<{ email: string }>();
  const lines = crossed.map(({ meter, level }) => `${meter.label}: ${formatAmount(meter, meter.used!)} of ${formatAmount(meter, meter.limit)} (over ${level}%)`);
  const top = Math.max(...crossed.map((c) => c.level));
  const emailsOnly = crossed.every((c) => c.meter.period === "day");
  const subject = emailsOnly ? `Revolution Game has used ${top}% of today's emails` : `Revolution Game is at ${top}% of a Cloudflare plan amount`;
  const notes: string[] = [];
  if (crossed.some((c) => c.meter.period === "day")) {
    notes.push("The daily email quota resets at 00:00 UTC. When it runs out, no login codes or email alerts can be sent until then; near the end, alert emails stop first to keep room for login codes.");
  }
  if (crossed.some((c) => c.meter.period !== "day")) {
    notes.push("Nothing stops when a monthly or storage amount is used up: Cloudflare bills the extra on the next invoice.");
  }
  const text = `${lines.join("\n")}\n\n${notes.join("\n\n")}\n\nUsage: ${SITE_URL}/admin.html`;
  const html = `<!doctype html><html><body style="font-family:Georgia,serif;color:#222;max-width:32rem">
<p>${lines.map(escape).join("<br>")}</p>${notes.map((n) => `<p>${escape(n)}</p>`).join("")}
<p><a href="${SITE_URL}/admin.html">See usage on the admin page</a>.</p>
</body></html>`;
  const out = await Promise.allSettled(admins.map((a) => sendEmail(env, a.email, subject, text, html, { essential: true })));
  for (const o of out) if (o.status === "rejected") console.error("usage alert failed", String(o.reason));
}

export function formatAmount(m: Pick<Meter, "unit">, n: number) {
  if (m.unit === "bytes") return n >= GB ? `${(n / GB).toFixed(2)} GB` : `${(n / 1024 ** 2).toFixed(1)} MB`;
  if (m.unit === "gb-s") return `${Math.round(n).toLocaleString("en-US")} GB-s`;
  return Math.round(n).toLocaleString("en-US");
}

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
