// Usage (INFRASTRUCTURE.md → Usage and limits): the friendly 503 if a free-plan daily limit is ever reached,
// the admin usage panel's API (Workers Paid monthly amounts, emails today), the hourly 80% / 95% email,
// and the daily email quota: counting, holding back alerts, and the refusal.
import { test } from "node:test";
import assert from "node:assert/strict";
import { build, fakeD1, fakeWorld } from "./support/fakes.mjs";

const { isLimitError, limitResponse, nextReset } = await build("limits.js");
const { usageReport, checkUsageAndAlert, levelFor } = await build("usage.js");
const { sendEmail, EmailError } = await build("email.js");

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
  assert.ok(r.meters.length >= 7 && r.meters.filter((m) => !m.key.startsWith("emails")).every((m) => m.used === null));
  assert.equal(r.meters.find((m) => m.key === "emailsToday").used, 0, "email counts work without a token");

  w.env.CF_API_TOKEN = "tok";
  w.env.CF_ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
  const calls = [];
  globalThis.fetch = fakeAnalytics({ requests: 1234, rowsRead: 50_000, rowsWritten: 42_000_000 }, calls);
  [status, r] = await w.call("Kaye", "GET", "/api/admin/usage?fresh=1");
  assert.equal(status, 200);
  assert.equal(r.configured, true);
  assert.equal(r.day, "2026-12-01");
  assert.equal(r.month, "2026-12");
  assert.equal(r.resetsAt, "2026-12-02T00:00:00.000Z");
  const by = Object.fromEntries(r.meters.map((m) => [m.key, m]));
  assert.equal(by.workerRequests.used, 1234);
  assert.equal(by.d1RowsRead.used, 50_000);
  assert.equal(by.d1RowsWritten.used, 42_000_000);
  assert.ok(by.workerRequests.period === "month" && by.workerRequests.limit === 10_000_000, "Workers Paid: 10 million a month");
  assert.ok(by.d1RowsWritten.limit === 50_000_000 && by.d1RowsRead.limit === 25_000_000_000 && by.doRequests.limit === 1_000_000 && by.doDuration.limit === 400_000);
  assert.ok(by.emailsToday.limit === 200 && by.emailsMonth.limit === 3_000);
  assert.ok(calls.some((c) => c.query.includes('datetime_geq: "2026-12-01T00:00:00.000Z"')), "monthly figures from the 1st");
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

  globalThis.fetch = fakeAnalytics({ requests: 100, rowsWritten: 10_000_000 });
  await checkUsageAndAlert(env);
  assert.equal(sent.length, 0, "nothing near a limit");

  globalThis.fetch = fakeAnalytics({ requests: 100, rowsWritten: 42_000_000 });
  await checkUsageAndAlert(env);
  assert.deepEqual(sent.map((m) => m.to).sort(), ["kaye@example.com", "mark@example.com"], "every admin, nobody else");
  assert.match(sent[0].subject, /80%/);
  assert.match(sent[0].text, /Database rows written: 42,000,000 of 50,000,000/);
  assert.match(sent[0].text, /bills the extra/);

  await checkUsageAndAlert(env);
  assert.equal(sent.length, 2, "not again the same month at the same level");

  globalThis.fetch = fakeAnalytics({ requests: 100, rowsWritten: 48_000_000 });
  await checkUsageAndAlert(env);
  assert.equal(sent.length, 4);
  assert.match(sent[2].subject, /95%/);

  // Not configured: Cloudflare figures aren't checked (emails still are, and are low here).
  sent.length = 0;
  await checkUsageAndAlert({ ...env, CF_API_TOKEN: undefined });
  assert.equal(sent.length, 0);
  const r = await usageReport({}, { fresh: true });
  assert.equal(r.configured, false);
});

test("the daily cron clears old usage alerts; the hourly one checks usage", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  w.sql.prepare("INSERT INTO usage_alerts (day, meter, level, sent_at) VALUES ('2000-01-01', 'x', 80, 'x'), (date('now'), 'y', 80, 'x'), ('2000-01', 'z', 80, 'x'), (strftime('%Y-%m', 'now'), 'm', 80, 'x')").run();
  w.sql.prepare("INSERT INTO email_days (day, sent) VALUES ('2000-01-01', 5), (date('now'), 3)").run();
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  await w.worker.scheduled({ cron: "17 11 * * *" }, w.env, ctx);
  await Promise.all(pending.splice(0));
  assert.deepEqual(w.sql.prepare("SELECT meter FROM usage_alerts ORDER BY meter").all().map((r) => r.meter), ["m", "y"], "old daily and monthly records go");
  assert.equal(w.sql.prepare("SELECT COUNT(*) n FROM email_days").get().n, 1, "old email counts go");
  // Hourly without a token: runs and does nothing.
  await w.worker.scheduled({ cron: "41 * * * *" }, w.env, ctx);
  await Promise.all(pending.splice(0));
});

test("emails: counted per day, alerts held back near the limit, the quota refusal reported", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  const kaye = await w.player("Kaye", { is_admin: 1 });
  const { sql, env } = w;
  sql.prepare("INSERT INTO settings (key, value) VALUES ('email_daily_limit', '10')").run();
  const day = () => sql.prepare("SELECT * FROM email_days").get() ?? {};
  w.emails.length = 0;

  for (let i = 0; i < 8; i++) assert.equal(await sendEmail(env, "a@x.com", "Alert", "t", "h"), true);
  assert.equal(day().sent, 8, "each email counted");
  assert.equal(await sendEmail(env, "a@x.com", "Turn alert", "t", "h"), true);
  assert.equal(await sendEmail(env, "a@x.com", "Turn alert", "t", "h"), false, "alerts stop at 90% (9 of 10)");
  assert.equal(day().skipped, 1);
  assert.equal(await sendEmail(env, "a@x.com", "Code", "t", "h", { essential: true }), true, "login codes may use the rest");
  assert.equal(w.emails.length, 10);

  // Cloudflare refuses for the quota: recorded once, admins told in-app, the error says so.
  const realSend = env.EMAIL.send;
  env.EMAIL.send = async () => { throw Object.assign(new Error("Daily limit exceeded"), { code: "E_DAILY_LIMIT_EXCEEDED" }); };
  await assert.rejects(sendEmail(env, "a@x.com", "Code", "t", "h", { essential: true }), (e) => e instanceof EmailError && e.dailyLimit);
  await assert.rejects(sendEmail(env, "b@x.com", "Code", "t", "h", { essential: true }));
  assert.ok(day().limit_hit_at && day().refused === 2);
  const notes = sql.prepare("SELECT m.body FROM chat_messages m JOIN chat_channels c ON c.id = m.channel_id WHERE c.kind = 'system' AND c.owner_id = ?").all(kaye).map((r) => r.body);
  assert.equal(notes.filter((b) => /Email limit reached/.test(b)).length, 1, "admins told once");

  // A login code at the limit: a clear 503.
  const [status, body] = await w.call(null, "POST", "/api/auth/login", { email: "kaye@example.com" });
  assert.equal(status, 503);
  assert.match(body.error, /as many emails as we can today.*midnight UTC/);
  env.EMAIL.send = realSend;

  // The admin page shows it.
  const [, r] = await w.call("Kaye", "GET", "/api/admin/usage?fresh=1");
  const today = r.meters.find((m) => m.key === "emailsToday");
  assert.ok(today.used === 10 && today.limit === 10 && today.skipped === 1 && today.refused === 3 && today.limitHitAt);
});

test("admin email settings, and the new sign-up email", async (t) => {
  const w = await fakeWorld();
  t.after(w.restore);
  await w.player("Kaye", { is_admin: 1 });
  let [status, r] = await w.call("Kaye", "GET", "/api/admin/settings");
  assert.ok(r.emailDailyLimit === 200 && r.signupAlertEmail === "", "defaults");
  [status, r] = await w.call("Kaye", "POST", "/api/admin/settings", { emailDailyLimit: 0 });
  assert.equal(status, 400);
  [status, r] = await w.call("Kaye", "POST", "/api/admin/settings", { signupAlertEmail: "not an email" });
  assert.equal(status, 400);
  [status, r] = await w.call("Kaye", "POST", "/api/admin/settings", { emailDailyLimit: 300, signupAlertEmail: " Lead@Example.com , other@example.com" });
  assert.ok(status === 200 && r.emailDailyLimit === 300 && r.signupAlertEmail === "lead@example.com, other@example.com" && r.activeMinutes === 15, "only the fields sent change");

  w.emails.length = 0;
  await w.call(null, "POST", "/api/auth/signup", { name: "Newbie", email: "newbie@example.com" });
  const code = w.emails.at(-1).subject.match(/(\d{6})/)[1];
  [status] = await w.call(null, "POST", "/api/auth/verify", { email: "newbie@example.com", code });
  assert.equal(status, 200);
  const alerts = w.emails.filter((m) => /New Revolution Game player: Newbie/.test(m.subject));
  assert.deepEqual(alerts.map((m) => m.to).sort(), ["lead@example.com", "other@example.com"]);
  assert.match(alerts[0].text, /There are now 2 players/);
  assert.ok(!alerts[0].text.includes("newbie@example.com"), "the new player's email isn't in it");
});
