import test from "node:test";
import assert from "node:assert/strict";
import { HELP_ARTICLES, HELP_CONTENT_VERSION, HELP_SOURCE_TEXT } from "@shared/help-content";
import { ownerOnly } from "../replit_integrations/auth/routes";
import { findHardcodedPortReferences } from "../../scripts/port-reference-scan.mjs";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { createPageViewHandler, coarsePagePath, type PageViewRecord } from "../pageview-tracking";

function collector(options: Partial<Parameters<typeof createPageViewHandler>[0]> = {}) {
  const records: PageViewRecord[] = [];
  const handler = createPageViewHandler({
    secret: () => "fixture-only-server-key",
    now: () => Date.UTC(2026, 9, 24, 12),
    write: async (record) => { records.push(record); },
    ...options,
  });
  return {
    records,
    send(path: unknown, ip: string | undefined = "192.0.2.1") {
      let body: unknown;
      let status = 200;
      let replies = 0;
      handler({ body: { path }, ip, headers: { "x-forwarded-for": "attacker-controlled" } } as any, {
        status(code: number) { status = code; return this; },
        json(value: unknown) { body = value; replies++; return this; },
      } as any, () => { throw new Error("unexpected next"); });
      assert.equal(replies, 1, "telemetry must respond synchronously without awaiting its sink");
      return { status, body };
    },
  };
}

test("page-view persistence receives only coarse labels, not sensitive URL content", () => {
  for (const [input, expected] of [
    ["/?access_token=secret#private", "/"],
    ["/settings/?email=private@example.test", "/settings"],
    ["/session/private-session-id?token=secret", "/session/:id"],
    ["/join/private-invite#secret", "/join/:token"],
    ["/sign-in/factor-one?ticket=secret", "/sign-in"],
    ["/sign-up/verify-email-address", "/sign-up"],
    ["/search/private@example.test", "/other"],
    ["/%73ecret%3Ftoken=private", "/other"],
    ["/help", "/help"], ["/stats", "/stats"],
  ]) {
    const c = collector();
    assert.deepEqual(c.send(input), { status: 200, body: { ok: true } });
    assert.equal(c.records[0].path, expected);
    assert.deepEqual(Object.keys(c.records[0]).sort(), ["path", "visitorHash"]);
    assert.doesNotMatch(JSON.stringify(c.records), /secret|private|192\.0\.2\.1|fixture-only/);
  }
});

test("page-view malformed paths never reach the sink", () => {
  for (const input of [null, undefined, {}, 12, "", "https://example.test/help",
    "//example.test/help", "/bad\\path", "/help\n", "/" + "a".repeat(500)]) {
    assert.equal(coarsePagePath(input), null);
    const c = collector();
    assert.deepEqual(c.send(input), { status: 400, body: { ok: false } });
    assert.equal(c.records.length, 0);
  }
});

test("visitor IDs are domain-separated HMACs using the server key and daily scope", () => {
  const c = collector();
  c.send("/help");
  assert.equal(c.records[0].visitorHash, createHmac("sha256", "fixture-only-server-key")
    .update("master-reel-counter:pageview:v1\0" + "2026-10-24\0" + "192.0.2.1").digest("hex"));
  for (const options of [
    { secret: () => "different-fixture-key" },
    { now: () => Date.UTC(2026, 9, 25, 12) },
  ]) {
    const other = collector(options); other.send("/help");
    assert.notEqual(other.records[0].visitorHash, c.records[0].visitorHash);
  }
  c.send("/help", "192.0.2.2");
  assert.notEqual(c.records[1].visitorHash, c.records[0].visitorHash);
});

test("missing or unreadable secret and missing IP fail closed without persistence", () => {
  for (const secret of [() => undefined, () => "", () => "  ", () => { throw new Error("private config"); }]) {
    const c = collector({ secret });
    assert.deepEqual(c.send("/help"), { status: 200, body: { ok: false } });
    assert.equal(c.records.length, 0);
  }
  const c = collector();
  assert.deepEqual(c.send("/help", ""), { status: 200, body: { ok: false } });
  assert.equal(c.records.length, 0);
});

test("dedupe uses minimized routes and preserves the 30-second window", () => {
  let time = 0;
  const c = collector({ now: () => time });
  c.send("/session/a?secret=one");
  time = 29_999;
  assert.deepEqual(c.send("/session/b?secret=two").body, { ok: true, deduplicated: true });
  assert.equal(c.records.length, 1);
  time = 30_000;
  c.send("/session/b");
  assert.equal(c.records.length, 2);
  c.send("/help");
  assert.equal(c.records.length, 3);
});

test("stalled, rejecting and synchronously failing sinks cannot block the response", async () => {
  const hanging = collector({ write: () => new Promise(() => {}) });
  assert.deepEqual(hanging.send("/help").body, { ok: true });
  const rejected = collector({ write: () => Promise.reject(new Error("private storage error")) });
  assert.deepEqual(rejected.send("/help").body, { ok: true });
  const thrown = collector({ write: () => { throw new Error("private storage error"); } });
  assert.deepEqual(thrown.send("/help").body, { ok: false });
  await new Promise((resolve) => setImmediate(resolve));
});

test("installed public collector keeps the limiter and parameterized adapter around the tested handler", () => {
  const source = readFileSync(new URL("../routes/admin.ts", import.meta.url), "utf8");
  assert.match(source, /app\.post\("\/api\/track\/pageview", pageviewRateLimiter, createPageViewHandler\(\{/);
  assert.match(source, /secret: \(\) => process\.env\.SESSION_SECRET/);
  assert.match(source, /VALUES \(\$\{pagePath\}, \$\{visitorHash\}, NOW\(\)\)/);
  assert.doesNotMatch(source, /pv-salt|update\(ip \+ salt\)/);

  const coordinator = readFileSync(new URL("../routes.ts", import.meta.url), "utf8");
  assert.match(coordinator, /registerAdminRoutes\(app,/);
  assert.match(coordinator, /registerAdminAiRoutes\(app\)/);
  assert.match(coordinator, /registerHelpChatRoute\(app\)/);
  assert.doesNotMatch(coordinator, /app\.(?:get|post|patch|delete)\(["']\/api\/(?:admin\/|help-chat|track\/pageview)/);
});

test("admin cleanup and diagnostic routes stay in the extracted, mounted route module", () => {
  const adminRoutes = readFileSync(new URL("../routes/admin.ts", import.meta.url), "utf8");
  const coordinator = readFileSync(new URL("../routes.ts", import.meta.url), "utf8");
  for (const [method, path] of [
    ["post", "/api/admin/purge-orphaned-uploads"],
    ["post", "/api/admin/sweep-legacy-orphans"],
    ["get", "/api/admin/orphaned-photo-rows"],
    ["delete", "/api/admin/orphaned-photo-rows"],
    ["get", "/api/admin/crashes"],
    ["delete", "/api/admin/crashes"],
    ["delete", "/api/admin/stalled-intents/:userId"],
    ["get", "/api/admin/integrity-checks"],
    ["post", "/api/admin/integrity-fix/:checkId"],
    ["get", "/api/admin/pdf-jobs"],
    ["delete", "/api/admin/pdf-jobs/:jobId"],
  ]) {
    assert.ok(
      adminRoutes.includes(`app.${method}("${path}", isAuthenticated,`),
      `${method.toUpperCase()} ${path} must remain registered in the extracted admin module`,
    );
  }
  assert.match(coordinator, /registerAdminRoutes\(app,/);
  assert.doesNotMatch(coordinator, /app\.(?:get|post|patch|delete)\(["']\/api\/admin\/(?:purge-orphaned-uploads|sweep-legacy-orphans|orphaned-photo-rows|crashes|stalled-intents|integrity-checks|integrity-fix|pdf-jobs)/);
});

test("support help is versioned and app-only", () => {
  assert.ok(HELP_CONTENT_VERSION > 0);
  assert.ok(HELP_ARTICLES.length >= 12);
  assert.match(HELP_SOURCE_TEXT, /Dashboard/);
  assert.ok(HELP_ARTICLES.every((article) =>
    article.id && article.body && article.keywords.length > 0 && article.guideSectionId,
  ));

  const articleIds = HELP_ARTICLES.map((article) => article.id);
  assert.equal(new Set(articleIds).size, articleIds.length, "help article IDs must be unique");
  const requiredTopics = [
    "dashboard-trash",
    "dashboard-bulk-actions",
    "summary-stats",
    "comments",
    "activity-log",
    "label-scanning",
    "inventory-comparison",
    "exports",
    "mobile-flow",
  ];
  for (const id of requiredTopics) {
    assert.ok(HELP_ARTICLES.some((article) => article.id === id), `missing searchable article: ${id}`);
  }
  for (const topic of [
    "trash", "bulk actions", "summary stats", "comments", "activity log",
    "label scanning", "inventory comparison", "exports", "mobile flow", "offline",
  ]) {
    assert.ok(
      HELP_ARTICLES.some((article) =>
        [article.title, article.summary, article.body, ...article.keywords]
          .join(" ").toLowerCase().includes(topic),
      ),
      `search and approved help source must cover ${topic}`,
    );
  }

  const inventoryArticle = HELP_ARTICLES.find((article) => article.id === "inventory-comparison");
  assert.ok(inventoryArticle);
  assert.match(inventoryArticle.body, /\.xlsx, \.ods, \.csv, \.tsv, or \.txt/);
  assert.match(inventoryArticle.body, /Catalog and Vendor/);
  assert.match(inventoryArticle.body, /Stock or Footage/);
  assert.match(inventoryArticle.body, /Reel Count is optional/);
  assert.match(HELP_SOURCE_TEXT, /first sheet is parsed locally and is not saved/);
  assert.match(HELP_SOURCE_TEXT, /PDF or Excel/);
  assert.doesNotMatch(HELP_SOURCE_TEXT, /PDF or CSV|pie graphs?|pie charts?/i);

  const guideSource = readFileSync(new URL("../../client/src/components/HelpMenu.tsx", import.meta.url), "utf8");
  for (const article of HELP_ARTICLES) {
    assert.ok(
      guideSource.includes(`id="${article.guideSectionId}"`),
      `${article.id} must link to a detailed Help section`,
    );
  }
  assert.match(guideSource, /Role Comparison uses horizontal bars/);
  assert.match(guideSource, /Choose PDF or Excel as your preferred format/);
  assert.doesNotMatch(guideSource, /PDF or CSV|pie graphs?|pie charts?|I know about all features/i);

  const routesSource = readFileSync(new URL("../routes/help-chat.ts", import.meta.url), "utf8");
  assert.match(
    routesSource,
    /Approved current help source \(use only this source for product facts\):\\n\$\{HELP_SOURCE_TEXT\}/,
  );
  assert.match(routesSource, /If the answer is not in the approved source, say that you do not know/);
  const promptStart = routesSource.indexOf("const HELP_SYSTEM_PROMPT =");
  const promptEnd = routesSource.indexOf("\n\nexport function registerHelpChatRoute", promptStart);
  assert.ok(promptStart >= 0 && promptEnd > promptStart, "Help AI prompt should be present before its route");
  const helpSystemPrompt = routesSource.slice(promptStart, promptEnd);
  assert.match(helpSystemPrompt, /approved current help source appended/);
  assert.doesNotMatch(helpSystemPrompt, /CSV|pie graphs?/i);
});

test("owner boundary denies missing and non-owner identities without disclosure", () => {
  const responses: Array<{ statusCode: number; body: unknown }> = [];
  const response = () => {
    const result = {
      statusCode: 200,
      status(code: number) { result.statusCode = code; return result; },
      json(body: unknown) { responses.push({ statusCode: result.statusCode, body }); return result; },
    };
    return result;
  };
  const next = () => { throw new Error("unauthorized request reached handler"); };

  ownerOnly({ user: undefined } as any, response() as any, next);
  ownerOnly({ user: { claims: { sub: "member" }, isOwner: false } } as any, response() as any, next);
  assert.equal(responses.length, 2);
  assert.deepEqual(responses.map((entry) => entry.statusCode), [403, 403]);
  assert.deepEqual(responses[0].body, { message: "Forbidden" });
  assert.deepEqual(responses[1].body, { message: "Forbidden" });
});

test("port scanner rejects fixed service fixtures but allows canonical allocation", () => {
  assert.deepEqual(
    findHardcodedPortReferences(
      "app.listen(5000); app.listen('5001'); fetch('http://0.0.0.0:5002/api/healthz')",
    ),
    ["listen(5000", "listen('5001'", "0.0.0.0:5002"],
  );
  assert.deepEqual(
    findHardcodedPortReferences(
      "app.listen(Number(process.env.PORT)); app.listen(0); fetch(`http://localhost:${port}`)",
    ),
    [],
  );
});