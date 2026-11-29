// Cloudflare free-plan limits (INFRASTRUCTURE.md → Daily limits): the friendly 503 when a
// daily limit is reached, the admin usage panel's API, and the hourly 80% / 95% email.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build, fakeD1, fakeWorld } from "./support/fakes.mjs";

const { isLimitError, limitResponse, nextReset } = await build("limits.js");
const { usageReport, checkUsageAndAlert, levelFor } = await build("usage.js");

const D1_READ_LIMIT = "D1_ERROR: Your account has exceeded D1's free tier daily row read limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.";

/** A fake GraphQL Analytics API answering each dataset from `figures`. */
function fakeAnalytics(figures, calls = []) {
  return async (url, init) => {
    assert.equal(String(url), "https://api.cloudflare.com/client/v4/graphql");
    const { query } = JSON.parse(init.body);
    calls.push({ query, auth: init.headers.authorization });
    const acct = {};
    if (query.includes("workersInvocationsAdaptive")) acct.workersInvocationsAdaptive = [{ sum: { requests: figures.requests ?? 0 } }];
    if (query.includes("d1AnalyticsAdaptiveGroups"))
      acct.d1AnalyticsAdaptiveGroups = [{ sum: { rowsRead: figures.rowsRead ?? 0, rowsWritten: figures.rowsWritten ?? 0 } }];
    if (query.includes("durableObjectsInvocationsAdaptiveGroups")) acct.durableObjectsInvocationsAdaptiveGroups = [{ sum: { requests: 10 } }];
    if (query.includes("durableObjectsPeriodicGroups"))
      return Response.json({ data: null, errors: [{ message: "unknown field duration" }] });
    if (query.includes("d1StorageAdaptiveGroups"))
      acct.d1StorageAdaptiveGroups = [
        { max: { databaseSizeBytes: 100 }, dimensions: { databaseId: "a", date: "2026-11-30" } },
        { max: { databaseSizeBytes: 150 }, dimensions: { databaseId: "a", date: "2026-12-01" } },
        { max: { databaseSizeBytes: 50 }, dimensions: { databaseId: "b", date: "2026-12-01" } },
      ];
    if (query.includes("durableObjectsStorageGroups")) acct.durableObjectsStorageGroups = [{ max: { storedBytes: 4096 }, dimensions: { date: "2026-12-01" } }];
    return Response.json({ data: { viewer: { accounts: [acct] } }, errors: null });
  };
}

test("limit errors are recognised and answered with a 503 saying when the site is back", async () => {
  assert.ok(isLimitError(new Error(D1_READ_LIMIT)));
  assert.ok(isLimitError(new Error("Your account has exceeded D1's free tier daily row write limit.")));
  assert.ok(!isLimitError(new Error("UNIQUE constraint failed: players.name")));
  const now = Date.parse("2026-12-01T21:30:00Z");
  assert.equal(nextReset(now).toISOString(), "2026-12-02T00:00:00.000Z");
  const res = limitResponse(now);
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("retry-after"), String(2.5 * 3600));
  const body = await res.json();
  assert.ok(body.dailyLimit && body.resetsAt === "2026-12-02T00:00:00.000Z" && /Nothing is lost/.test(body.error));
});

test("API answers 503 dailyLimit when D1 is over its daily limit", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  await w.player("Kaye");
  const realPrepare = w.env.DB.prepare;
  const failing = { bind() { return this; }, first: async () => { throw new Error(D1_READ_LIMIT); }, all: async () => { throw new Error(D1_READ_LIMIT); }, run: async () => { throw new Error(D1_READ_LIMIT); } };
  w.env.DB.prepare = () => failing;
  for (const path of ["/api/me", "/api/games", "/api/chat/channels", "/api/stats/dice"]) {
    const [status, body] = await w.call("Kaye", "GET", path);
    assert.equal(status, 503, path);
    assert.ok(body.dailyLimit, path);
  }
  const [, health] = await w.call(null, "GET", "/api/health");
  assert.equal(health.d1, "daily limit reached");
  w.env.DB.prepare = realPrepare;
  const [status] = await w.call("Kaye", "GET", "/api/me");
  assert.equal(status, 200, "back to normal once D1 answers again");
});

test("admin usage panel API", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  await w.player("Kaye", { is_admin: 1 });
  await w.player("Mark");

  let [status] = await w.call("Mark", "GET", "/api/admin/usage");
  assert.equal(status, 403, "admins only");

  let [, r] = await w.call("Kaye", "GET", "/api/admin/usage?fresh=1");
  assert.equal(r.configured, false, "no token yet");
  assert.ok(r.meters.length >= 5 && r.meters.every((m) => m.used === null));

  w.env.CF_API_TOKEN = "tok";
  w.env.CF_ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
  const calls = [];
  globalThis.fetch = fakeAnalytics({ requests: 1234, rowsRead: 50_000, rowsWritten: 85_000 }, calls);
  [status, r] = await w.call("Kaye", "GET", "/api/admin/usage?fresh=1");
  assert.equal(status, 200);
  assert.equal(r.configured, true);
  assert.equal(r.day, "2026-12-01");
  assert.equal(r.resetsAt, "2026-12-02T00:00:00.000Z");
  const by = Object.fromEntries(r.meters.map((m) => [m.key, m]));
  assert.equal(by.workerRequests.used, 1234);
  assert.equal(by.d1RowsRead.used, 50_000);
  assert.equal(by.d1RowsWritten.used, 85_000);
  assert.equal(by.d1Storage.used, 200, "latest size of each database, added up");
  assert.equal(by.doStorage.used, 4096);
  assert.equal(by.doDuration.used, null, "a dataset that fails only blanks its own figure");
  assert.match(by.doDuration.error, /unknown field/);
  assert.ok(calls.every((c) => c.auth === "Bearer tok"));
  assert.ok(calls.some((c) => c.query.includes('accountTag: "0123456789abcdef0123456789abcdef"')));
  assert.equal(levelFor(by.d1RowsWritten), 80);
  assert.equal(levelFor(by.d1RowsRead), 0);
});

test("hourly check emails the admins once at 80% and again at 95%", async (t) => {
  const { DB, sql } = fakeD1();
  const sent = [];
  const env = { DB, EMAIL: { send: async (m) => { sent.push(m); } }, CF_API_TOKEN: "tok", CF_ACCOUNT_ID: "abc123" };
  sql.prepare("INSERT INTO players (name, email, is_admin) VALUES ('Kaye', 'kaye@example.com', 1), ('Mark', 'mark@example.com', 1), ('Pat', 'pat@example.com', 0)").run();
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  globalThis.fetch = fakeAnalytics({ requests: 100, rowsWritten: 10_000 });
  await checkUsageAndAlert(env);
  assert.equal(sent.length, 0, "nothing near a limit");

  globalThis.fetch = fakeAnalytics({ requests: 100, rowsWritten: 85_000 });
  await checkUsageAndAlert(env);
  assert.deepEqual(sent.map((m) => m.to).sort(), ["kaye@example.com", "mark@example.com"], "every admin, nobody else");
  assert.match(sent[0].subject, /80%/);
  assert.match(sent[0].text, /Database rows written: 85,000 of 100,000/);

  await checkUsageAndAlert(env);
  assert.equal(sent.length, 2, "not again the same day at the same level");

  globalThis.fetch = fakeAnalytics({ requests: 100, rowsWritten: 96_000 });
  await checkUsageAndAlert(env);
  assert.equal(sent.length, 4);
  assert.match(sent[2].subject, /95%/);

  // Not configured: does nothing.
  sent.length = 0;
  await checkUsageAndAlert({ ...env, CF_API_TOKEN: undefined });
  assert.equal(sent.length, 0);
  const r = await usageReport({}, { fresh: true });
  assert.equal(r.configured, false);
});

test("the daily cron clears old usage alerts; the hourly one checks usage", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  w.sql.prepare("INSERT INTO usage_alerts (day, meter, level, sent_at) VALUES ('2000-01-01', 'x', 80, 'x'), (date('now'), 'y', 80, 'x')").run();
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  await w.worker.scheduled({ cron: "17 11 * * *" }, w.env, ctx);
  await Promise.all(pending.splice(0));
  assert.deepEqual(w.sql.prepare("SELECT meter FROM usage_alerts").all().map((r) => r.meter), ["y"]);
  // Hourly without a token: runs and does nothing.
  await w.worker.scheduled({ cron: "41 * * * *" }, w.env, ctx);
  await Promise.all(pending.splice(0));
});
