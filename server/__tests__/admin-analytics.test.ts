import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import express from "express";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { test } from "node:test";
import { db } from "../db";
import { registerAdminRoutes } from "../routes/admin";

test("admin analytics reports preserve fields, date windows, aggregates, and access", { timeout: 30_000 }, async (t) => {
  const schema = `admin_analytics_${process.pid}_${randomUUID().replaceAll("-", "")}`;
  const setupPool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const fixturePool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    options: `-c search_path=${schema} -c timezone=UTC -c statement_timeout=10000`,
    connectionTimeoutMillis: 5000,
  });
  const previousSessionSecret = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = "admin-analytics-public-collector-fixture";

  let schemaCreated = false;
  let server: http.Server | undefined;
  t.after(async () => {
    t.mock.restoreAll();
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server!.close((error) => error ? reject(error) : resolve());
      });
    }
    await fixturePool.end();
    if (schemaCreated) {
      await setupPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    }
    await setupPool.end();
    if (previousSessionSecret === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = previousSessionSecret;
  });

  await setupPool.query(`CREATE SCHEMA "${schema}"`);
  schemaCreated = true;
  const sessionTimeZone = await fixturePool.query(
    "SELECT current_setting('TimeZone') AS timezone",
  );
  assert.equal(sessionTimeZone.rows[0].timezone, "UTC");
  await fixturePool.query(`
    CREATE TABLE users (
      id text PRIMARY KEY,
      first_name text,
      last_name text,
      created_at timestamptz NOT NULL
    );
    CREATE TABLE counting_sessions (
      id serial PRIMARY KEY,
      user_id text NOT NULL,
      deleted_at timestamptz
    );
    CREATE TABLE entries (id serial PRIMARY KEY);
    CREATE TABLE photos (id serial PRIMARY KEY);
    CREATE TABLE ai_usage_logs (
      id serial PRIMARY KEY,
      user_id text,
      feature text NOT NULL,
      model text NOT NULL,
      prompt_tokens integer NOT NULL DEFAULT 0,
      completion_tokens integer NOT NULL DEFAULT 0,
      provider text NOT NULL,
      endpoint text,
      route text,
      status text NOT NULL,
      latency_ms integer,
      retry_count integer NOT NULL DEFAULT 0,
      created_at timestamptz NOT NULL
    );
    CREATE TABLE page_views (
      id serial PRIMARY KEY,
      path text NOT NULL,
      visitor_hash text NOT NULL,
      created_at timestamptz NOT NULL
    );

    INSERT INTO users (id, first_name, last_name, created_at) VALUES
      ('analytics-owner', 'Ada', 'Lovelace', NOW() - INTERVAL '1 day'),
      ('analytics-recent', 'Grace', 'Hopper', NOW() - INTERVAL '6 days'),
      ('analytics-week-outside', 'Week', 'Outside', NOW() - INTERVAL '8 days'),
      ('analytics-month', 'Katherine', 'Johnson', NOW() - INTERVAL '15 days'),
      ('analytics-month-recent', 'Month', 'Recent', NOW() - INTERVAL '29 days'),
      ('analytics-old', 'Older', 'User', NOW() - INTERVAL '31 days');
    INSERT INTO counting_sessions (user_id, deleted_at) VALUES
      ('analytics-owner', NULL),
      ('analytics-recent', NULL),
      ('analytics-month', NOW());
    INSERT INTO entries DEFAULT VALUES;
    INSERT INTO entries DEFAULT VALUES;
    INSERT INTO entries DEFAULT VALUES;
    INSERT INTO photos DEFAULT VALUES;
    INSERT INTO photos DEFAULT VALUES;
    INSERT INTO photos DEFAULT VALUES;
    INSERT INTO photos DEFAULT VALUES;

    INSERT INTO ai_usage_logs
      (user_id, feature, model, prompt_tokens, completion_tokens, provider,
       endpoint, route, status, latency_ms, retry_count, created_at)
    VALUES
      ('analytics-owner', 'scan', 'fixture-model', 10, 20, 'poe',
       '/v1/chat', '/api/scan', 'success', 100, 1,
       CURRENT_DATE - INTERVAL '1 day' + INTERVAL '12 hours'),
      ('analytics-owner', 'helpChat', 'fixture-model', 5, 7, 'poe',
       '/v1/chat', '/api/help-chat', 'success', 200, 0,
       CURRENT_DATE - INTERVAL '1 day' + INTERVAL '12 hours'),
      ('analytics-owner', 'olderWithinWindow', 'fixture-model', 8, 9, 'fixture-old-provider',
       '/v1/chat', '/api/other', 'success', 50, 0,
       CURRENT_DATE - INTERVAL '25 days' + INTERVAL '12 hours'),
      ('missing-user', 'scan', 'fixture-model', 2, 3, 'openai',
       NULL, NULL, 'error', 300, 2,
       CURRENT_DATE - INTERVAL '2 days' + INTERVAL '12 hours'),
      (NULL, 'scan', 'fixture-model', 1, 4, 'openai',
       NULL, NULL, 'error', 400, 3,
       CURRENT_DATE - INTERVAL '3 days' + INTERVAL '12 hours'),
      ('analytics-owner', 'outsideWindow', 'fixture-model', 900, 900, 'old-provider',
       '/old', '/old', 'success', 999, 9,
       CURRENT_DATE - INTERVAL '31 days' + INTERVAL '12 hours');

    INSERT INTO page_views (path, visitor_hash, created_at) VALUES
      ('/stats', 'visitor-one', CURRENT_DATE + INTERVAL '1 hour'),
      ('/stats', 'visitor-two', CURRENT_DATE + INTERVAL '1 hour'),
      ('/stats', 'visitor-one', CURRENT_DATE + INTERVAL '1 hour'),
      ('/help', 'visitor-one', CURRENT_DATE - INTERVAL '1 day' + INTERVAL '12 hours'),
      ('/archive', 'visitor-older-in-window', CURRENT_DATE - INTERVAL '25 days' + INTERVAL '12 hours'),
      ('/outside-window', 'visitor-old', CURRENT_DATE - INTERVAL '31 days' + INTERVAL '12 hours');
  `);

  const isolatedDb = drizzle(fixturePool);
  let reportQueryCount = 0;
  let reportQueryFailure: Error | null = null;
  const executeIsolated = isolatedDb.execute.bind(isolatedDb);
  t.mock.method(db, "execute", ((...args: any[]) => {
    reportQueryCount++;
    if (reportQueryFailure) return Promise.reject(reportQueryFailure);
    return executeIsolated(...args);
  }) as typeof db.execute);

  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    const role = req.get("x-test-role") === "Admin" ? "Admin" : "User";
    // Exercise the registered route's real role check while bypassing the
    // external Clerk authentication boundary with a test-only identity.
    req.guest = true;
    req.user = {
      claims: { sub: role === "Admin" ? "analytics-owner" : "analytics-member" },
      role,
    };
    next();
  });
  registerAdminRoutes(app, {
    purgeOrphanedUploads: async () => {},
    privateDir: "/fixture/private",
    bucketName: "fixture-bucket",
    uploadsDir: "/fixture/uploads",
    toStorageObjectName: (key) => key,
  });
  server = http.createServer(app);
  await new Promise<void>((resolve, reject) => {
    server!.once("error", reject);
    server!.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address() as import("node:net").AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const dayLabels = (await fixturePool.query(`
    SELECT CURRENT_DATE::text AS today,
      (CURRENT_DATE - 1)::text AS yesterday,
      (CURRENT_DATE - 2)::text AS two_days_ago,
      (CURRENT_DATE - 3)::text AS three_days_ago,
      (CURRENT_DATE - 25)::text AS twenty_five_days_ago
  `)).rows[0] as {
    today: string;
    yesterday: string;
    two_days_ago: string;
    three_days_ago: string;
    twenty_five_days_ago: string;
  };

  async function getReport(path: string, role: "Admin" | "User") {
    const response = await fetch(`${baseUrl}${path}`, {
      headers: { "x-test-role": role },
      signal: AbortSignal.timeout(5000),
    });
    return { status: response.status, body: await response.json() as any };
  }

  const summary = await getReport("/api/admin/summary", "Admin");
  assert.equal(summary.status, 200);
  assert.deepEqual(summary.body, {
    totalUsers: 6,
    newUsersWeek: 2,
    newUsersMonth: 5,
    totalSessions: 2,
    totalEntries: 3,
    totalPhotos: 4,
  });
  let queriesAfterAdmin = reportQueryCount;
  const deniedSummary = await getReport("/api/admin/summary", "User");
  assert.equal(deniedSummary.status, 403);
  assert.deepEqual(deniedSummary.body, { message: "Forbidden" });
  assert.equal(reportQueryCount, queriesAfterAdmin, "non-Admin summary requests run no report queries");

  const aiUsage = await getReport("/api/admin/ai-usage", "Admin");
  assert.equal(aiUsage.status, 200);
  assert.deepEqual({
    ...aiUsage.body,
    byFeature: [...aiUsage.body.byFeature].sort((a, b) => a.feature.localeCompare(b.feature)),
    byUser: [...aiUsage.body.byUser].sort((a, b) => a.displayName.localeCompare(b.displayName)),
    byProvider: [...aiUsage.body.byProvider].sort((a, b) =>
      `${a.provider}|${a.route}`.localeCompare(`${b.provider}|${b.route}`)),
  }, {
    totalRequests: 5,
    totalPromptTokens: 26,
    totalCompletionTokens: 43,
    byFeature: [
      { feature: "helpChat", requests: 1, promptTokens: 5, completionTokens: 7 },
      { feature: "olderWithinWindow", requests: 1, promptTokens: 8, completionTokens: 9 },
      { feature: "scan", requests: 3, promptTokens: 13, completionTokens: 27 },
    ],
    byUser: [
      { userId: null, displayName: "Ada Lovelace", requests: 3, tokens: 59 },
      { userId: null, displayName: "missing-user", requests: 1, tokens: 5 },
      { userId: null, displayName: "Unknown", requests: 1, tokens: 5 },
    ].sort((a, b) => a.displayName.localeCompare(b.displayName)),
    dailyTrend: [
      { date: dayLabels.twenty_five_days_ago, requests: 1 },
      { date: dayLabels.three_days_ago, requests: 1 },
      { date: dayLabels.two_days_ago, requests: 1 },
      { date: dayLabels.yesterday, requests: 2 },
    ].sort((a, b) => a.date.localeCompare(b.date)),
    byProvider: [
      {
        provider: "openai", endpoint: null, route: null, status: "error",
        requests: 2, promptTokens: 3, completionTokens: 7, averageLatencyMs: 350, retries: 5,
      },
      {
        provider: "poe", endpoint: "/v1/chat", route: "/api/scan", status: "success",
        requests: 1, promptTokens: 10, completionTokens: 20, averageLatencyMs: 100, retries: 1,
      },
      {
        provider: "poe", endpoint: "/v1/chat", route: "/api/help-chat", status: "success",
        requests: 1, promptTokens: 5, completionTokens: 7, averageLatencyMs: 200, retries: 0,
      },
      {
        provider: "fixture-old-provider", endpoint: "/v1/chat", route: "/api/other", status: "success",
        requests: 1, promptTokens: 8, completionTokens: 9, averageLatencyMs: 50, retries: 0,
      },
    ].sort((a, b) => `${a.provider}|${a.route}`.localeCompare(`${b.provider}|${b.route}`)),
  });

  await fixturePool.query(`
    INSERT INTO ai_usage_logs
      (user_id, feature, model, prompt_tokens, completion_tokens, provider,
       endpoint, route, status, latency_ms, retry_count, created_at)
    SELECT 'limit-user-' || n, 'limitFixture', 'fixture-model', 1, 1, 'fixture',
      NULL, NULL, 'success', 1, 0,
      CURRENT_DATE - INTERVAL '1 day' + INTERVAL '12 hours'
    FROM generate_series(1, 22) AS n
  `);
  const aiUsageManyUsers = await getReport("/api/admin/ai-usage", "Admin");
  assert.equal(aiUsageManyUsers.status, 200);
  assert.equal(aiUsageManyUsers.body.byUser.length, 20, "AI usage report keeps its top-20 user limit");
  assert.deepEqual(aiUsageManyUsers.body.byUser[0], {
    userId: null, displayName: "Ada Lovelace", requests: 3, tokens: 59,
  });
  queriesAfterAdmin = reportQueryCount;
  const deniedAiUsage = await getReport("/api/admin/ai-usage", "User");
  assert.equal(deniedAiUsage.status, 403);
  assert.deepEqual(deniedAiUsage.body, { message: "Forbidden" });
  assert.equal(reportQueryCount, queriesAfterAdmin, "non-Admin AI usage requests run no report queries");

  const pageViews = await getReport("/api/admin/page-views", "Admin");
  assert.equal(pageViews.status, 200);
  assert.deepEqual({
    ...pageViews.body,
    byPath: [...pageViews.body.byPath].sort((a, b) => a.path.localeCompare(b.path)),
  }, {
    totalViews: 5,
    uniqueVisitorsToday: 2,
    byPath: [
      { path: "/archive", views: 1 },
      { path: "/stats", views: 3 },
      { path: "/help", views: 1 },
    ].sort((a, b) => a.path.localeCompare(b.path)),
    dailyTrend: [
      { date: dayLabels.twenty_five_days_ago, views: 1 },
      { date: dayLabels.yesterday, views: 1 },
      { date: dayLabels.today, views: 3 },
    ].sort((a, b) => a.date.localeCompare(b.date)),
  });

  await fixturePool.query(`
    INSERT INTO page_views (path, visitor_hash, created_at)
    SELECT '/popular-' || n, 'popular-visitor-' || n,
      CURRENT_DATE + INTERVAL '1 hour'
    FROM generate_series(1, 16) AS n
  `);
  const pageViewsManyPaths = await getReport("/api/admin/page-views", "Admin");
  assert.equal(pageViewsManyPaths.status, 200);
  assert.equal(pageViewsManyPaths.body.totalViews, 21);
  assert.equal(pageViewsManyPaths.body.uniqueVisitorsToday, 18);
  assert.equal(pageViewsManyPaths.body.byPath.length, 15, "page-view report keeps its top-15 path limit");
  assert.deepEqual(pageViewsManyPaths.body.byPath[0], { path: "/stats", views: 3 });

  await fixturePool.query("TRUNCATE TABLE page_views");
  await fixturePool.query(`
    INSERT INTO page_views (path, visitor_hash, created_at) VALUES
      ('/midnight-boundary', 'visitor-midnight', CURRENT_DATE::timestamptz - INTERVAL '1 microsecond'),
      ('/midnight-boundary', 'visitor-midnight', CURRENT_DATE::timestamptz),
      ('/midnight-boundary', 'visitor-midnight', CURRENT_DATE::timestamptz + INTERVAL '1 hour')
  `);
  const pageViewsAtMidnight = await getReport("/api/admin/page-views", "Admin");
  assert.equal(pageViewsAtMidnight.status, 200);
  assert.deepEqual(pageViewsAtMidnight.body, {
    totalViews: 3,
    uniqueVisitorsToday: 1,
    byPath: [{ path: "/midnight-boundary", views: 3 }],
    dailyTrend: [
      { date: dayLabels.yesterday, views: 1 },
      { date: dayLabels.today, views: 2 },
    ],
  });

  queriesAfterAdmin = reportQueryCount;
  const deniedPageViews = await getReport("/api/admin/page-views", "User");
  assert.equal(deniedPageViews.status, 403);
  assert.deepEqual(deniedPageViews.body, { message: "Forbidden" });
  assert.equal(reportQueryCount, queriesAfterAdmin, "non-Admin page-view requests run no report queries");

  const publicPageView = await fetch(`${baseUrl}/api/track/pageview`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-test-role": "User" },
    body: JSON.stringify({ path: "/help" }),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(publicPageView.status, 200);
  assert.deepEqual(await publicPageView.json(), { ok: true });

  const sqlText = "SELECT secret_column FROM private_analytics_credentials WHERE secret_value = 'do-not-return'";
  const failedReports = [
    {
      path: "/api/admin/summary",
      privateSentinel: "PRIVATE_SUMMARY_DB_SENTINEL",
    },
    {
      path: "/api/admin/ai-usage",
      privateSentinel: "PRIVATE_AI_USAGE_DB_SENTINEL",
    },
    {
      path: "/api/admin/page-views",
      privateSentinel: "PRIVATE_PAGE_VIEWS_DB_SENTINEL",
    },
  ];
  try {
    for (const { path, privateSentinel } of failedReports) {
      reportQueryFailure = new Error(`${privateSentinel}: ${sqlText}`);
      const failedReport = await getReport(path, "Admin");
      const responseBody = JSON.stringify(failedReport.body);
      assert.equal(failedReport.status, 500, `${path} returns HTTP 500 after a database failure`);
      assert.deepEqual(failedReport.body, { message: "Internal error" }, `${path} keeps its generic response`);
      assert.equal(responseBody.includes(privateSentinel), false, `${path} does not expose the private error`);
      assert.equal(responseBody.includes(sqlText), false, `${path} does not expose SQL text`);
    }
  } finally {
    reportQueryFailure = null;
  }
});
