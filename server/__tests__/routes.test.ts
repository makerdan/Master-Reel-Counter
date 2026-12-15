import 
{
 test, describe, before, after, beforeEach, afterEach
}
 from "node:test"
;

import assert from "node:assert/strict"
;
import { EventEmitter } from "node:events";
import fsPromises from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import PDFDocument from "pdfkit";
import { deflateSync } from "node:zlib";
import {
  createImageUpload,
  getImageUploadSignal,
  IMAGE_STORAGE_WRITE_TIMEOUT_MS,
  IMAGE_UPLOAD_BUSY_MESSAGE,
  INVALID_IMAGE_CONTENT_MESSAGE,
  releaseImageUploadAdmission,
  withImageUploadAdmission,
} from "../lib/imageUpload";
import { committedPinFootagePatch } from "../../shared/committed-pin-footage";
import { diagnosePhotoStorageTimeouts } from "./photo-storage-timeout-diagnosis.test";
import { registerPdfCapacityTests } from "./pdf-capacity-cases";
import "./large-pdf-cases";
import "./green-sticker-geometry.test";
import { pdfOutputStorage } from "../lib/pdfOutput";
import { pdfJobRepository } from "../lib/pdfJobRepository";
import { registerRouteCleanupTimers } from "../lib/routeCleanupTimers";
import { Writable } from "node:stream";
import ts from "typescript";
import { pdfJobs } from "../routes/pdf-jobs.js";
import { registerAdminRoutes } from "../routes/admin.js";
import { sessionRooms } from "../routes/realtime.js";

test("route cleanup timers stop when their HTTP server closes", () => {
  type FakeTimer = {
    callback: () => void;
    delayMs: number;
    active: boolean;
    unref: () => void;
  };
  const scheduled: FakeTimer[] = [];
  const cleared: FakeTimer[] = [];
  const schedule = (callback: () => void, delayMs: number): FakeTimer => {
    const timer = { callback, delayMs, active: true, unref() {} };
    scheduled.push(timer);
    return timer;
  };
  const timers = {
    setInterval: schedule,
    clearInterval: (timer: FakeTimer) => {
      timer.active = false;
      cleared.push(timer);
    },
    setTimeout: schedule,
    clearTimeout: (timer: FakeTimer) => {
      timer.active = false;
      cleared.push(timer);
    },
  } as unknown as typeof globalThis;
  const server = new EventEmitter();
  let pdfRuns = 0;
  let trashRuns = 0;

  const dispose = registerRouteCleanupTimers(server as unknown as Parameters<typeof registerRouteCleanupTimers>[0], {
    runPdfCleanup: () => { pdfRuns++; },
    runTrashCleanup: () => { trashRuns++; },
    pdfIntervalMs: 60_000,
    trashIntervalMs: 60 * 60 * 1000,
    initialTrashDelayMs: 30_000,
    timers,
  });

  assert.deepEqual(scheduled.map(({ delayMs }) => delayMs), [60_000, 60 * 60 * 1000, 30_000]);
  scheduled.forEach(({ callback }) => callback());
  assert.equal(pdfRuns, 1);
  assert.equal(trashRuns, 2);

  server.emit("close");
  dispose();
  assert.equal(cleared.length, 3, "server closure clears each timer exactly once");
  assert.ok(scheduled.every(({ active }) => !active));
  scheduled.forEach(({ callback, active }) => {
    if (active) callback();
  });
  assert.equal(pdfRuns, 1, "PDF cleanup cannot run again after server closure");
  assert.equal(trashRuns, 2, "trash cleanup cannot run again after server closure");
});

test("review mutation events follow committed writes and never rejected or failed writes", async () => {
  // Execute the actual route registrations, not a separately maintained handler.
  // Browser tests below exercise their real middleware, DB and WebSocket transport.
  const source = readFileSync("server/routes/entries-pins.ts", "utf8");
  const start = source.indexOf('  app.post("/api/sessions/:id/review-cohort",');
  const end = source.indexOf('\n}\n\nexport function registerPinIdDeleteRoute', start);
  assert.ok(start > 0 && end > start);
  const code = ts.transpileModule(source.slice(start, end), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
  }).outputText;
  for (const action of ["submit", "replace", "delete", "resolve"] as const) {
    for (const outcome of ["success", "denied", "locked", "invalid", "write-failed"] as const) {
      // DELETE has no request-body validation; preserve that existing contract.
      if (action === "delete" && outcome === "invalid") continue;
      const handlers = new Map<string, Function>();
      const timeline: string[] = [];
      const events: unknown[] = [];
      const write = async () => {
        timeline.push("write");
        if (outcome === "write-failed") throw new Error("fixture write failed");
        await Promise.resolve();
        timeline.push("committed");
        return { id: 1, verdict: action === "replace" ? "flagged" : "approved" };
      };
      const app = Object.fromEntries(["get", "post", "delete"].map(method => [method,
        (path: string, ...callbacks: Function[]) => handlers.set(`${method} ${path}`, callbacks.at(-1)!),
      ]));
      new Function("app", "storage", "isAuthenticated", "verifySessionAccess", "getTesterOwner",
        "canEdit", "checkLocked", "broadcastToSession", "getOnlineUsers", code)(
        app,
        {
          upsertReviewResponse: write, deleteReviewResponse: write, resolveReviewResponsesByEntry: write,
          getEntry: async () => ({ id: 7, sessionId: 42 }),
          getSessionReviewResponses: async () => [],
          getSessionPins: async () => [],
          getSession: async () => ({ reviewCohort: "anchored" }),
        },
        () => {},
        async () => outcome === "denied" ? null : ({ session: {}, role: "editor" }),
        () => undefined, () => true,
        () => outcome === "locked" ? "Session locked" : null,
        (sessionId: number, message: unknown) => {
          assert.equal(sessionId, 42);
          timeline.push("event");
          events.push(message);
        },
        () => [],
      );
      const path = action === "delete"
        ? "delete /api/sessions/:id/review-responses/:entryId"
        : `post /api/sessions/:id/review-responses${action === "resolve" ? "/resolve" : ""}`;
      const response = sessionResponse();
      await handlers.get(path)!({
        params: { id: "42", entryId: "7" },
        user: { claims: { sub: "reviewer" } },
        body: outcome === "invalid" ? {} : {
          entryId: 7, verdict: action === "replace" ? "flagged" : "approved", flagReason: "private reason",
        },
      }, response.response);
      if (outcome === "success") {
        assert.equal(response.statusCode, 200, action);
        assert.deepEqual(timeline, ["write", "committed", "event"], action);
        assert.deepEqual(events, [{ type: "sync", entity: "review-responses", sessionId: 42 }]);
      } else {
        assert.equal(response.statusCode,
          { denied: 404, locked: 403, invalid: 400, "write-failed": 500 }[outcome], `${action} ${outcome}`);
        assert.deepEqual(events, [], `${action} ${outcome} must not emit success`);
        assert.deepEqual(timeline, outcome === "write-failed" ? ["write"] : []);
      }
    }
  }
});

test("photo storage timeout diagnosis with isolated route and internal reads", { timeout: 45000 },
  diagnosePhotoStorageTimeouts);

test("upload limiter investigation records shared IP budget and retry headers", async (t) => {
  // Evaluate the actual shared limiter declaration, not a duplicate policy.
  const { rateLimit } = await import("express-rate-limit");
  const source = readFileSync("server/routes/rate-limiters.ts", "utf8");
  const declaration = source.match(/const resourceRateLimiter = (rateLimit\(\{[\s\S]*?\n\}\));/);
  assert.ok(declaration, "locate the actual source policy rather than duplicate it");
  const limiter = new Function("rateLimit", "process", `return ${declaration[1]}`)(
    rateLimit, { env: { NODE_ENV: "production" } },
  );
  const app = express(); // Same default trust proxy=false as server/index.ts.
  app.use((req: any, _res, next) => {
    req.user = { claims: { sub: req.get("x-fixture-account") || "fixture-a" } };
    next();
  });
  app.all(["/api/uploads/direct", "/api/sessions/1/export/pdf"], limiter,
    (_req, res) => res.json({ fixtureOnly: true }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>(resolve => server.once("listening", resolve));
  const address = server.address() as import("node:net").AddressInfo;
  const base = `http://127.0.0.1:${address.port}`;
  t.after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
  });
  for (let i = 0; i < 30; i++) {
    const response = await fetch(`${base}/api/uploads/direct`, {
      method: "POST", signal: AbortSignal.timeout(3000),
      headers: { "x-fixture-account": i % 2 ? "fixture-b" : "fixture-a", "x-replit-e2e": "1" },
    });
    assert.equal(response.status, 200);
    await response.arrayBuffer();
  }
  const blocked = await fetch(`${base}/api/uploads/direct`, {
    method: "POST", signal: AbortSignal.timeout(3000),
  });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("ratelimit-limit"), "30");
  assert.equal(blocked.headers.get("ratelimit-remaining"), "0");
  assert.equal(blocked.headers.get("ratelimit-policy"), "30;w=900");
  const retryAfter = Number(blocked.headers.get("retry-after"));
  assert.ok(retryAfter > 0 && retryAfter <= 900);
  assert.equal(Number(blocked.headers.get("ratelimit-reset")), retryAfter,
    "express-rate-limit 8 draft-6 reset is a relative number of seconds");
  assert.equal(blocked.headers.get("x-ratelimit-limit"), null);
  assert.deepEqual(await blocked.json(), { message: "Too many requests, please try again later." });
  const pdf = await fetch(`${base}/api/sessions/1/export/pdf`, {
    signal: AbortSignal.timeout(3000),
    headers: { "x-fixture-account": "fixture-c" },
  });
  assert.equal(pdf.status, 429, "a third account and the PDF route share the socket-IP bucket");
  await pdf.arrayBuffer();
  console.log("UPLOAD_LIMIT_DIAGNOSTIC", JSON.stringify({
    limit: 30, windowSeconds: 900, retryAfterSeconds: retryAfter,
    sharedAccounts: true, sharedPdfRoute: true, productionE2eBypass: false,
  }));
});

test("committed pin metadata-only edits omit footage; reel-count and explicit edits recalculate integer total while retaining null and zero", () => {
  for (const total of [101, 100, null, 0]) {
    for (const count of [1, 2, 3]) {
      const perReel = total === null ? null : total / count;
      const patch = committedPinFootagePatch(undefined, count, perReel, count);
      assert.deepEqual(patch, {});
      assert.equal(({ footage: total, ...patch }).footage, total);
    }
  }
  assert.deepEqual(committedPinFootagePatch(undefined, 3, 500, 2), { footage: 1500 });
  assert.deepEqual(committedPinFootagePatch(undefined, 3, 50.5, 2), { footage: 152 });
  assert.deepEqual(committedPinFootagePatch(undefined, 3, null, 2), { footage: null });
  assert.deepEqual(committedPinFootagePatch(undefined, 3, 0, 2), { footage: 0 });
  assert.deepEqual(committedPinFootagePatch(50.5, 2, 50, 2), { footage: 101 });
  assert.deepEqual(committedPinFootagePatch(50.5, 3, 50, 2), { footage: 152 });
  assert.deepEqual(committedPinFootagePatch(49, 2, 50, 2), { footage: 98 });
  assert.deepEqual(committedPinFootagePatch(null, 2, 50, 2), { footage: null });
  assert.deepEqual(committedPinFootagePatch(0, 2, 50, 2), { footage: 0 });
});
import { Readable } from "node:stream";
import {
  acquireLabelScanSlot,
  LABEL_SCAN_LIMITS,
  LabelScanResourceError,
  prepareLabelScan,
  readBoundedScanImage,
} from "../lib/labelScanResources";
import { cropPhoto } from "../lib/cropPhoto";
import { registerSessionAuthorizationTests } from "./session-authorization-cases";
import { registerBoundedResourceTests } from "./bounded-resource-cases";
import { registerSamplePixelTests } from "./sample-pixel-cases";
import { registerDetectReceivedTests } from "./detect-received-cases";
import { registerHybridAutoPinTests } from "./hybrid-auto-pin-route-cases";
import { registerSharedWireCatalogTests } from "./shared-wire-catalog-cases";
import { registerRealtimeAuthAdapterTests } from "./realtime-auth-adapter-cases";
import { registerGuestSessionTests } from "./guest-session-cases";
import { registerPdfPhotoTests } from "./pdf-photo-cases";
import { registerEntryConflictTests } from "./entry-conflict-cases";
import { pdfCloudPhotos } from "../lib/pdfCloudPhoto";
import { taskTracker } from "../lib/taskTracker";
import { authorizeLabelScanPins } from "../lib/labelScanAuthorization";

import { registerGreenStickerRouteTests } from "./green-sticker-route-cases";

test("label scan identifiers reject malformed and duplicate inputs before lookups", async () => {
  const valid = { pinId: 1, photoId: 2 };
  for (const requests of [
    [null], [{}], [{ ...valid, pinId: 1.5 }], [{ ...valid, pinId: -1 }],
    [{ ...valid, pinId: null }], [{ ...valid, pinId: Number.MAX_SAFE_INTEGER + 1 }],
    [{ ...valid, photoId: "2" }], [{ ...valid, photoId: 0 }],
    [valid, valid],
  ]) {
    let lookups = 0;
    await assert.rejects(authorizeLabelScanPins(3, requests,
      async () => { lookups++; return { photoId: 2 }; },
      async () => { lookups++; return { sessionId: 3 }; }),
    (error: unknown) => error instanceof LabelScanResourceError && error.statusCode === 400);
    assert.equal(lookups, requests.length === 2 ? 1 : 0);
  }
});

test("session edits accept browser timestamp precision and reject competing stale versions", { timeout: 30000 }, async (t) => {
  const schema = `session_version_${randomUUID().replaceAll("-", "")}`;
  const setup = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 5000,
    options: "-c statement_timeout=10000 -c lock_timeout=8000",
  });
  let isolated: pg.Pool | undefined;
  t.after(async () => {
    t.mock.restoreAll();
    try {
      await isolated?.end();
    } finally {
      try {
        await setup.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await setup.end();
      }
    }
  });
  await setup.query(`CREATE SCHEMA "${schema}"`);
  await setup.query(`CREATE TABLE "${schema}".counting_sessions (LIKE counting_sessions INCLUDING ALL)`);
  isolated = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 5000,
    options: `-c search_path=${schema} -c timezone=UTC -c statement_timeout=10000 -c lock_timeout=8000`,
  });
  const isolatedDb = drizzle(isolated, { schema: databaseSchema });
  t.mock.method(db, "update", isolatedDb.update.bind(isolatedDb));
  // PostgreSQL defaults retain microseconds; browser JSON/Date tokens cannot.
  // A future fixture also proves a write advances the token if the clock is behind.
  await isolated.query(`INSERT INTO counting_sessions (id, user_id, name, last_updated_at)
    VALUES (1, 'version-owner', 'session version fixture', '2099-01-01 00:00:00.123456'),
           (2, 'version-other', 'unrelated fixture', '2099-01-01 00:00:00.456789')`);
  const initial = (await isolated.query("SELECT last_updated_at FROM counting_sessions WHERE id=1")).rows[0]
    .last_updated_at as Date;
  const browserVersion = new Date(JSON.parse(JSON.stringify(initial)));
  assert.equal(browserVersion.toISOString(), "2099-01-01T00:00:00.123Z");
  const completedAt = new Date("2026-12-04T12:00:00.000Z");
  const completed = await storage.updateSessionIfUnchanged(1, browserVersion, {
    status: "completed", completedAt,
  });
  assert.ok(completed, "the browser-visible token must accept a row with retained PostgreSQL microseconds");
  assert.equal(completed.status, "completed");
  assert.equal(completed.completedAt?.toISOString(), completedAt.toISOString());
  assert.equal(completed.lastUpdatedAt.getTime(), browserVersion.getTime() + 1);
  assert.equal(await storage.updateSessionIfUnchanged(1, browserVersion, { status: "active" }), undefined);

  const edits = await Promise.all([
    storage.updateSessionIfUnchanged(1, completed.lastUpdatedAt, { name: "first contender" }),
    storage.updateSessionIfUnchanged(1, completed.lastUpdatedAt, { name: "second contender" }),
  ]);
  const winners = edits.filter((row): row is NonNullable<typeof row> => row !== undefined);
  assert.equal(winners.length, 1, "exactly one concurrent edit may consume the same version");
  assert.equal(winners[0].lastUpdatedAt.getTime(), completed.lastUpdatedAt.getTime() + 1);
  const persisted = (await isolated.query("SELECT * FROM counting_sessions ORDER BY id")).rows;
  assert.equal(persisted[0].name, winners[0].name);
  assert.equal(persisted[0].status, "completed");
  assert.equal(persisted[1].name, "unrelated fixture");
});

test("session versions round-trip database precision and reject stale concurrent updates", { timeout: 30000 }, async (t) => {
  const schema = `session_versions_${randomUUID().replaceAll("-", "")}`;
  const setup = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 5000,
    options: "-c statement_timeout=10000 -c lock_timeout=8000",
  });
  let isolatedPool: pg.Pool | undefined;
  t.after(async () => {
    t.mock.restoreAll();
    try {
      await isolatedPool?.end();
    } finally {
      try { await setup.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
      finally { await setup.end(); }
    }
  });
  await setup.query(`CREATE SCHEMA "${schema}"`);
  // No production rows or sequences: every fixture write stays in this schema.
  await setup.query(`
    CREATE TABLE "${schema}".counting_sessions (
      id integer PRIMARY KEY, user_id varchar NOT NULL, folder_id integer,
      name text NOT NULL, location text, description text,
      status text NOT NULL DEFAULT 'active', is_locked boolean NOT NULL DEFAULT false,
      started_at timestamp NOT NULL DEFAULT now(),
      last_updated_at timestamp NOT NULL DEFAULT now(), completed_at timestamp,
      last_photo_index integer DEFAULT 0, deleted_at timestamp,
      trashed_from_folder_id integer, review_cohort text
    );
    INSERT INTO "${schema}".counting_sessions (id, user_id, name, last_updated_at)
    VALUES (1, 'version-fixture', 'Original', '2099-01-01 00:00:00.123456')
  `);
  isolatedPool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 5000,
    options: `-c search_path=${schema} -c timezone=UTC -c statement_timeout=10000 -c lock_timeout=8000`,
  });
  const isolated = drizzle(isolatedPool, { schema: databaseSchema });
  t.mock.method(db, "select", isolated.select.bind(isolated));
  t.mock.method(db, "update", isolated.update.bind(isolated));
  const original = (await storage.getSession(1))!;
  const browserVersion = new Date(JSON.parse(JSON.stringify(original)).lastUpdatedAt);
  assert.equal(browserVersion.toISOString(), "2099-01-01T00:00:00.123Z");

  // The existing row deliberately has sub-millisecond PostgreSQL precision
  // and a future time, so wall-clock luck cannot hide version reuse.
  const completed = await storage.updateSessionIfUnchanged(1, browserVersion, {
    status: "completed", completedAt: new Date(),
  });
  assert.ok(completed, "the version returned to a browser must accept the first completion");
  assert.equal(completed.status, "completed");
  assert.ok(completed.lastUpdatedAt.getTime() > browserVersion.getTime(),
    "a successful mutation must issue a distinct browser-visible version");
  assert.equal(await storage.updateSessionIfUnchanged(1, browserVersion, { name: "Stale" }), undefined);

  const attempts = await Promise.all([
    storage.updateSessionIfUnchanged(1, completed.lastUpdatedAt, { name: "First writer" }),
    storage.updateSessionIfUnchanged(1, completed.lastUpdatedAt, { name: "Second writer" }),
  ]);
  const winners = attempts.filter((row): row is NonNullable<typeof row> => row !== undefined);
  assert.equal(winners.length, 1, "only one concurrent writer may consume a version");
  assert.ok(winners[0].lastUpdatedAt.getTime() > completed.lastUpdatedAt.getTime());
  assert.equal((await storage.getSession(1))!.name, winners[0].name);

  // Non-CAS session writes must also invalidate previously issued versions.
  const changed = (await storage.updateSession(1, { lastPhotoIndex: 1 }))!;
  assert.ok(changed.lastUpdatedAt.getTime() > winners[0].lastUpdatedAt.getTime());
  assert.equal(await storage.updateSessionIfUnchanged(1, winners[0].lastUpdatedAt, { name: "Stale again" }), undefined);
  assert.equal((await storage.getSession(1))!.name, winners[0].name);
  assert.equal((await storage.getSession(1))!.lastPhotoIndex, 1);
});

test("folder expiry honors its exact retention boundary across accounts", { timeout: 30000 }, async (t) => {
  const schema = `folder_expiry_${randomUUID().replaceAll("-", "")}`;
  const fixturePool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    options: "-c statement_timeout=10000 -c lock_timeout=8000",
    connectionTimeoutMillis: 5000,
  });
  let isolatedPool: pg.Pool | undefined;
  // Top-level tests in this file run serially; restore the shared method and
  // clock before releasing fixture resources, including on assertion failure.
  t.after(async () => {
    t.mock.restoreAll();
    try {
      await isolatedPool?.end();
    } finally {
      try {
        await fixturePool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await fixturePool.end();
      }
    }
  });
  await fixturePool.query(`CREATE SCHEMA "${schema}"`);
  await fixturePool.query(`
    CREATE TABLE "${schema}".folders (
      id serial PRIMARY KEY,
      user_id varchar NOT NULL,
      name text NOT NULL,
      parent_folder_id integer,
      trashed_from_parent_folder_id integer,
      sort_order integer NOT NULL DEFAULT 0,
      created_at timestamp NOT NULL,
      deleted_at timestamp
    )
  `);
  isolatedPool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    options: `-c search_path=${schema} -c timezone=UTC -c statement_timeout=10000 -c lock_timeout=8000`,
    connectionTimeoutMillis: 5000,
    application_name: schema,
  });
  const isolatedDb = drizzle(isolatedPool, { schema: databaseSchema });
  const now = Date.parse("2026-06-15T12:00:00.000Z");
  const retentionDays = 30;
  const cutoff = now - retentionDays * 24 * 60 * 60 * 1000;
  const owners = ["expiry-owner-one", "expiry-owner-two"];
  const expectedIds: number[] = [];
  for (const owner of owners) {
    for (const [name, deletedAt] of [
      ["older", new Date(cutoff - 1)],
      ["equal", new Date(cutoff)],
      ["newer", new Date(cutoff + 1)],
      ["active", null],
    ] as const) {
      const inserted = await isolatedPool.query(
        `INSERT INTO folders (user_id, name, sort_order, created_at, deleted_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [owner, name, 7, new Date(cutoff - 86400000), deletedAt],
      );
      if (name === "older") expectedIds.push(inserted.rows[0].id);
    }
  }
  const before = await isolatedPool.query("SELECT * FROM folders ORDER BY id");
  assert.equal(before.rows.length, 8);
  const selectMock = t.mock.method(db, "select", isolatedDb.select.bind(isolatedDb));
  const clockMock = t.mock.method(Date, "now", () => now);
  let expired: Awaited<ReturnType<typeof storage.getExpiredTrashFolders>>;
  try {
    // Execute the real storage method and PostgreSQL predicate, not a fake
    // selector or the scheduled destructive purge.
    expired = await storage.getExpiredTrashFolders(retentionDays);
  } finally {
    clockMock.mock.restore();
    selectMock.mock.restore();
  }
  assert.deepEqual(expired.map(folder => folder.id).sort((a, b) => a - b), expectedIds);
  for (const owner of owners) {
    assert.deepEqual(
      expired.filter(folder => folder.userId === owner).map(folder => folder.name),
      ["older"],
    );
  }
  const after = await isolatedPool.query("SELECT * FROM folders ORDER BY id");
  assert.deepEqual(after.rows, before.rows, "expiry selection must not modify any persisted folder field");
});

test("permanent folder deletion promotes descendants in an isolated database", { timeout: 30000 }, async (t) => {
  const schema = `folder_lifecycle_${process.pid}_${randomUUID().replaceAll("-", "")}`;
  const setup = await pool.connect();
  let isolatedPool: pg.Pool | undefined;
  t.after(async () => {
    await isolatedPool?.end();
    try {
      await setup.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      setup.release();
    }
  });

  await setup.query(`CREATE SCHEMA "${schema}"`);
  await setup.query(`
    CREATE TABLE "${schema}".folders (
      id serial PRIMARY KEY,
      user_id varchar NOT NULL,
      name text NOT NULL,
      parent_folder_id integer,
      trashed_from_parent_folder_id integer,
      sort_order integer NOT NULL DEFAULT 0,
      created_at timestamp NOT NULL DEFAULT now(),
      deleted_at timestamp
    )
  `);
  await setup.query(`
    CREATE TABLE "${schema}".counting_sessions (
      id serial PRIMARY KEY,
      user_id varchar NOT NULL,
      folder_id integer,
      name text NOT NULL,
      started_at timestamp NOT NULL DEFAULT now(),
      trashed_from_folder_id integer
    )
  `);
  isolatedPool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    options: `-c search_path=${schema} -c statement_timeout=10000 -c lock_timeout=8000`,
    application_name: schema,
    connectionTimeoutMillis: 5000,
  });
  const isolated = drizzle(isolatedPool, { schema: databaseSchema });

  const insertFolder = async (userId: string, name: string, parentId: number | null = null) => {
    const result = await isolatedPool!.query(
      `INSERT INTO folders (user_id, name, parent_folder_id) VALUES ($1, $2, $3) RETURNING id`,
      [userId, name, parentId],
    );
    return result.rows[0].id as number;
  };
  const insertSession = async (userId: string, name: string, folderId: number) => {
    const result = await isolatedPool!.query(
      `INSERT INTO counting_sessions (user_id, name, folder_id) VALUES ($1, $2, $3) RETURNING id`,
      [userId, name, folderId],
    );
    return result.rows[0].id as number;
  };

  const parentId = await insertFolder("owner-one", "parent");
  const childId = await insertFolder("owner-one", "child");
  await isolatedPool.query(
    `UPDATE folders SET deleted_at = now() WHERE id = $1`,
    [parentId],
  );
  await isolatedPool.query(
    `UPDATE folders SET trashed_from_parent_folder_id = $1 WHERE id = $2`,
    [parentId, childId],
  );
  const grandchildId = await insertFolder("owner-one", "grandchild", childId);
  const childSessionId = await insertSession("owner-one", "child-session", childId);
  const otherParentId = await insertFolder("owner-two", "other-parent");
  const otherChildId = await insertFolder("owner-two", "other-child", otherParentId);
  const otherSessionId = await insertSession("owner-two", "other-session", otherChildId);

  await permanentlyDeleteFolderData(isolated, parentId);

  const remainingFolders = await isolatedPool.query(
    `SELECT id, user_id, parent_folder_id, trashed_from_parent_folder_id FROM folders ORDER BY id`,
  );
  assert.deepEqual(remainingFolders.rows, [
    { id: childId, user_id: "owner-one", parent_folder_id: null, trashed_from_parent_folder_id: null },
    { id: grandchildId, user_id: "owner-one", parent_folder_id: childId, trashed_from_parent_folder_id: null },
    { id: otherParentId, user_id: "owner-two", parent_folder_id: null, trashed_from_parent_folder_id: null },
    { id: otherChildId, user_id: "owner-two", parent_folder_id: otherParentId, trashed_from_parent_folder_id: null },
  ]);
  const remainingSessions = await isolatedPool.query(
    `SELECT id, user_id, folder_id FROM counting_sessions ORDER BY id`,
  );
  assert.deepEqual(remainingSessions.rows, [
    { id: childSessionId, user_id: "owner-one", folder_id: childId },
    { id: otherSessionId, user_id: "owner-two", folder_id: otherChildId },
  ]);
});

describe("label scan resource boundaries", () => {
  const pin = (photoId: number, pinId = photoId) => ({
    photoId, pinId, x: 50, y: 50, zoomLevel: 1,
  });
  const photo = (id: number) => Promise.resolve({
    sessionId: 7, objectStorageKey: String(id), rotation: 0,
  });
  const isOversized = (error: unknown) =>
    error instanceof LabelScanResourceError && error.statusCode === 413;

  test("bounded reads accept the exact limit and reject actual overflow without trusting metadata", async () => {
    const exact = Readable.from([Buffer.alloc(4, 1), Buffer.alloc(4, 2)]);
    assert.equal((await readBoundedScanImage(exact, 8)).length, 8);
    assert.equal(exact.destroyed, true);
    const overflow = Readable.from([Buffer.alloc(4), Buffer.alloc(5), Buffer.alloc(1)]);
    await assert.rejects(readBoundedScanImage(overflow, 8), isOversized);
    assert.equal(overflow.destroyed, true);
    const broken = new Readable({ read() { this.destroy(new Error("download failed")); } });
    await assert.rejects(readBoundedScanImage(broken, 8), /download failed/);
    assert.equal(broken.destroyed, true);
  });

  test("scan slot rejects overlap, releases on error, and stale release cannot unlock another scan", async () => {
    const release = acquireLabelScanSlot();
    try {
      assert.throws(acquireLabelScanSlot, (error: unknown) =>
        error instanceof LabelScanResourceError && error.statusCode === 429);
      await assert.rejects((async () => {
        try {
          await prepareLabelScan(7, [pin(1)], photo, async () => { throw new Error("failed"); });
        } finally {
          release();
        }
      })(), /failed/);
      const nextRelease = acquireLabelScanSlot();
      try {
        release();
        assert.throws(acquireLabelScanSlot, /Another label scan/);
      } finally {
        nextRelease();
      }
    } finally {
      release();
    }
    acquireLabelScanSlot()();
  });

  test("normal scans crop sequentially, preserve coordinates and rotation, and exclude foreign/missing photos", async () => {
    const input = await sharp({
      create: { width: 80, height: 40, channels: 3, background: "#ffaa00" },
    }).png().toBuffer();
    const pins = [pin(2, 20), pin(1, 10), pin(2, 21), pin(3, 30), pin(4, 40)];
    const loads: string[] = [];
    const prepared = await prepareLabelScan(7, pins, async (id) => id === 4 ? undefined : ({
      sessionId: id === 3 ? 8 : 7, objectStorageKey: String(id), rotation: id === 2 ? 90 : 0,
    }), async (key, remaining) => {
      loads.push(key);
      assert.equal(remaining, LABEL_SCAN_LIMITS.inputBytes - (loads.length - 1) * input.length);
      return input;
    });
    assert.deepEqual(loads, ["2", "1"]);
    assert.deepEqual(prepared.requests.map((item) => item.pinId), [20, 10, 21]);
    assert.equal(prepared.crops.length, 3);
    const oriented = await sharp(input).rotate(90).toBuffer();
    const expected = await cropPhoto(oriented, [pin(2, 20)]);
    assert.equal(prepared.crops.find((crop) => crop.pinId === 20)?.base64, expected.results[0].base64);
    const metadata = await sharp(Buffer.from(prepared.crops[0].base64, "base64")).metadata();
    assert.equal(metadata.width, 40);
    assert.equal(metadata.height, 80);
    assert.equal(prepared.truncated, false);
    assert.equal(prepared.skippedCount, 0);
  });

  test("pixel bombs are rejected from headers before decoding and before loading subsequent photos", async () => {
    // SVG headers safely exercise dimensions without allocating a huge raster.
    const bomb = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200000" height="200000"/>');
    let loads = 0;
    await assert.rejects(prepareLabelScan(7, [pin(1), pin(2)], photo, async () => {
      loads++;
      return bomb;
    }), isOversized);
    assert.equal(loads, 1);
  });

  test("aggregate pixels are limited even when each individual compressed photo is allowed", async () => {
    const image = await sharp({
      create: { width: 4000, height: 3500, channels: 3, background: "#aaa" },
    }).png().toBuffer();
    assert.ok(image.length < 1024 * 1024);
    await assert.rejects(prepareLabelScan(7, [pin(1), pin(2), pin(3)], photo,
      async () => image), isOversized);
  });

  test("aggregate actual input bytes are enforced even for small images with large trailing data", async () => {
    const image = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "#aaa" },
    }).jpeg().toBuffer();
    const padded = Buffer.alloc(LABEL_SCAN_LIMITS.inputBytes / 2 + 1);
    image.copy(padded);
    const budgets: number[] = [];
    await assert.rejects(prepareLabelScan(7, [pin(1), pin(2)], photo, async (_key, remaining) => {
      budgets.push(remaining);
      return padded;
    }), isOversized);
    assert.deepEqual(budgets, [LABEL_SCAN_LIMITS.inputBytes, LABEL_SCAN_LIMITS.inputBytes - padded.length]);
  });

  test("retained AI crops have a separate payload budget", async () => {
    const image = await sharp(randomBytes(600 * 600 * 3), {
      raw: { width: 600, height: 600, channels: 3 },
    }).png().toBuffer();
    await assert.rejects(prepareLabelScan(7,
      Array.from({ length: 50 }, (_, index) => pin(1, index)),
      photo, async () => image), isOversized);
  });

  test("both production scan routes acquire before preparation, reject resource failures, and always release", () => {
    const source = readFileSync("server/routes/scanner.ts", "utf8");
    for (const route of ["/api/photos/:photoId/analyze-labels", "/api/sessions/:sessionId/analyze-labels"]) {
      const start = source.indexOf(`app.post("${route}"`);
      assert.ok(start > 0);
      const end = source.indexOf("\n  app.", start + 1);
      const handler = source.slice(start, end);
      const slot = handler.indexOf("releaseScan = acquireLabelScanSlot()");
      const prepare = handler.indexOf("await prepareLabelScan(");
      const provider = handler.indexOf("getPoeProvider().completeVision(");
      assert.ok(slot > handler.indexOf("verifySessionAccess("));
      assert.ok(prepare > slot && provider > prepare);
      assert.match(handler, /error instanceof LabelScanResourceError/);
      assert.match(handler, /return res\.status\(error\.statusCode\)/);
      assert.match(handler, /finally \{\s+releaseScan\?\.\(\);/);
      assert.doesNotMatch(handler, /photoBufferMap|loadPhotoBuffer\(photo\.objectStorageKey\)/);
    }
    assert.match(source, /readBoundedScanImage\(gcsFile\.createReadStream\(\), maxBytes\)/);
    assert.match(source, /readBoundedScanImage\(createReadStream\(path\.join\(UPLOADS_DIR, photoFilename\)\), maxBytes\)/);
  });
});

import 
{
 readFileSync 
}
 from "node:fs"
;

import { randomUUID, randomBytes } from "node:crypto";
import type { TestContext } from "node:test";
import { createIsolatedTestSchema } from "./helpers/isolated-test-schema.js";

import http from "node:http"
;

import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as databaseSchema from "@shared/schema";
import express from "express"
;
import multer from "multer";
import { photoUploadRateLimiter } from "../routes/rate-limiters.js";
import { createApiErrorHandler } from "../middlewares/apiErrorHandler.js";

describe("patched Express parser HTTP compatibility", () => {
  test("JSON, form limits, safe errors and multipart bypass remain intact", { timeout: 10_000 }, async () => {
    const app = express();
    app.use(express.json({ limit: 128 }));
    app.use(express.urlencoded({ extended: false, limit: 128 }));
    app.post("/", (req, res) => {
      if (req.is("multipart/form-data")) {
        assert.equal(req.body, undefined);
        let raw = "";
        req.on("data", chunk => { raw += chunk; });
        req.on("end", () => res.json({ raw }));
      } else res.json(req.body);
    });
    app.use(createApiErrorHandler(() => {}));
    const server = http.createServer(app);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    async function post(body: string, type: string) {
      const response = await fetch(`http://127.0.0.1:${port}/`, {
        method: "POST", headers: { "content-type": type }, body,
        signal: AbortSignal.timeout(2_000),
      });
      return { status: response.status, body: await response.json() };
    }
    try {
      assert.deepEqual(await post('{"ok":true}', "application/json"), { status: 200, body: { ok: true } });
      assert.deepEqual(await post("a=hello", "application/x-www-form-urlencoded"), { status: 200, body: { a: "hello" } });
      assert.deepEqual(await post('{"private":', "application/json"), {
        status: 400, body: { message: "Invalid JSON request body." },
      });
      for (const type of ["application/json", "application/x-www-form-urlencoded"]) {
        const result = await post("x".repeat(129), type);
        assert.equal(result.status, 413);
        assert.equal(JSON.stringify(result.body).includes("xxx"), false);
      }
      const multipart = "--fixture\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.txt\"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--fixture--\r\n";
      assert.deepEqual(await post(multipart, "multipart/form-data; boundary=fixture"), { status: 200, body: { raw: multipart } });
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});

test("incomplete multipart bodies are classified and release admission without reaching upload work", { timeout: 15_000 }, async () => {
  const app = express();
  const errors: Array<{ message: string; name: string }> = [];
  let completedUploads = 0;
  let admittedRequest: http.IncomingMessage | undefined;
  let observeBody: (() => void) | undefined;
  let observeAbort: (() => void) | undefined;
  const parser = createImageUpload(1_024).single("file");
  app.post("/upload", withImageUploadAdmission((req, res, next) => {
    admittedRequest = req;
    req.once("data", () => observeBody?.());
    req.once("aborted", () => observeAbort?.());
    parser(req, res, next);
  }), (req: any, res) => {
    try {
      completedUploads++;
      res.json({ accepted: req.file?.originalname });
    } finally {
      releaseImageUploadAdmission(req);
    }
  });
  app.use(createApiErrorHandler(error => {
    const value = error as Error;
    errors.push({ message: value.message, name: value.name });
  }));
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const url = `http://127.0.0.1:${port}/upload`;
  const headers = { "content-type": "multipart/form-data; boundary=upload-route-fixture" };
  const png = await sharp({ create: { width: 4, height: 3, channels: 3, background: "red" } }).png().toBuffer();
  const complete = uploadMultipart(png, "image/png", "valid.png");
  const fileStart = complete.indexOf(Buffer.from("\r\n\r\n")) + 4;
  const post = (body: Buffer) => fetch(url, {
    method: "POST", headers, body, signal: AbortSignal.timeout(2_000),
  });
  try {
    // HTTP framing is complete, but the multipart closing boundary is absent.
    // Characterize today's 500, not the separately proposed corrected status.
    for (const [label, body] of [
      ["inside file", complete.subarray(0, fileStart + 5)],
      ["after intact file", complete.subarray(0, fileStart + png.length)],
    ] as const) {
      const before = completedUploads;
      const response = await post(body);
      assert.equal(response.status, 500, label);
      assert.deepEqual(await response.json(), { message: "Internal Server Error" });
      assert.equal(errors.at(-1)?.message, "Unexpected end of form");
      assert.equal(errors.at(-1)?.name, "Error");
      assert.equal(completedUploads, before, "incomplete parsing never reaches object/intent work");
      assert.equal((admittedRequest as any).file, undefined, "no completed file remains attached");
      const valid = await post(complete);
      assert.equal(valid.status, 200, "next complete upload is admitted");
      await valid.arrayBuffer();
    }

    // Disconnect after the real parser has seen bytes, before HTTP body completion.
    const received = new Promise<void>(resolve => { observeBody = resolve; });
    const aborted = new Promise<void>(resolve => { observeAbort = resolve; });
    const beforeDisconnect = completedUploads;
    let receivedResponse = false;
    const request = http.request(url, {
      method: "POST", headers: { ...headers, "content-length": complete.length },
    }, response => { receivedResponse = true; response.resume(); });
    const closed = new Promise<void>(resolve => request.once("close", resolve));
    request.on("error", () => {}); // Deliberately destroyed client socket.
    request.write(complete.subarray(0, fileStart + 5));
    await received;
    assert.equal((await post(complete)).status, 503, "partial request really holds admission");
    request.destroy();
    await Promise.all([aborted, closed]);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(receivedResponse, false, "disconnected client receives no HTTP response");
    assert.equal(completedUploads, beforeDisconnect, "disconnect cannot enter route side effects");
    assert.equal(admittedRequest?.aborted, true);
    const recovered = await post(complete);
    assert.equal(recovered.status, 200, "abort releases the slot for the next upload");
    await recovered.arrayBuffer();
    console.info("Multipart investigation:", JSON.stringify({ errors, receivedResponse, completedUploads }));
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test("failed multipart parsing, oversized files, and disconnects release shared upload capacity", { timeout: 15_000 }, async () => {
  const app = express();
  const upload = createImageUpload(1_024);
  let uploadStarted!: () => void;
  let disconnectObserved!: () => void;
  const started = new Promise<void>(resolve => { uploadStarted = resolve; });
  const disconnected = new Promise<void>(resolve => { disconnectObserved = resolve; });
  app.post("/upload", withImageUploadAdmission(upload.single("file")), async (req: any, res) => {
    const signal = getImageUploadSignal(req)!;
    try {
      if (req.file?.originalname === "disconnect.png") {
        uploadStarted();
        if (signal.aborted) disconnectObserved();
        else signal.addEventListener("abort", disconnectObserved, { once: true });
        await disconnected;
        return;
      }
      if (!req.file) return res.status(400).json({ message: "No file provided" });
      return res.json({ accepted: req.file.originalname });
    } finally {
      releaseImageUploadAdmission(req);
    }
  });
  app.use(createApiErrorHandler(() => {}));
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const url = `http://127.0.0.1:${port}/upload`;
  const post = (body: Buffer, contentType = "multipart/form-data; boundary=upload-route-fixture") =>
    fetch(url, { method: "POST", headers: { "content-type": contentType }, body, signal: AbortSignal.timeout(3_000) });
  const png = await sharp({ create: { width: 4, height: 3, channels: 3, background: "red" } }).png().toBuffer();
  const multipart = (bytes: Buffer, filename: string) => uploadMultipart(bytes, "image/png", filename);
  try {
    const malformed = await post(Buffer.from("--upload-route-fixture\\r\\ninvalid"));
    assert.ok(malformed.status >= 400, "malformed multipart input is rejected");
    assert.equal(
      (await (await post(multipart(png, "after-malformed.png"))).json()).accepted,
      "after-malformed.png",
      "a valid request succeeds immediately after parse failure",
    );

    const oversized = await post(multipart(Buffer.alloc(2_048), "too-large.png"));
    assert.equal(oversized.status, 413);
    assert.equal(
      (await (await post(multipart(png, "after-oversized.png"))).json()).accepted,
      "after-oversized.png",
      "a valid request succeeds immediately after the size limit rejects a file",
    );

    const body = multipart(png, "disconnect.png");
    const request = http.request(url, {
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary=upload-route-fixture", "content-length": body.length },
    });
    request.on("error", error => {
      if ((error as NodeJS.ErrnoException).code !== "ECONNRESET") throw error;
    });
    request.end(body);
    await started;
    request.destroy();
    await disconnected;
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(
      (await (await post(multipart(png, "after-disconnect.png"))).json()).accepted,
      "after-disconnect.png",
      "a valid request succeeds after the client disconnects during storage work",
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

import helmet from "helmet"
;

import 
{
 clerkMiddleware 
}
 from "@clerk/express"
;
import { buildPublishableKey } from "@clerk/shared/keys";
import { CLERK_FRONTEND_API_HOST } from "@shared/clerk-config";
import type { User } from "@shared/models/auth";
import { users as authUsers } from "@shared/models/auth";

import 
{

  patchPhotoSchema,
  patchPinSchema,
  patchPinFlagSchema,
  patchEntrySchema,
  buildScanResultsForPins,
  canEdit,
  createAdminAiHealthHandler,
  createAdminAiModelsGetHandler,
  createAdminAiModelsPatchHandler,
  createHelpChatHandler,
  helpChatRateLimiter,
  respondWithScanResultsPersistenceFailure,
  SCAN_RESULTS_PERSISTENCE_ERROR,
  createSessionHandler,
  getCurrentPdfJobAccess,
  registerRoutes,
  accountCapabilityMiddleware,
}
 from "../routes.js"
;

import 
{
 PoeProviderError, type PoeProvider 
}
 from "../providers/poe.js"
;

import 
{
  isAuthenticated,
  getPersistedIdentityAliases,
  resolveClerkAccount,
}
 from "../replit_integrations/auth/replitAuth.js"
;

import 
{

  evictAllSessionSockets,
  evictUserSockets,
  evictSessionUserSockets,
  PRE_AUTH_WEBSOCKET_LIMITS,
  PreAuthWebSocketBuffer,
  RealtimeAuthorizationTracker,
  joinRealtimeRoom,
  broadcastRealtimeRoom,
  registerAuthorizationChangeHandler,
}
 from "../realtime-authorization.js"
;

import 
{
  db,
  pool
}
 from "../db.js"
;
import { eq } from "drizzle-orm";
import { permanentlyDeleteFolderData, PhotoStorageQuotaExceededError, storage } from "../storage.js";
import { PdfPhotoError } from "../lib/pdfPhoto.js";
import { cleanupSupersededProfileImage, retryProfileImageCleanup } from "../lib/profileImageCleanup.js";
import { getPoeProvider } from "../providers/poe.js";
import { objectStorageClient } from "../replit_integrations/object_storage/objectStorageClient.mjs";

import 
{
 isProtectedOwnerIdentity 
}
 from "../replit_integrations/auth/replitAuth.js"
;

import 
{

  isApproved,
  classifyAuthUserLookup,
  isIdentityApproved,
  getIdentityAuthorizationOutcome,
  isAdminIdentity,
  isWebSocketIdentityAuthorized,
  registerAuthRoutes,
}
 from "../replit_integrations/auth/routes.js"
;

import { buildSignInPath, getSafeReturnPath } from "../../shared/auth-routing.js";
import { RESTRICTED_USER_CAPABILITIES, USER_CAPABILITIES } from "@shared/models/auth";
import { SESSION_VALIDATION_ERROR_CODE } from "@shared/schema";

import 
{
  authStorage,
  AuthStorage,
  sanitizeUserProfileWrite,
}
 from "../replit_integrations/auth/storage.js"
;

import 
{
 registerObjectStorageRoutes 
}
 from "../replit_integrations/object_storage/routes.js"
;

import 
{
 createSecurityHeadersOptions
}
 from "../contentSecurityPolicy.js"
;

import 
{

  CLERK_PROXY_PATH,
  ClerkProxyHealth,
  createClerkProxyMiddleware,
}
 from "../middlewares/clerkProxyMiddleware.js"
;


// The route module opens a PostgreSQL pool even when the real-server checks
// are skipped. Close this test process's pool so the unit tier cannot hang
// after all assertions have passed.
after(async () => {
  await pool.end().catch(() => {});
});


test("approval transitions — persisted state and mounted HTTP boundaries", { timeout: 30000 }, async (t) => {
  const schema = `approval_${process.pid}_${randomUUID().replaceAll("-", "")}`;
  const setup = await pool.connect();
  let isolatedPool: pg.Pool | undefined;
  let server: http.Server | undefined;
  const events: Array<[string, string]> = [];
  const methods = [
    "getUser", "getUserByClerkUserId", "setUserApproved", "setUserCapabilities",
    "rejectUser", "clearAllRejected", "canRemoveAdmin",
  ] as const;
  const originals = methods.map((name) => [name, authStorage[name]] as const);
  t.after(async () => {
    if (server?.listening) await closeHttpServer(server);
    for (const [name, original] of originals) (authStorage as any)[name] = original;
    registerAuthorizationChangeHandler(() => {});
    await isolatedPool?.end();
    try {
      await setup.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      setup.release();
    }
  });
  await setup.query(`CREATE SCHEMA "${schema}"`);
  await setup.query(`
    CREATE TABLE "${schema}".users (
      id varchar PRIMARY KEY, clerk_identity_id varchar UNIQUE, email varchar,
      first_name varchar, last_name varchar, profile_image_url varchar,
      custom_avatar_key varchar, approved boolean NOT NULL DEFAULT false,
      rejected boolean NOT NULL DEFAULT false, role text NOT NULL DEFAULT 'User',
      capabilities jsonb NOT NULL DEFAULT '${JSON.stringify(RESTRICTED_USER_CAPABILITIES)}',
      created_at timestamp DEFAULT now(), updated_at timestamp DEFAULT now()
    )
  `);
  isolatedPool = new pg.Pool({
    connectionString: process.env.DATABASE_URL,
    options: `-c search_path=${schema} -c statement_timeout=10000 -c lock_timeout=8000`,
    application_name: schema,
    connectionTimeoutMillis: 5000,
  });
  const isolated = new AuthStorage(drizzle(isolatedPool, { schema: databaseSchema }));
  for (const name of methods) (authStorage as any)[name] = isolated[name].bind(isolated);
  for (const user of [
    { id: "admin", role: "Admin" as const, approved: true },
    { id: "ordinary", approved: true },
    { id: "pending" },
    { id: "rejected-actor", rejected: true },
    { id: "target" },
  ]) {
    await isolated.createUserForClerkIdentity(user, user.id);
  }
  registerAuthorizationChangeHandler((id, outcome) => events.push([id, outcome]));
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const userId = req.headers["x-test-identity"] as string | undefined;
    (req as any).auth = Object.assign(
      () => ({
        userId: userId ?? null,
        sessionClaims: userId ? { sub: userId } : null,
        tokenType: "session_token",
      }),
      { [Symbol.for("@clerk/express.auth")]: true },
    );
    next();
  });
  registerAuthRoutes(app);
  server = http.createServer(app);
  const baseUrl = await listenOnLoopback(server);
  const request = async (
    path: string, method = "PATCH", body: unknown = { approved: true },
    actor: string | null = "admin",
  ) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...(actor ? { "x-test-identity": actor } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
    return { status: response.status, body: await response.json() };
  };
  const approvalPath = "/api/admin/users/target/approval";
  const readTarget = async () => {
    const user = await isolated.getUser("target");
    assert.ok(user);
    return user;
  };

  await t.test("R1 genuine approval restricts defaults; repeat approval preserves a custom HTTP grant", async () => {
    await isolated.setUserCapabilities("target", { ...RESTRICTED_USER_CAPABILITIES, exports: true });
    assert.equal((await request(approvalPath)).status, 200);
    assert.deepEqual((await readTarget()).capabilities, RESTRICTED_USER_CAPABILITIES);
    assert.equal((await request("/api/admin/users/target/capabilities", "PATCH", { exports: true })).status, 200);
    const before = await readTarget();
    events.length = 0;
    const response = await request(approvalPath);
    assert.equal(response.status, 200);
    assert.equal(response.body.capabilities.exports, true);
    assert.deepEqual(await readTarget(), before, "unchanged approval must not write or reset a grant");
    assert.deepEqual(events.slice(), [], "unchanged approval does not reduce authorization");
  });

  await t.test("R2 rejected approval conflicts without writes; explicit clear then approve recovers", async () => {
    assert.equal((await request("/api/admin/users/target", "DELETE", {})).status, 200);
    assert.deepEqual(events.slice(), [["target", "account_rejected"]]);
    const rejected = await readTarget();
    events.length = 0;
    const response = await request(approvalPath);
    assert.equal(response.status, 409);
    assert.match(response.body.message, /clear rejection/i);
    assert.deepEqual(await readTarget(), rejected);
    assert.deepEqual(events.slice(), []);
    assert.equal((await request("/api/admin/users/clear-rejected", "POST", {})).status, 200);
    assert.ok(events.some(([id, outcome]) => id === "target" && outcome === "rejected_users_cleared"));
    assert.equal((await readTarget()).approved, false);
    assert.equal((await request(approvalPath)).status, 200);
    const restored = await readTarget();
    assert.equal(restored.approved, true);
    assert.equal(restored.rejected, false);
    assert.deepEqual(restored.capabilities, RESTRICTED_USER_CAPABILITIES);
  });

  await t.test("R3 guards reject unauthorized, self-targeted, malformed and missing-target requests", async () => {
    const before = await readTarget();
    for (const [actor, status] of [[null, 401], ["ordinary", 403], ["pending", 403], ["rejected-actor", 403]] as const) {
      // Reapply rejection because clear-rejected is intentionally a bulk recovery action.
      if (actor === "rejected-actor") await isolated.rejectUser(actor);
      assert.equal((await request(approvalPath, "PATCH", { approved: true }, actor)).status, status);
    }
    assert.equal((await request("/api/admin/users/admin/approval", "PATCH", { approved: false })).status, 400);
    assert.equal((await request("/api/admin/users/admin/approval")).status, 400);
    assert.equal((await request(approvalPath, "PATCH", { approved: "true" })).status, 400);
    assert.equal((await request("/api/admin/users/absent/approval")).status, 404);
    assert.deepEqual(await isolated.setUserApproved("absent", true), { kind: "not_found" });
    assert.deepEqual(await readTarget(), before);
    await isolated.createUserForClerkIdentity({ id: "disabled-admin", role: "Admin" }, "disabled-admin");
    assert.equal((await request("/api/admin/users/admin/approval", "PATCH", { approved: false }, "disabled-admin")).status, 403);
    // A distinct approved Admin remains subject to the final-Admin guard.
    await isolatedPool!.query(`UPDATE users SET role = 'User' WHERE id = 'admin'`);
    await isolatedPool!.query(`UPDATE users SET approved = true WHERE id = 'disabled-admin'`);
    assert.equal((await request("/api/admin/users/disabled-admin/approval", "PATCH", { approved: false }, "ordinary")).status, 403);
    assert.equal(await isolated.canRemoveAdmin("disabled-admin"), false);
    await isolatedPool!.query(`UPDATE users SET role = 'Admin' WHERE id = 'admin'`);
  });

  await t.test("R3 admission removal resets capabilities and emits authorization reduction", async () => {
    await isolated.setUserCapabilities("target", { ...RESTRICTED_USER_CAPABILITIES, exports: true });
    events.length = 0;
    const response = await request(approvalPath, "PATCH", { approved: false });
    assert.equal(response.status, 200);
    assert.equal((await readTarget()).approved, false);
    assert.deepEqual((await readTarget()).capabilities, RESTRICTED_USER_CAPABILITIES);
    assert.deepEqual(events.slice(), [["target", "approval_removed"]]);
  });

  // Hold an uncommitted competing write while the HTTP handler reads the old
  // committed row. Observe its database lock wait before committing the writer.
  // This reproduces the stale-read window deterministically, not by a sleep.
  const withInterveningWrite = async (
    update: string,
    requestOptions: { path?: string; method?: string; body?: unknown } = {},
  ) => {
    const writer = await isolatedPool!.connect();
    let pending: ReturnType<typeof request> | undefined;
    try {
      await writer.query("BEGIN");
      await writer.query(update);
      pending = request(
        requestOptions.path ?? approvalPath,
        requestOptions.method ?? "PATCH",
        requestOptions.body ?? { approved: true },
      );
      let waiting = false;
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const result = await setup.query(
          "SELECT 1 FROM pg_stat_activity WHERE application_name = $1 AND wait_event_type = 'Lock'",
          [schema],
        );
        if (result.rowCount) { waiting = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.ok(waiting, "approval must reach the competing row lock before the writer commits");
      await writer.query("COMMIT");
      return await pending;
    } finally {
      await writer.query("ROLLBACK");
      writer.release();
      if (pending) await pending;
    }
  };
  await t.test("R1 blocked repeated approval rereads a newer capability grant", async () => {
    await isolated.setUserApproved("target", true);
    const response = await withInterveningWrite(
      `UPDATE users SET capabilities = capabilities || '{"exports":true}'::jsonb WHERE id = 'target'`,
    );
    assert.equal(response.status, 200);
    assert.equal(response.body.capabilities.exports, true);
    assert.equal((await readTarget()).capabilities.exports, true);
  });
  await t.test("R2 blocked approval cannot overwrite an intervening rejection", async () => {
    const before = await readTarget();
    events.length = 0;
    const response = await withInterveningWrite(
      "UPDATE users SET approved = false, rejected = true WHERE id = 'target'",
    );
    assert.equal(response.status, 409);
    const after = await readTarget();
    assert.deepEqual(after, { ...before, approved: false, rejected: true });
    assert.deepEqual(events.slice(), []);
  });
  await t.test("R2 approval removal after a capability grant clears stale grants", async () => {
    await isolatedPool!.query(
      "UPDATE users SET approved = true, rejected = false, capabilities = $1::jsonb WHERE id = 'target'",
      [JSON.stringify({ ...RESTRICTED_USER_CAPABILITIES, exports: false })],
    );
    events.length = 0;
    const response = await withInterveningWrite(
      `UPDATE users SET capabilities = capabilities || '{"exports":true}'::jsonb WHERE id = 'target'`,
      { body: { approved: false } },
    );
    assert.equal(response.status, 200);
    const after = await readTarget();
    assert.equal(after.approved, false);
    assert.equal(after.rejected, false);
    assert.deepEqual(after.capabilities, RESTRICTED_USER_CAPABILITIES);
    assert.deepEqual(events.slice(), [["target", "approval_removed"]]);
  });
  await t.test("R2 rejection preserves a concurrent capability reduction", async () => {
    await isolatedPool!.query(
      "UPDATE users SET approved = true, rejected = false, capabilities = $1::jsonb WHERE id = 'target'",
      [JSON.stringify({ ...RESTRICTED_USER_CAPABILITIES, exports: true })],
    );
    events.length = 0;
    const response = await withInterveningWrite(
      `UPDATE users SET capabilities = capabilities || '{"exports":false}'::jsonb WHERE id = 'target'`,
      { path: "/api/admin/users/target", method: "DELETE", body: {} },
    );
    assert.equal(response.status, 200);
    const after = await readTarget();
    assert.equal(after.approved, false);
    assert.equal(after.rejected, true);
    assert.deepEqual(after.capabilities, RESTRICTED_USER_CAPABILITIES);
    assert.deepEqual(events.slice(), [["target", "account_rejected"]]);
    await isolatedPool!.query("UPDATE users SET approved = true, rejected = false WHERE id = 'target'");
  });

  const capabilityPath = "/api/admin/users/target/capabilities";
  await isolated.createUserForClerkIdentity(
    { id: "second-admin", role: "Admin", approved: true }, "second-admin",
  );

  await t.test("capability R1 disjoint concurrent HTTP edits compose from identical stale snapshots", async () => {
    for (const reductionFirst of [false, true]) {
      await isolated.setUserCapabilities("target", {
        ...RESTRICTED_USER_CAPABILITIES, exports: reductionFirst,
      });
      const prior = await readTarget();
      const snapshots: unknown[] = [];
      const getUser = authStorage.getUser;
      let release!: () => void;
      const barrier = new Promise<void>((resolve) => { release = resolve; });
      const timer = setTimeout(release, 5000);
      authStorage.getUser = async (id) => {
        const snapshot = await getUser.call(authStorage, id);
        if (id === "target") {
          snapshots.push(snapshot?.capabilities);
          if (snapshots.length === 2) release();
          await barrier;
        }
        return snapshot;
      };
      events.length = 0;
      try {
        const patches = reductionFirst
          ? [{ exports: false }, { statistics: true }]
          : [{ statistics: true }, { exports: true }];
        const responses = await Promise.all(patches.map((patch, index) =>
          request(capabilityPath, "PATCH", patch, index ? "second-admin" : "admin"),
        ));
        assert.deepEqual(responses.map((response) => response.status), [200, 200]);
        assert.deepEqual(snapshots, [prior.capabilities, prior.capabilities],
          "both real handlers must read the same stale capability object");
        const expected = {
          ...RESTRICTED_USER_CAPABILITIES, exports: !reductionFirst, statistics: true,
        };
        assert.deepEqual((await readTarget()).capabilities, expected,
          "neither a disjoint grant nor a reduction may be lost");
        assert.ok(responses.some((response) =>
          USER_CAPABILITIES.every((key) => response.body.capabilities[key] === expected[key])),
        "the final serialized save returns the composed persisted capabilities");
        assert.deepEqual(events.slice(), [
          ["target", "capabilities_changed"], ["target", "capabilities_changed"],
        ]);
      } finally {
        clearTimeout(timer);
        release();
        authStorage.getUser = getUser;
      }
    }
  });

  await t.test("capability R1 same-key concurrent updates finish in serialized response order", async () => {
    await isolated.setUserCapabilities("target", {
      ...RESTRICTED_USER_CAPABILITIES, exports: false,
    });
    const originalGetUser = authStorage.getUser;
    const originalSetCapabilities = authStorage.setUserCapabilities;
    const snapshots: unknown[] = [];
    let firstAtStorage!: () => void;
    let secondAtStorage!: () => void;
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const firstReached = new Promise<void>((resolve) => { firstAtStorage = resolve; });
    const secondReached = new Promise<void>((resolve) => { secondAtStorage = resolve; });
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const secondGate = new Promise<void>((resolve) => { releaseSecond = resolve; });
    authStorage.getUser = async (id) => {
      const user = await originalGetUser.call(authStorage, id);
      if (id === "target") snapshots.push(user?.capabilities);
      return user;
    };
    authStorage.setUserCapabilities = async (id, patch) => {
      if (patch.exports === true) {
        firstAtStorage();
        await firstGate;
      } else {
        secondAtStorage();
        await secondGate;
      }
      return originalSetCapabilities.call(authStorage, id, patch);
    };
    let first: ReturnType<typeof request> | undefined;
    let second: ReturnType<typeof request> | undefined;
    try {
      first = request(capabilityPath, "PATCH", { exports: true });
      await firstReached;
      second = request(capabilityPath, "PATCH", { exports: false }, "second-admin");
      await secondReached;
      assert.deepEqual(snapshots, [
        { ...RESTRICTED_USER_CAPABILITIES, exports: false },
        { ...RESTRICTED_USER_CAPABILITIES, exports: false },
      ], "both HTTP requests must have read the same stale capability state");
      releaseFirst();
      const firstResponse = await first;
      assert.equal(firstResponse.status, 200);
      assert.equal(firstResponse.body.capabilities.exports, true);
      releaseSecond();
      const secondResponse = await second;
      assert.equal(secondResponse.status, 200);
      assert.equal(secondResponse.body.capabilities.exports, false);
      assert.equal((await readTarget()).capabilities.exports, false,
        "the second serialized same-key write must win without applying its stale route snapshot");
      assert.deepEqual(events.slice(-2), [
        ["target", "capabilities_changed"], ["target", "capabilities_changed"],
      ]);
    } finally {
      releaseFirst();
      releaseSecond();
      authStorage.getUser = originalGetUser;
      authStorage.setUserCapabilities = originalSetCapabilities;
      if (first) await first;
      if (second) await second;
    }
  });

  await t.test("capability R2 HTTP denials preserve database state and emit no changes", async () => {
    const before = await readTarget();
    events.length = 0;
    for (const [actor, status] of [
      [null, 401], ["ordinary", 403], ["pending", 403], ["rejected-actor", 403],
    ] as const) {
      if (actor === "rejected-actor") await isolated.rejectUser(actor);
      assert.equal((await request(capabilityPath, "PATCH", { exports: false }, actor)).status, status);
      assert.deepEqual(await readTarget(), before);
    }
    for (const body of [{ unknown: true }, { exports: "true" }, { exports: null }, { exports: 1 }]) {
      assert.equal((await request(capabilityPath, "PATCH", body)).status, 400);
      assert.deepEqual(await readTarget(), before);
    }
    const admin = await isolated.getUser("admin");
    assert.equal((await request("/api/admin/users/admin/capabilities", "PATCH", { exports: false })).status, 409);
    assert.deepEqual(await isolated.getUser("admin"), admin);
    assert.equal((await request("/api/admin/users/absent/capabilities", "PATCH", { exports: true })).status, 404);
    assert.deepEqual(await isolated.setUserCapabilities("absent", { exports: true }), { kind: "not_found" });
    assert.deepEqual(events.slice(), []);
  });

  await t.test("capability R2 saved malformed values deny by default and real reductions notify", async () => {
    await isolatedPool!.query(
      "UPDATE users SET capabilities = $1::jsonb WHERE id = 'target'",
      [JSON.stringify({ exports: true, statistics: "true", photo_management: 1, unknown: true })],
    );
    events.length = 0;
    const response = await request(capabilityPath, "PATCH", { exports: false, session_create: true });
    assert.equal(response.status, 200);
    const expected = Object.fromEntries(
      USER_CAPABILITIES.map((key) => [key, key === "session_create"]),
    );
    assert.deepEqual(response.body.capabilities, expected);
    assert.deepEqual((await readTarget()).capabilities, expected);
    assert.deepEqual(events.slice(), [["target", "capabilities_changed"]]);
  });

  await t.test("capability R2 locked write rechecks Admin and missing targets after the route read", async () => {
    for (const remove of [false, true]) {
      const getUser = authStorage.getUser;
      let afterInterveningWrite: Awaited<ReturnType<typeof isolated.getUser>>;
      authStorage.getUser = async (id) => {
        const snapshot = await getUser.call(authStorage, id);
        if (id === "target") {
          await isolatedPool!.query(remove
            ? "DELETE FROM users WHERE id = 'target'"
            : "UPDATE users SET role = 'Admin' WHERE id = 'target'");
          afterInterveningWrite = await isolated.getUser("target");
        }
        return snapshot;
      };
      events.length = 0;
      try {
        const response = await request(capabilityPath, "PATCH", { exports: true });
        assert.equal(response.status, remove ? 404 : 409);
        assert.deepEqual(await isolated.getUser("target"), afterInterveningWrite!);
        assert.deepEqual(events.slice(), []);
      } finally {
        authStorage.getUser = getUser;
        if (!remove) await isolatedPool!.query("UPDATE users SET role = 'User' WHERE id = 'target'");
      }
    }
  });

  await isolated.createUserForClerkIdentity({ id: "target", approved: true }, "target");
  await t.test("capability R3 lock timeout rolls back and a later update succeeds", async () => {
    const timeoutPool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      options: `-c search_path=${schema} -c statement_timeout=10000 -c lock_timeout=250`,
      application_name: `${schema}_timeout`,
      connectionTimeoutMillis: 5000,
    });
    const timeoutStorage = new AuthStorage(drizzle(timeoutPool, { schema: databaseSchema }));
    const originalSetCapabilities = authStorage.setUserCapabilities;
    const writer = await isolatedPool!.connect();
    let inTransaction = false;
    try {
      authStorage.setUserCapabilities = timeoutStorage.setUserCapabilities.bind(timeoutStorage);
      const before = await readTarget();
      events.length = 0;
      await writer.query("BEGIN");
      inTransaction = true;
      await writer.query("UPDATE users SET first_name = 'lock-holder' WHERE id = 'target'");
      const timedOut = await request(capabilityPath, "PATCH", { exports: true });
      assert.equal(timedOut.status, 500);
      assert.deepEqual(await readTarget(), before, "the timed-out update must leave the row unchanged");
      assert.deepEqual(events.slice(), [], "a timed-out update must emit no authorization event");

      await writer.query("ROLLBACK");
      inTransaction = false;
      const recovered = await request(capabilityPath, "PATCH", { exports: true });
      assert.equal(recovered.status, 200, "a valid update must succeed after the lock is released");
      assert.equal((await readTarget()).capabilities.exports, true);
      assert.deepEqual(events.slice(), [["target", "capabilities_changed"]]);
    } finally {
      if (inTransaction) await writer.query("ROLLBACK");
      writer.release();
      authStorage.setUserCapabilities = originalSetCapabilities;
      await timeoutPool.end();
    }
  });

  await t.test("capability R3 database update failure rolls back and releases the row lock", async () => {
    await isolated.setUserCapabilities("target", {
      ...RESTRICTED_USER_CAPABILITIES, exports: false,
    });
    await setup.query(`
      CREATE FUNCTION "${schema}".reject_user_update()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'injected auth user update failure';
      END
      $$
    `);
    await setup.query(`
      CREATE TRIGGER reject_user_update
      BEFORE UPDATE ON "${schema}".users
      FOR EACH ROW EXECUTE FUNCTION "${schema}".reject_user_update()
    `);
    const before = await readTarget();
    events.length = 0;
    try {
      const failed = await request(capabilityPath, "PATCH", { exports: true });
      assert.equal(failed.status, 500);
      assert.deepEqual(await readTarget(), before, "a failed update must roll back all row changes");
      assert.deepEqual(events.slice(), [], "a failed update must emit no authorization event");
    } finally {
      await setup.query(`DROP TRIGGER reject_user_update ON "${schema}".users`);
      await setup.query(`DROP FUNCTION "${schema}".reject_user_update()`);
    }
    const recovered = await request(capabilityPath, "PATCH", { exports: true });
    assert.equal(recovered.status, 200, "a later update must succeed after transaction rollback");
    assert.equal((await readTarget()).capabilities.exports, true);
    assert.deepEqual(events.slice(), [["target", "capabilities_changed"]]);
  });

  const resetAdmins = async () => {
    // Every write in these cases is restricted to the disposable schema.
    await isolatedPool!.query("DELETE FROM users");
    for (const user of [
      { id: "admin-a", role: "Admin" as const, approved: true },
      { id: "admin-b", role: "Admin" as const, approved: true },
      { id: "pending-admin", role: "Admin" as const },
      { id: "rejected-admin", role: "Admin" as const, rejected: true },
      { id: "inconsistent-admin", role: "Admin" as const, approved: true, rejected: true },
      { id: "ordinary", approved: true },
    ]) await isolated.createUserForClerkIdentity({
      ...user, capabilities: { ...RESTRICTED_USER_CAPABILITIES, exports: true },
    }, user.id);
    events.length = 0;
  };
  const usableAdminIds = async () => {
    const result = await isolatedPool!.query(
      "SELECT id FROM users WHERE role = 'Admin' AND approved = true AND rejected = false ORDER BY id",
    );
    return result.rows.map((row) => row.id);
  };

  await t.test("final-Admin R1 storage counts usable access and denial preserves the whole row", async () => {
    await resetAdmins();
    assert.equal(await isolated.canRemoveAdmin("admin-a"), true);
    assert.equal((await isolated.setUserApproved("admin-b", false)).kind, "updated");
    assert.equal(await isolated.canRemoveAdmin("admin-a"), false);
    const before = await isolated.getUser("admin-a");
    assert.deepEqual(await isolated.setUserApproved("admin-a", false), { kind: "final_admin" });
    assert.deepEqual(await isolated.rejectUser("admin-a"), { kind: "final_admin" });
    assert.deepEqual(await isolated.getUser("admin-a"), before, "capabilities and timestamps must not change");
    assert.deepEqual(await usableAdminIds(), ["admin-a"]);
    for (const id of ["pending-admin", "rejected-admin", "inconsistent-admin", "ordinary"]) {
      assert.equal(await isolated.canRemoveAdmin(id), true, `inactive or non-Admin ${id} is not the final usable Admin`);
      assert.equal((await isolated.setUserApproved(id, false)).kind, "updated");
      assert.equal((await isolated.rejectUser(id)).kind, "updated");
    }
    assert.deepEqual(await isolated.rejectUser("absent"), { kind: "not_found" });
    assert.deepEqual(await isolated.setUserApproved("absent", false), { kind: "not_found" });
    assert.deepEqual(await usableAdminIds(), ["admin-a"]);
  });

  await t.test("final-Admin R1 HTTP preserves self-target and ordinary reduction behavior", async () => {
    await resetAdmins();
    const before = await isolated.getUser("admin-a");
    for (const method of ["PATCH", "DELETE"]) {
      const suffix = method === "PATCH" ? "/approval" : "";
      assert.equal((await request(`/api/admin/users/admin-a${suffix}`, method, { approved: false }, "admin-a")).status, 400);
      assert.deepEqual(await isolated.getUser("admin-a"), before);
      assert.equal((await request(`/api/admin/users/absent${suffix}`, method, { approved: false }, "admin-a")).status, 404);
    }
    assert.deepEqual(events.slice(), []);
    assert.equal((await request("/api/admin/users/ordinary/approval", "PATCH", { approved: false }, "admin-a")).status, 200);
    assert.equal((await isolated.getUser("ordinary"))?.approved, false);
    assert.equal((await request("/api/admin/users/ordinary", "DELETE", {}, "admin-a")).status, 200);
    assert.equal((await isolated.getUser("ordinary"))?.rejected, true);
    assert.deepEqual(await usableAdminIds(), ["admin-a", "admin-b"]);
  });

  // Both actors must pass real persisted admission before either reduction
  // commits. A transaction-held advisory barrier makes this deterministic.
  // Observe database waits rather than depending on request timing or sleeps.
  for (const [firstMethod, secondMethod] of [
    ["PATCH", "PATCH"], ["DELETE", "DELETE"], ["PATCH", "DELETE"], ["DELETE", "PATCH"],
  ] as const) {
    await t.test(`final-Admin R2 overlapping HTTP ${firstMethod}/${secondMethod} preserves usable access`, async () => {
      await resetAdmins();
      const beforeA = await isolated.getUser("admin-a");
      const barrier = await isolatedPool!.connect();
      const pending: Array<ReturnType<typeof request>> = [];
      const waitForReductions = async (expected: number) => {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          const waiting = await setup.query(
            `SELECT count(*)::int AS count FROM pg_stat_activity
             WHERE application_name = $1 AND wait_event_type = 'Lock' AND wait_event = 'advisory'`,
            [schema],
          );
          if (waiting.rows[0].count === expected) return;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        assert.fail(`${expected} reductions must reach the database serialization barrier`);
      };
      const start = (target: string, actor: string, method: string) => request(
        `/api/admin/users/${target}${method === "PATCH" ? "/approval" : ""}`,
        method, { approved: false }, actor,
      );
      try {
        await barrier.query("BEGIN");
        await barrier.query("SELECT pg_advisory_xact_lock(hashtext('master-reel-counter-usable-admin'))");
        pending.push(start("admin-b", "admin-a", firstMethod));
        await waitForReductions(1);
        pending.push(start("admin-a", "admin-b", secondMethod));
        await waitForReductions(2);
        await barrier.query("COMMIT");
        const [first, second] = await Promise.all(pending);
        assert.equal(first.status, 200);
        assert.equal(second.status, 409);
        assert.equal(second.body.message, secondMethod === "PATCH"
          ? "Cannot disable the final Admin" : "Cannot remove the final Admin");
        assert.deepEqual(await isolated.getUser("admin-a"), beforeA, "denial must not write any fields");
        assert.deepEqual(await usableAdminIds(), ["admin-a"]);
        const reduced = await isolated.getUser("admin-b");
        assert.equal(reduced?.approved, false);
        assert.equal(reduced?.rejected, firstMethod === "DELETE");
        if (firstMethod === "PATCH") assert.deepEqual(reduced?.capabilities, RESTRICTED_USER_CAPABILITIES);
        assert.deepEqual(events.slice(), [["admin-b", firstMethod === "PATCH" ? "approval_removed" : "account_rejected"]]);
      } finally {
        await barrier.query("ROLLBACK");
        barrier.release();
        await Promise.allSettled(pending);
      }
    });
  }
});

describe("Clerk identity and approval regression guard", () => {
  test("identity-link migration applies and rolls back against PostgreSQL", async () => {
    const migration = readFileSync(
      new URL("../../migrations/0026_add_users_clerk_user_id.sql", import.meta.url),
      "utf8",
    );
    const rollback = readFileSync(
      new URL("../../migrations/rollback/0026_add_users_clerk_user_id.sql", import.meta.url),
      "utf8",
    );
    const client = await pool.connect();
    const schema = `clerk_mapping_test_${process.pid}`;
    try {
      await client.query("BEGIN");
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(`SET LOCAL search_path TO "${schema}"`);
      await client.query('CREATE TABLE "users" ("id" varchar PRIMARY KEY)');
      await client.query(migration);
      await client.query(
        `INSERT INTO "users" ("id", "clerk_user_id") VALUES ('one', 'user_same')`,
      );
      await client.query("SAVEPOINT duplicate_mapping");
      await assert.rejects(
        client.query(
          `INSERT INTO "users" ("id", "clerk_user_id") VALUES ('two', 'user_same')`,
        ),
        /unique/i,
      );
      await client.query("ROLLBACK TO SAVEPOINT duplicate_mapping");
      await client.query(rollback);
      const columns = await client.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'users'`,
        [schema],
      );
      assert.deepEqual(columns.rows.map(({ column_name }) => column_name), ["id"]);

      await client.query(
        `ALTER TABLE "users"
         ADD COLUMN "clerk_user_id" varchar
         CONSTRAINT "users_clerk_user_id_unique" UNIQUE`,
      );
      await client.query(rollback);
      const constraintColumns = await client.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = 'users'`,
        [schema],
      );
      assert.deepEqual(
        constraintColumns.rows.map(({ column_name }) => column_name),
        ["id"],
      );
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
    }
  });

  test("keeps concurrent bind and create operations to one immutable Clerk mapping", async () => {
    const suffix = `${process.pid}_${randomUUID().replaceAll("-", "")}`;
    const testSchema = `clerk_race_${suffix}`;
    const legacyUserId = `clerk-race-legacy-${suffix}`;
    const createdUserId = `clerk-race-created-${suffix}`;
    const clerkUserId = `user_clerk-race-${suffix}`;
    const migration = readFileSync(
      new URL("../../migrations/0026_add_users_clerk_user_id.sql", import.meta.url),
      "utf8",
    );
    const capabilitiesMigration = readFileSync(
      new URL("../../migrations/0027_add_user_capabilities.sql", import.meta.url),
      "utf8",
    );
    const setupClient = await pool.connect();
    let isolatedPool: pg.Pool | undefined;

    try {
      await setupClient.query("BEGIN");
      await setupClient.query(`CREATE SCHEMA "${testSchema}"`);
      await setupClient.query(`SET LOCAL search_path TO "${testSchema}"`);
      await setupClient.query(`
        CREATE TABLE "users" (
          "id" varchar PRIMARY KEY,
          "email" varchar,
          "first_name" varchar,
          "last_name" varchar,
          "profile_image_url" varchar,
          "custom_avatar_key" varchar,
          "approved" boolean NOT NULL DEFAULT false,
          "rejected" boolean NOT NULL DEFAULT false,
          "role" text NOT NULL DEFAULT 'User',
          "created_at" timestamp DEFAULT now(),
          "updated_at" timestamp DEFAULT now()
        )
      `);
      await setupClient.query(migration);
      await setupClient.query('ALTER TABLE users RENAME COLUMN clerk_user_id TO clerk_identity_id');
      await setupClient.query(capabilitiesMigration);
      await setupClient.query("COMMIT");

      isolatedPool = new pg.Pool({
        connectionString: process.env.DATABASE_URL,
        options: `-c search_path="${testSchema}"`,
      });
      const isolatedDb = drizzle(isolatedPool, { schema: databaseSchema });
      const isolatedAuthStorage = new AuthStorage(isolatedDb);
      await isolatedAuthStorage.createUserIfMissing({ id: legacyUserId });

      const outcomes = await Promise.allSettled([
        isolatedAuthStorage.bindClerkUserId(legacyUserId, clerkUserId),
        isolatedAuthStorage.createUserForClerkIdentity({ id: createdUserId }, clerkUserId),
      ]);
      const fulfilled = outcomes.filter(
        (outcome): outcome is PromiseFulfilledResult<User | undefined> => outcome.status === "fulfilled",
      );
      const rejected = outcomes.filter(
        (outcome): outcome is PromiseRejectedResult => outcome.status === "rejected",
      );

      assert.equal(fulfilled.length, 1, "exactly one competing mapping operation must win");
      assert.equal(rejected.length, 1, "the conflicting operation must fail closed");

      const mappings = await isolatedPool.query(
        `SELECT id, clerk_identity_id
         FROM "users"
         WHERE clerk_identity_id = $1`,
        [clerkUserId],
      );
      assert.equal(mappings.rowCount, 1, "the Clerk identity must have one local mapping");
      assert.ok(
        [legacyUserId, createdUserId].includes(mappings.rows[0].id),
        "the winning mapping must point to one of the competing local accounts",
      );
      assert.equal(mappings.rows[0].clerk_identity_id, clerkUserId);
    } finally {
      await isolatedPool?.end().catch(() => {});
      await setupClient.query("ROLLBACK").catch(() => {});
      await setupClient.query(`DROP SCHEMA IF EXISTS "${testSchema}" CASCADE`);
      setupClient.release();
    }
  });

  test("ordinary account writes discard hostile Clerk identity linkage", () => {
    const sanitized = sanitizeUserProfileWrite({
      id: "local-id",
      firstName: "Pat",
      clerkUserId: "user_hostile",
    } as any);
    assert.deepEqual(sanitized, {
      id: "local-id",
      email: undefined,
      firstName: "Pat",
      lastName: undefined,
      profileImageUrl: undefined,
      customAvatarKey: undefined,
      approved: undefined,
      rejected: undefined,
      role: undefined,
      capabilities: undefined,
      createdAt: undefined,
      updatedAt: undefined,
    });
    assert.equal("clerkUserId" in sanitized, false);
  });

  test("resolves a persisted native Clerk mapping without loading the Clerk profile", async () => {
    const originalGetByClerkId = authStorage.getUserByClerkUserId;
    let profileLoads = 0;
    authStorage.getUserByClerkUserId = async () => ({
      id: "legacy-local-id",
      clerkUserId: "user_native-id",
    } as any);

    try {
      const resolved = await resolveClerkAccount("user_native-id", async () => {
        profileLoads++;
        throw new Error("Clerk Users API must not be called");
      });
      assert.equal(resolved.userId, "legacy-local-id");
      assert.equal(resolved.identityBinding, "clerk-external-id");
      assert.equal(profileLoads, 0);
    } finally {
      authStorage.getUserByClerkUserId = originalGetByClerkId;
    }
  });

  test("verified alias recovery uses the persisted mapping without Clerk profile access", async () => {
    const originalGetByClerkId = authStorage.getUserByClerkUserId;
    authStorage.getUserByClerkUserId = async () => ({
      id: "legacy-local-id",
      clerkUserId: "user_native-id",
    } as any);
    try {
      assert.deepEqual(
        await getPersistedIdentityAliases("user_native-id", "legacy-local-id"),
        ["user_native-id"],
      );
      assert.deepEqual(
        await getPersistedIdentityAliases("user_native-id", "different-local-id"),
        [],
      );
    } finally {
      authStorage.getUserByClerkUserId = originalGetByClerkId;
    }
  });

  test("persists a legacy mapping only from Clerk's verified external ID", async () => {
    const originalGetByClerkId = authStorage.getUserByClerkUserId;
    const originalGetUser = authStorage.getUser;
    const originalBind = authStorage.bindClerkUserId;
    const bindings: Array<[string, string]> = [];
    authStorage.getUserByClerkUserId = async () => undefined;
    authStorage.getUser = async (id) => id === "verified-legacy-id"
      ? { id, clerkUserId: null } as any
      : undefined;
    authStorage.bindClerkUserId = async (id, clerkUserId) => {
      bindings.push([id, clerkUserId]);
      return { id, clerkUserId } as any;
    };

    try {
      const resolved = await resolveClerkAccount("user_native-id", async () => ({
        id: "user_native-id",
        externalId: "verified-legacy-id",
      }));
      assert.equal(resolved.userId, "verified-legacy-id");
      assert.deepEqual(bindings, [["verified-legacy-id", "user_native-id"]]);
    } finally {
      authStorage.getUserByClerkUserId = originalGetByClerkId;
      authStorage.getUser = originalGetUser;
      authStorage.bindClerkUserId = originalBind;
    }
  });

  test("rejects a conflicting immutable Clerk mapping", async () => {
    const originalGetByClerkId = authStorage.getUserByClerkUserId;
    const originalGetUser = authStorage.getUser;
    const originalBind = authStorage.bindClerkUserId;
    authStorage.getUserByClerkUserId = async () => undefined;
    authStorage.getUser = async () => ({ id: "legacy-id", clerkUserId: "user_other" } as any);
    authStorage.bindClerkUserId = async () => undefined;

    try {
      await assert.rejects(
        resolveClerkAccount("user_native-id", async () => ({
          id: "user_native-id",
          externalId: "legacy-id",
        })),
        /already linked/,
      );
    } finally {
      authStorage.getUserByClerkUserId = originalGetByClerkId;
      authStorage.getUser = originalGetUser;
      authStorage.bindClerkUserId = originalBind;
    }
  });

  test("keeps missing local users distinct from provisioned approval states", () => {
    assert.deepEqual(classifyAuthUserLookup({ claims: { sub: "missing" } }, undefined), {
      kind: "not_provisioned",
    });
    assert.equal(
      classifyAuthUserLookup(
        { claims: { sub: "pending" } },
        { id: "pending", approved: false, rejected: false } as any,
      ).kind,
      "user",
    );
  });

  test("initial Admin promotion trusts legacy and Clerk external bindings, never native Clerk", () => {
    const base = {
      existing: { role: "Admin" },
      userId: "legacy-owner-subject",
      username: "dan",
      replOwner: "dan",
      binding: "legacy-claim" as const,
    };
    assert.equal(isProtectedOwnerIdentity(base), true);
    assert.equal(
      isProtectedOwnerIdentity({ ...base, binding: "clerk-external-id" }),
      true,
    );
    assert.equal(
      isProtectedOwnerIdentity({ ...base, binding: "native-clerk" }),
      false,
    );
    assert.equal(isProtectedOwnerIdentity({ ...base, existing: undefined }), false);
    assert.equal(isProtectedOwnerIdentity({ ...base, userId: "user_new-clerk-id" }), false);
    assert.equal(isProtectedOwnerIdentity({ ...base, username: "someone-else" }), false);
    assert.equal(isProtectedOwnerIdentity({ ...base, existing: { role: "User" } }), true);
    assert.equal(
      isProtectedOwnerIdentity({ ...base, binding: "clerk-external-id" }),
      true,
    );
    assert.equal(
      isProtectedOwnerIdentity({ ...base, binding: "native-clerk" }),
      false,
    );
  });

  test("Admin authorization trusts only persisted role, never username claims", () => {
    assert.equal(isAdminIdentity({ role: "Admin", claims: { username: "dan" } }), true);
    assert.equal(isAdminIdentity({ role: "User", claims: { username: "dan" } }), false);
    assert.equal(isAdminIdentity({ claims: { username: "dan" } }), false);
  });

  test("approval rejects missing identity and remains separate from role", async () => {
    assert.equal(await isIdentityApproved({ role: "Admin" }), false);
    assert.equal(await isIdentityApproved({}), false);
  });

  test("exposes stable authorization outcomes for pending, rejected, and changed identities", async () => {
    const originalGetUser = authStorage.getUser;
    const records = new Map([
      ["pending-user", { approved: false, rejected: false }],
      ["rejected-user", { approved: false, rejected: true }],
      ["approved-user", { approved: true, rejected: false }],
    ]);
    authStorage.getUser = async (userId: string) => records.get(userId) as any;

    try {
      assert.equal(
        await getIdentityAuthorizationOutcome({ claims: { sub: "pending-user" } }),
        "pending",
      );
      assert.equal(
        await getIdentityAuthorizationOutcome({ claims: { sub: "rejected-user" } }),
        "rejected",
      );
      assert.equal(
        await getIdentityAuthorizationOutcome({ claims: { sub: "approved-user" } }),
        "approved",
      );
      assert.equal(await getIdentityAuthorizationOutcome(undefined), "identity_changed");
    } finally {
      authStorage.getUser = originalGetUser;
    }
  });

  test("rejects pending and rejected collaborators from WebSocket authorization", async () => {
    const originalGetUser = authStorage.getUser;
    const records = new Map([
      ["pending-user", { approved: false, rejected: false }],
      ["rejected-user", { approved: false, rejected: true }],
      ["approved-user", { approved: true, rejected: false }],
    ]);
    authStorage.getUser = async (userId: string) => records.get(userId) as any;

    try {
      assert.equal(
        await isWebSocketIdentityAuthorized({ claims: { sub: "pending-user" } }),
        false,
      );
      assert.equal(
        await isWebSocketIdentityAuthorized({ claims: { sub: "rejected-user" } }),
        false,
      );
      assert.equal(
        await isWebSocketIdentityAuthorized({ claims: { sub: "approved-user" } }),
        true,
      );
      assert.equal(await isWebSocketIdentityAuthorized({ claims: { sub: "missing-user" }, role: "Admin" }), false);
    } finally {
      authStorage.getUser = originalGetUser;
    }
  });

  test("fails WebSocket revalidation after a connected collaborator is rejected", async () => {
    const originalGetUser = authStorage.getUser;
    let rejected = false;
    authStorage.getUser = async () => ({
      id: "collaborator-user",
      approved: !rejected,
      rejected,
    } as User);

    try {
      const connectedUser = { claims: { sub: "collaborator-user" } };
      assert.equal(await isWebSocketIdentityAuthorized(connectedUser), true);
      rejected = true;
      assert.equal(
        await isWebSocketIdentityAuthorized({ claims: { sub: "collaborator-user" } }, connectedUser),
        false,
      );
    } finally {
      authStorage.getUser = originalGetUser;
    }
  });

  test("approval middleware blocks pending/rejected photo viewers but admits approved collaborators", async () => {
    const originalGetUser = authStorage.getUser;
    const records = new Map([
      ["pending-photo-user", { approved: false, rejected: false }],
      ["rejected-photo-user", { approved: false, rejected: true }],
      ["approved-photo-user", { approved: true, rejected: false }],
    ]);
    authStorage.getUser = async (userId: string) => records.get(userId) as any;

    try {
      const run = async (user: any) => {
        let nextCalled = false;
        let statusCode = 0;
        let body: any;
        await isApproved(
          { user } as any,
          {
            status(code: number) {
              statusCode = code;
              return this;
            },
            json(value: any) {
              body = value;
              return this;
            },
          } as any,
          () => { nextCalled = true; },
        );
        return { nextCalled, statusCode, body };
      };

      for (const userId of ["pending-photo-user", "rejected-photo-user"]) {
        const result = await run({ claims: { sub: userId } });
        assert.equal(result.nextCalled, false);
        assert.equal(result.statusCode, 403);
        assert.deepEqual(result.body, { message: "pending_approval" });
      }
      assert.deepEqual(await run({ claims: { sub: "approved-photo-user" }}), {
        nextCalled: true,
        statusCode: 0,
        body: undefined,
      });
      assert.equal((await run({ claims: { sub: "approved-photo-user" }, role: "Admin" })).nextCalled, true);
    } finally {
      authStorage.getUser = originalGetUser;
    }
  });

  test("protected object route wires local approval after authentication", () => {
    const app = express();
    registerObjectStorageRoutes(app);
    const router = (app as any).router ?? (app as any)._router;
    const routeLayer = router.stack.find(
      (layer: any) => layer.route?.path === "/objects/{*objectPath}",
    );
    assert.ok(routeLayer, "protected object route should be registered");
    assert.deepEqual(
      routeLayer.route.stack.slice(0, 2).map((layer: any) => layer.handle.name),
      ["isAuthenticated", "isApproved"],
    );
  });
});

describe("protected sign-in return paths", () => {
  test("allows only known internal destinations", () => {
    for (const path of ["/session/42", "/join/invite-token", "/settings", "/stats", "/help"]) {
      assert.equal(getSafeReturnPath(path), path);
    }
    assert.equal(getSafeReturnPath("https://evil.example/session/42"), null);
    assert.equal(getSafeReturnPath("//evil.example/session/42"), null);
    assert.equal(getSafeReturnPath("/api/auth/user"), null);
    assert.equal(getSafeReturnPath("/join/token/extra"), null);
  });

  test("encodes a validated destination without exposing arbitrary query values", () => {
    assert.equal(
      buildSignInPath("/session/42?tab=photos", "/app"),
      "/app/sign-in?redirect_url=%2Fsession%2F42%3Ftab%3Dphotos",
    );
    assert.equal(buildSignInPath("https://evil.example", "/app"), "/app/sign-in");
  });
});

describe("scan result persistence contract", () => {
  test("returns an explicit retryable response when persistence fails", () => {
    let statusCode: number | undefined;
    let body: unknown;
    const response = {
      status(code: number) {
        statusCode = code;
        return {
          json(payload: unknown) {
            body = payload;
            return payload;
          },
        };
      },
    } as any;

    respondWithScanResultsPersistenceFailure(response);

    assert.equal(statusCode, 503);
    assert.deepEqual(body, SCAN_RESULTS_PERSISTENCE_ERROR);
    assert.equal((body as any).retryable, true);
    assert.equal((body as any).code, "scan_results_persistence");
  });
});

function getDirective(header: string, directive: string): string {
  const value = header
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${directive} `));
  assert.ok(value, `CSP should include ${directive}`);
  return value;
}

async function getSecurityHeaders(isProduction: boolean): Promise<http.IncomingHttpHeaders> {
  const app = express();
  app.use(helmet(createSecurityHeadersOptions(isProduction)));
  app.get("/", (_req, res) => {
    res.type("html").send(
      '<div id="root"></div><script type="module" src="/src/main.tsx"></script>',
    );
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");

  try {
    const response = await new Promise<{ headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      const request = http.get(
        { hostname: "127.0.0.1", port: address.port, path: "/" },
        (incoming) => {
          incoming.resume();
          incoming.on("end", () => resolve({ headers: incoming.headers }));
        },
      );
      request.on("error", reject);
    });
    return response.headers;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("Content Security Policy", () => {
  test("production script-src is an exact Clerk and app allow-list", async () => {
    const csp = (await getSecurityHeaders(true))["content-security-policy"];
    if (typeof csp !== "string") {
      assert.fail("response should include a string Content-Security-Policy header");
    }
    assert.equal(
      getDirective(csp, "script-src"),
      "script-src 'self' https://frontend-api.clerk.dev https://*.clerk.accounts.dev https://challenges.cloudflare.com https://*.protect.clerk.com",
    );
    const scriptSrc = getDirective(csp, "script-src");
    assert.doesNotMatch(scriptSrc, /unsafe-eval/);
    assert.doesNotMatch(scriptSrc, /unsafe-inline/);
    assert.doesNotMatch(scriptSrc, /(^| )https:(;|$)/);
    assert.match(csp, /style-src[^;]*'unsafe-inline'/);
    assert.match(csp, /frame-src[^;]*https:\/\/challenges\.cloudflare\.com/);
  });

  test("development adds only Vite's eval allowance to the same explicit sources", async () => {
    const csp = (await getSecurityHeaders(false))["content-security-policy"];
    if (typeof csp !== "string") {
      assert.fail("response should include a string Content-Security-Policy header");
    }
    assert.equal(
      getDirective(csp, "script-src"),
      "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://frontend-api.clerk.dev https://*.clerk.accounts.dev https://challenges.cloudflare.com https://*.protect.clerk.com",
    );
    assert.match(getDirective(csp, "script-src"), /unsafe-inline/);
    assert.match(csp, /style-src[^;]*'unsafe-inline'/);
  });

  test("allows Clerk OAuth popups to communicate with the app window", async () => {
    const headers = await getSecurityHeaders(false);
    assert.equal(
      headers["cross-origin-opener-policy"],
      "same-origin-allow-popups",
    );
  });

  test("the managed-Clerk entry page uses an external module script allowed by self", () => {
    const entryPage = readFileSync(
      new URL("../../client/index.html", import.meta.url),
      "utf8",
    );
    assert.match(entryPage, /<script type="module" src="\/src\/main\.tsx"><\/script>/);
    assert.doesNotMatch(entryPage, /<script(?![^>]*\bsrc=)[^>]*>/);
  });
});

describe("pre-authentication WebSocket message limits", () => {
  test("bounds retained message count during unresolved authentication", () => {
    const buffer = new PreAuthWebSocketBuffer<Buffer>();
    const payload = Buffer.from('{"type":"ping"}');

    for (let index = 0; index < PRE_AUTH_WEBSOCKET_LIMITS.maxMessages; index += 1) {
      assert.equal(buffer.enqueue(payload, payload.byteLength), "accepted");
    }
    assert.equal(buffer.enqueue(payload, payload.byteLength), "message_limit");
    assert.equal(buffer.retainedMessageCount, PRE_AUTH_WEBSOCKET_LIMITS.maxMessages);
    assert.equal(
      buffer.retainedBytes,
      PRE_AUTH_WEBSOCKET_LIMITS.maxMessages * payload.byteLength,
    );
  });

  test("rejects oversized frames and aggregate byte overflow without retaining them", () => {
    const buffer = new PreAuthWebSocketBuffer<Buffer>({
      maxMessages: 10,
      maxAggregateBytes: 10,
      maxPayloadBytes: 6,
    });

    assert.equal(buffer.enqueue(Buffer.alloc(7), 7), "payload_limit");
    assert.equal(buffer.retainedMessageCount, 0);
    assert.equal(buffer.enqueue(Buffer.alloc(6), 6), "accepted");
    assert.equal(buffer.enqueue(Buffer.alloc(5), 5), "aggregate_limit");
    assert.equal(buffer.retainedMessageCount, 1);
    assert.equal(buffer.retainedBytes, 6);
  });

  test("timeout releases retained frames and late authentication cannot process them", async () => {
    const buffer = new PreAuthWebSocketBuffer<Buffer>();
    const processed: string[] = [];
    buffer.enqueue(Buffer.from("queued"), 6);

    await new Promise<void>((resolve) => {
      setTimeout(() => {
        buffer.release();
        resolve();
      }, 1);
    });

    assert.equal(
      await buffer.drain((message) => { processed.push(message.toString()); }, () => true),
      false,
    );
    assert.deepEqual(processed, []);
    assert.equal(buffer.retainedMessageCount, 0);
    assert.equal(buffer.retainedBytes, 0);
  });

  test("disconnect during authentication releases frames and blocks late resolution", async () => {
    const buffer = new PreAuthWebSocketBuffer<Buffer>();
    const processed: string[] = [];
    buffer.enqueue(Buffer.from("join"), 4);
    buffer.release();

    assert.equal(
      await buffer.drain((message) => { processed.push(message.toString()); }, () => false),
      false,
    );
    assert.deepEqual(processed, []);
    assert.equal(buffer.isAccepting, false);
  });

  test("authenticated sockets drain valid join and ping frames in order", async () => {
    const buffer = new PreAuthWebSocketBuffer<Buffer>();
    const processed: string[] = [];
    const messages = [
      Buffer.from('{"type":"join","sessionId":42}'),
      Buffer.from('{"type":"ping"}'),
    ];
    for (const message of messages) {
      assert.equal(buffer.enqueue(message, message.byteLength), "accepted");
    }

    assert.equal(
      await buffer.drain((message) => { processed.push(message.toString()); }, () => true),
      true,
    );
    assert.deepEqual(processed, messages.map((message) => message.toString()));
    assert.equal(buffer.retainedMessageCount, 0);
    assert.equal(buffer.retainedBytes, 0);
  });

  test("stops draining queued operations after the socket closes", async () => {
    const buffer = new PreAuthWebSocketBuffer<Buffer>();
    const processed: string[] = [];
    let open = true;
    buffer.enqueue(Buffer.from("first"), 5);
    buffer.enqueue(Buffer.from("second"), 6);

    assert.equal(
      await buffer.drain((message) => {
        processed.push(message.toString());
        open = false;
      }, () => open),
      false,
    );
    assert.deepEqual(processed, ["first"]);
    assert.equal(buffer.retainedMessageCount, 0);
  });
});

describe("RealtimeAuthorizationTracker", () => {
  function fixture(t: TestContext) {
    const makeSocket = () => ({
      readyState: 1,
      messages: [] as any[],
      closes: [] as Array<{ code: number; reason: string }>,
      send(data: string) { this.messages.push(JSON.parse(data)); },
      // Intentionally keep readyState OPEN to exercise the revocation latch
      // independently of ws.close()'s synchronous transition to CLOSING.
      close(code: number, reason: string) { this.closes.push({ code, reason }); },
    });
    type Socket = ReturnType<typeof makeSocket>;
    type Info = { sessionId: number | null; userId: string | null; role: string | null; revoked?: boolean };
    const rooms = new Map<number, Set<Socket>>();
    const users = new Map<Socket, Info>();
    const accounts = new Map<string, { approved: boolean; rejected: boolean }>([
      ["affected", { approved: true, rejected: false }],
      ["other", { approved: true, rejected: false }],
    ]);
    t.mock.method(authStorage, "getUser", async (userId: string) => accounts.get(userId));
    const options = {
      sessionRooms: rooms,
      socketUsers: users,
      openReadyState: 1,
      authorization: new RealtimeAuthorizationTracker(),
      authorizeSession: async (_sessionId: number, _userId: string): Promise<{ role: string } | null> => ({ role: "owner" }),
      accountOutcome: (userId: string) => getIdentityAuthorizationOutcome({ claims: { sub: userId } }),
      broadcastPresence: (_sessionId: number) => {},
    };
    const connect = (userId = "affected") => {
      const socket = makeSocket();
      users.set(socket, { sessionId: null, userId, role: null });
      return socket;
    };
    const broadcast = () => broadcastRealtimeRoom(rooms, 42, { type: "protected-update" }, 1);
    return { rooms, users, accounts, options, connect, broadcast };
  }

  for (const outcome of ["account_rejected", "approval_removed"] as const) {
    test(`${outcome} closes joined and unjoined sockets and excludes later broadcasts without affecting another account`, async (t) => {
      const f = fixture(t);
      const joined = f.connect();
      const unjoined = f.connect();
      const other = f.connect("other");
      await joinRealtimeRoom(joined, 42, f.options);
      await joinRealtimeRoom(other, 42, f.options);
      f.accounts.set("affected", { approved: false, rejected: outcome === "account_rejected" });
      evictUserSockets(f.rooms, f.users, "affected", 1, outcome, outcome);
      for (const socket of [joined, unjoined]) {
        assert.deepEqual(socket.closes, [{ code: 1008, reason: outcome }]);
        assert.equal(socket.messages.at(-1)?.outcome, outcome);
        assert.equal(f.users.get(socket)?.sessionId, null);
      }
      await joinRealtimeRoom(unjoined, 42, f.options);
      f.broadcast();
      assert.deepEqual([...f.rooms.get(42)!], [other]);
      assert.equal(unjoined.messages.some(m => m.type === "joined"), false);
      assert.equal(joined.messages.some(m => m.type === "protected-update"), false);
      assert.equal(unjoined.messages.some(m => m.type === "protected-update"), false);
      assert.equal(other.messages.at(-1)?.type, "protected-update");
      assert.equal(other.closes.length, 0);
    });

    for (const boundary of ["session", "account"] as const) {
      test(`${outcome} during delayed ${boundary} authorization cannot restore room access`, async (t) => {
        const f = fixture(t);
        const affected = f.connect();
        const other = f.connect("other");
        await joinRealtimeRoom(other, 42, f.options);
        let release!: () => void;
        let started!: () => void;
        const pending = new Promise<void>(resolve => { release = resolve; });
        const entered = new Promise<void>(resolve => { started = resolve; });
        if (boundary === "session") {
          f.options.authorizeSession = async () => {
            started();
            await pending;
            return { role: "editor" };
          };
        } else {
          f.options.accountOutcome = async () => {
            started();
            await pending;
            return "approved"; // A stale read must not override local revocation.
          };
        }
        const join = joinRealtimeRoom(affected, 42, f.options);
        await entered;
        evictUserSockets(f.rooms, f.users, "affected", 1, outcome, outcome);
        release();
        await join;
        assert.equal(affected.messages.some(m => m.type === "joined"), false);
        assert.equal(f.users.get(affected)?.sessionId, null);
        assert.deepEqual([...f.rooms.get(42)!], [other]);
        f.broadcast();
        assert.equal(affected.messages.some(m => m.type === "protected-update"), false);
        assert.equal(other.messages.at(-1)?.type, "protected-update");
        assert.equal(other.closes.length, 0);
      });
    }
  }

  for (const state of ["pending", "rejected", "missing"] as const) {
    test(`fresh account admission denies ${state} even when session access allows ownership`, async (t) => {
      const f = fixture(t);
      const socket = f.connect();
      if (state === "missing") f.accounts.delete("affected");
      else f.accounts.set("affected", { approved: false, rejected: state === "rejected" });
      await joinRealtimeRoom(socket, 42, f.options);
      assert.equal(socket.closes[0]?.code, 1008);
      assert.equal(socket.messages[0]?.outcome, state === "missing" ? "identity_changed" : state);
      assert.equal(f.rooms.size, 0);
      assert.equal(socket.messages.some(m => m.type === "joined"), false);
    });
  }

  for (const lifecycle of ["closing", "closed", "removed", "replaced"] as const) {
    test(`a ${lifecycle} socket cannot be inserted after delayed authorization`, async (t) => {
      const f = fixture(t);
      const socket = f.connect();
      let release!: () => void;
      f.options.authorizeSession = () => new Promise(resolve => {
        release = () => resolve({ role: "owner" });
      });
      const join = joinRealtimeRoom(socket, 42, f.options);
      if (lifecycle === "closing") socket.readyState = 2;
      if (lifecycle === "closed") socket.readyState = 3;
      if (lifecycle === "removed") f.users.delete(socket);
      if (lifecycle === "replaced") f.users.set(socket, { sessionId: null, userId: "other", role: null });
      release();
      await join;
      assert.equal(f.rooms.size, 0);
      assert.equal(socket.messages.length, 0);
    });
  }

  test("session invalidation during account admission still rechecks collaborator access", async (t) => {
    const f = fixture(t);
    const socket = f.connect();
    let allowed = true;
    let calls = 0;
    let release!: () => void;
    let started!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    const pending = new Promise<void>(resolve => { release = resolve; });
    f.options.authorizeSession = async () => { calls++; return allowed ? { role: "editor" } : null; };
    f.options.accountOutcome = async () => { started(); await pending; return "approved"; };
    const join = joinRealtimeRoom(socket, 42, f.options);
    await entered;
    allowed = false;
    f.options.authorization.invalidate(42);
    release();
    await join;
    assert.equal(calls, 2);
    assert.equal(socket.messages[0]?.outcome, "denied_join");
    assert.equal(socket.closes[0]?.code, 1008);
    assert.equal(f.rooms.size, 0);
  });

  test("approved owner and collaborator joins preserve room switching and permission denial", async (t) => {
    const f = fixture(t);
    const owner = f.connect();
    const collaborator = f.connect("other");
    f.options.authorizeSession = async (sessionId, userId) =>
      sessionId === 99 ? null : { role: userId === "affected" ? "owner" : "viewer" };
    await joinRealtimeRoom(owner, 41, f.options);
    await joinRealtimeRoom(owner, 42, f.options);
    await joinRealtimeRoom(collaborator, 42, f.options);
    assert.equal(f.rooms.has(41), false);
    assert.equal(f.users.get(owner)?.role, "owner");
    assert.equal(f.users.get(collaborator)?.role, "viewer");
    f.broadcast();
    assert.equal(owner.messages.at(-1)?.type, "protected-update");
    assert.equal(collaborator.messages.at(-1)?.type, "protected-update");
    const denied = f.connect();
    await joinRealtimeRoom(denied, 99, f.options);
    assert.equal(denied.messages[0]?.outcome, "denied_join");
    assert.equal(f.rooms.has(99), false);
  });

  test("evicts every socket for the affected user without removing other collaborators", () => {
    const sent: string[] = [];
    const affected = {
      readyState: 1,
      send: (data: string) => sent.push(data),
      closeCode: 0,
      closeReason: "",
      close(code: number, reason: string) {
        this.closeCode = code;
        this.closeReason = reason;
      },
    };
    const unaffected = {
      readyState: 1,
      send: (_data: string) => {},
      close: (_code: number, _reason: string) => {},
    };
    const rooms = new Map([[42, new Set([affected, unaffected])]]);
    const users = new Map([
      [affected, { sessionId: 42, userId: "revoked-user", role: "editor" }],
      [unaffected, { sessionId: 42, userId: "other-user", role: "viewer" }],
    ]);

    evictSessionUserSockets(rooms, users, 42, "revoked-user", 1, "Session access revoked");

    assert.deepEqual([...rooms.get(42)!], [unaffected]);
    assert.deepEqual(users.get(affected), { sessionId: null, userId: "revoked-user", role: null });
    assert.deepEqual(JSON.parse(sent[0]), {
      type: "authorization_changed",
      outcome: "removed_collaborator",
      message: "Your access to this session was removed.",
    });
    assert.equal(affected.closeCode, 1008);
    assert.equal(affected.closeReason, "Session access revoked");
  });

  test("evicts the same account from every active session", () => {
    const closed: string[] = [];
    const sent: Array<{ sessionId: number; message: any }> = [];
    const makeSocket = (sessionId: number) => ({
      readyState: 1,
      send: (data: string) => sent.push({ sessionId, message: JSON.parse(data) }),
      close: (_code: number, _reason: string) => closed.push(String(sessionId)),
    });
    const first = makeSocket(1);
    const second = makeSocket(2);
    const other = makeSocket(2);
    const rooms = new Map([
      [1, new Set([first])],
      [2, new Set([second, other])],
    ]);
    const users = new Map([
      [first, { sessionId: 1, userId: "revoked-user", role: "editor" }],
      [second, { sessionId: 2, userId: "revoked-user", role: "viewer" }],
      [other, { sessionId: 2, userId: "other-user", role: "viewer" }],
    ]);

    evictUserSockets(
      rooms,
      users,
      "revoked-user",
      1,
      "Account approval removed",
      "approval_removed",
    );

    assert.deepEqual(closed.sort(), ["1", "2"]);
    assert.equal(rooms.has(1), false);
    assert.deepEqual([...rooms.get(2)!], [other]);
    assert.deepEqual(sent.map(({ message }) => message), [
      {
        type: "authorization_changed",
        outcome: "approval_removed",
        message: "Your account approval was removed.",
      },
      {
        type: "authorization_changed",
        outcome: "approval_removed",
        message: "Your account approval was removed.",
      },
    ]);
    assert.equal(users.get(first)?.sessionId, null);
    assert.equal(users.get(second)?.sessionId, null);
    assert.equal(users.get(other)?.sessionId, 2);
  });

  test("evicts every room member when the session is deleted", () => {
    const closed: string[] = [];
    const makeSocket = (name: string) => ({
      readyState: 1,
      send: (_data: string) => {},
      close: (_code: number, _reason: string) => closed.push(name),
    });
    const owner = makeSocket("owner");
    const collaborator = makeSocket("collaborator");
    const rooms = new Map([[42, new Set([owner, collaborator])]]);
    const users = new Map([
      [owner, { sessionId: 42, userId: "owner", role: "owner" }],
      [collaborator, { sessionId: 42, userId: "collaborator", role: "viewer" }],
    ]);

    evictAllSessionSockets(rooms, users, 42, 1, "Session deleted");

    assert.equal(rooms.has(42), false);
    assert.deepEqual(closed.sort(), ["collaborator", "owner"]);
    assert.equal(users.get(owner)?.sessionId, null);
    assert.equal(users.get(owner)?.role, null);
    assert.equal(users.get(collaborator)?.sessionId, null);
    assert.equal(users.get(collaborator)?.role, null);
  });

  test("retries an in-flight authorization after the session is invalidated", async () => {
    const tracker = new RealtimeAuthorizationTracker();
    let resolveFirst!: (value: string) => void;
    let calls = 0;

    const authorization = tracker.authorizeConsistently(42, async () => {
      calls++;
      if (calls === 1) {
        return new Promise<string>((resolve) => { resolveFirst = resolve; });
      }
      return "viewer";
    });

    await Promise.resolve();
    tracker.invalidate(42);
    resolveFirst("editor");

    assert.equal(await authorization, "viewer");
    assert.equal(calls, 2);
  });

  test("does not invalidate authorization checks for other sessions", async () => {
    const tracker = new RealtimeAuthorizationTracker();
    let calls = 0;

    const authorization = tracker.authorizeConsistently(7, async () => {
      calls++;
      tracker.invalidate(8);
      return "editor";
    });

    assert.equal(await authorization, "editor");
    assert.equal(calls, 1);
  });
});

// ---------------------------------------------------------------------------
// Unit tests — schema validation in isolation
// ---------------------------------------------------------------------------

describe("patchPhotoSchema — Zod body guard", () => {
  test("rejects undefined (missing body)", () => {
    const result = patchPhotoSchema.safeParse(undefined);
    assert.equal(result.success, false, "undefined body must fail validation");
  });

  test("rejects null body", () => {
    const result = patchPhotoSchema.safeParse(null);
    assert.equal(result.success, false, "null body must fail validation");
  });

  test("accepts empty object (all fields optional)", () => {
    const result = patchPhotoSchema.safeParse({});
    assert.equal(result.success, true, "empty object must pass (all fields are optional)");
  });

  test("accepts valid partial update", () => {
    const result = patchPhotoSchema.safeParse({ rotation: 90, notes: "test" });
    assert.equal(result.success, true);
    if (result.success) {
      assert.equal(result.data.rotation, 90);
      assert.equal(result.data.notes, "test");
    }
  });

  test("rejects wrong types (rotation as string)", () => {
    const result = patchPhotoSchema.safeParse({ rotation: "ninety" });
    assert.equal(result.success, false, "rotation must be a number");
  });

  test("rejects non-object body (string)", () => {
    const result = patchPhotoSchema.safeParse("not-an-object");
    assert.equal(result.success, false, "string body must fail validation");
  });

  test("rejects non-object body (number)", () => {
    const result = patchPhotoSchema.safeParse(42);
    assert.equal(result.success, false, "number body must fail validation");
  });
});

describe("patchPinSchema — Zod body guard", () => {
  test("rejects undefined (missing body)", () => {
    const result = patchPinSchema.safeParse(undefined);
    assert.equal(result.success, false, "undefined body must fail validation");
  });

  test("rejects null body", () => {
    const result = patchPinSchema.safeParse(null);
    assert.equal(result.success, false, "null body must fail validation");
  });

  test("accepts empty object (all fields optional)", () => {
    const result = patchPinSchema.safeParse({});
    assert.equal(result.success, true, "empty object must pass (all fields are optional)");
  });

  test("accepts valid coordinate update", () => {
    const result = patchPinSchema.safeParse({ xPercent: 42.5, yPercent: 10.0 });
    assert.equal(result.success, true);
    if (result.success) {
      assert.equal(result.data.xPercent, 42.5);
    }
  });

  test("rejects wrong types (xPercent as string)", () => {
    const result = patchPinSchema.safeParse({ xPercent: "fifty" });
    assert.equal(result.success, false, "xPercent must be a number");
  });
});

describe("patchPinFlagSchema — Zod body guard", () => {
  test("rejects undefined (missing body)", () => {
    const result = patchPinFlagSchema.safeParse(undefined);
    assert.equal(result.success, false, "undefined body must fail validation");
  });

  test("rejects null body", () => {
    const result = patchPinFlagSchema.safeParse(null);
    assert.equal(result.success, false, "null body must fail validation");
  });

  test("accepts empty object (all fields optional)", () => {
    const result = patchPinFlagSchema.safeParse({});
    assert.equal(result.success, true, "empty object must pass");
  });

  test("accepts flag with reason", () => {
    const result = patchPinFlagSchema.safeParse({ flagged: true, flagReason: "blurry" });
    assert.equal(result.success, true);
    if (result.success) {
      assert.equal(result.data.flagged, true);
      assert.equal(result.data.flagReason, "blurry");
    }
  });

  test("rejects wrong types (flagged as string)", () => {
    const result = patchPinFlagSchema.safeParse({ flagged: "yes" });
    assert.equal(result.success, false, "flagged must be a boolean");
  });
});

describe("patchEntrySchema — Zod body guard", () => {
  test("preserves nullable entry fields and string conductors", () => {
    const input = { reelTag: null, wireType: null, gauge: null, footage: null, conductors: "3", notes: null };
    assert.deepEqual(patchEntrySchema.parse(input), input);
    assert.equal(patchEntrySchema.safeParse({ conductors: 3 }).success, false);
  });
  test("rejects undefined (missing body)", () => {
    const result = patchEntrySchema.safeParse(undefined);
    assert.equal(result.success, false, "undefined body must fail validation");
  });

  test("rejects null body", () => {
    const result = patchEntrySchema.safeParse(null);
    assert.equal(result.success, false, "null body must fail validation");
  });

  test("accepts empty object (all fields optional)", () => {
    const result = patchEntrySchema.safeParse({});
    assert.equal(result.success, true, "empty object must pass");
  });

  test("accepts valid partial update", () => {
    const result = patchEntrySchema.safeParse({ wireType: "THHN", footage: 500 });
    assert.equal(result.success, true);
    if (result.success) {
      assert.equal(result.data.wireType, "THHN");
      assert.equal(result.data.footage, 500);
    }
  });

  test("rejects wrong types (footage as string)", () => {
    const result = patchEntrySchema.safeParse({ footage: "five-hundred" });
    assert.equal(result.success, false, "footage must be a number");
  });
});

describe("Zod 4 schema compatibility", () => {
  test("Drizzle entry validation preserves null footage/text and string conductors", async () => {
    const { insertEntrySchema } = await import("../../shared/schema");
    const input = {
      sessionId: 1, userId: "zod-compat-fixture", aisle: "B", section: "007",
      footage: null, notes: null, conductors: "3/C",
    };
    const result = insertEntrySchema.safeParse(input);
    assert.equal(result.success, true);
    if (!result.success) return;
    assert.deepEqual(result.data, input);
    assert.equal(insertEntrySchema.safeParse({ ...input, footage: "100" }).success, false,
      "numeric strings must not silently bypass the existing numeric contract");
  });

  test("entry patches preserve nulls, ordinary numbers and structured issues", () => {
    const input = { footage: null, notes: null, color: null, conductors: null, reelCount: 2 };
    assert.deepEqual(patchEntrySchema.parse(input), input);
    const invalid = patchEntrySchema.safeParse({ footage: "not a number" });
    assert.equal(invalid.success, false);
    if (invalid.success) return;
    assert.ok(Array.isArray(invalid.error.issues));
    assert.deepEqual(invalid.error.issues[0].path, ["footage"]);
    assert.equal(typeof invalid.error.issues[0].message, "string");
  });
});

describe("body guard — safeParse-first pattern (regression guard)", () => {
  test("schema guards prevent 500 from undefined destructuring", () => {
    const rawBody = undefined;
    const parsed = patchPhotoSchema.safeParse(rawBody);
    if (!parsed.success) {
      assert.ok(true, "should return 400 — the route does: if (!parsed.success) return res.status(400).json(...)");
    } else {
      assert.fail("Undefined body should not pass schema validation");
    }
  });

  test("schema guards prevent 500 from empty Content-Type body", () => {
    const rawBody = null;
    const parsed = patchPhotoSchema.safeParse(rawBody);
    if (!parsed.success) {
      assert.ok(true, "should return 400 — the route does: if (!parsed.success) return res.status(400).json(...)");
    } else {
      assert.fail("null body should not pass schema validation");
    }
  });

  test("any future body change still goes through safeParse before destructuring", () => {
    const bodies = [undefined, null, "", 0, false, []];
    for (const body of bodies) {
      const result = patchPhotoSchema.safeParse(body);
      assert.equal(result.success, false, `body ${JSON.stringify(body)} should fail schema validation`);
    }
  });
});

function sessionRequest(body: unknown): any {
  return {
    body,
    user: { claims: { sub: "session-owner" } },
  };
}

function sessionResponse() {
  let statusCode = 200;
  let payload: unknown;
  const response: any = {
    status(code: number) {
      statusCode = code;
      return response;
    },
    json(body: unknown) {
      payload = body;
      return response;
    },
  };
  return {
    response,
    get statusCode() {
      return statusCode;
    },
    get payload() {
      return payload;
    },
  };
}

describe("session creation route error contract", () => {
  test("returns actionable validation errors without inserting a session", async () => {
    let insertCalls = 0;
    const handler = createSessionHandler({
      getFolder: async () => undefined,
      createSession: async () => {
        insertCalls++;
        throw new Error("must not insert invalid input");
      },
    });
    const response = sessionResponse();

    await handler(sessionRequest({ name: "   " }), response.response, (() => {}) as any);

    assert.equal(response.statusCode, 400);
    assert.deepEqual(response.payload, {
      code: SESSION_VALIDATION_ERROR_CODE,
      message: "Please correct the highlighted session fields.",
      errors: { name: ["Session name is required"] },
      formErrors: [],
    });
    assert.equal(insertCalls, 0);
  });

  test("returns the same safe validation contract for a malformed body", async () => {
    const handler = createSessionHandler({
      getFolder: async () => undefined,
      createSession: async () => {
        throw new Error("must not insert malformed input");
      },
    });
    const response = sessionResponse();

    await handler(sessionRequest({ name: 42 }), response.response, (() => {}) as any);

    assert.equal(response.statusCode, 400);
    const payload = response.payload as any;
    assert.equal(payload.code, SESSION_VALIDATION_ERROR_CODE);
    assert.ok(Array.isArray(payload.errors.name));
    assert.equal(typeof payload.errors.name[0], "string");
  });

  test("keeps unexpected insert failures generic and non-disclosing", async () => {
    const handler = createSessionHandler({
      getFolder: async () => undefined,
      createSession: async () => {
        throw new Error("database connection details must not reach the client");
      },
    });
    const response = sessionResponse();

    await handler(sessionRequest({ name: "Valid session" }), response.response, (() => {}) as any);

    assert.equal(response.statusCode, 500);
    assert.deepEqual(response.payload, { message: "Failed to create session" });
    assert.doesNotMatch(JSON.stringify(response.payload), /database connection details/);
  });

  test("inserts valid input and returns the created session", async () => {
    let inserted: any;
    const created = { id: 42, userId: "session-owner", name: "Valid session" };
    const handler = createSessionHandler({
      getFolder: async () => undefined,
      createSession: async (session) => {
        inserted = session;
        return created as any;
      },
    });
    const response = sessionResponse();

    await handler(sessionRequest({ name: "  Valid session  ", location: "Warehouse" }), response.response, (() => {}) as any);

    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.payload, created);
    assert.equal(inserted.userId, "session-owner");
    assert.equal(inserted.name, "Valid session");
    assert.equal(inserted.location, "Warehouse");
  });
});

async function httpReq(
  baseUrl: string,
  method: string,
  path: string,
  opts: { body?: unknown; contentType?: string } = {}
): Promise<{ status: number; body: any }> {
  const raw = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
  const headers: Record<string, string> = {};
  if (raw !== undefined) {
    headers["Content-Type"] = opts.contentType ?? "application/json";
    headers["Content-Length"] = String(Buffer.byteLength(raw));
  }
  return new Promise((resolve, reject) => {
    const url = new URL(path, baseUrl);
    const req = http.request(
      { hostname: url.hostname, port: url.port, path: url.pathname, method, headers },
      (res) => {
        let data = "";
        res.on("data", (c) => { data += c; });
        res.on("end", () => {
          let parsed: any;
          try { parsed = JSON.parse(data); } catch { parsed = data; }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      }
    );
    req.on("error", reject);
    if (raw !== undefined) req.write(raw);
    req.end();
  });
}

async function rawHttpReq(
  baseUrl: string,
  method: string,
  path: string,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const url = new URL(path, baseUrl);
    const req = http.request(
      { hostname: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method },
      (res) => {
        const chunks: Buffer[] = [];
        let ended = false;
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => {
          ended = true;
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString(),
          });
        });
        res.once("aborted", () => reject(new Error("downstream response aborted")));
        res.once("error", reject);
        res.once("close", () => {
          if (!ended) reject(new Error("downstream response closed before completion"));
        });
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function listenOnLoopback(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  return `http://127.0.0.1:${address.port}`;
}

async function closeHttpServer(server: http.Server): Promise<void> {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}

describe("global API error response contract", () => {
  const diagnostics: unknown[] = [];
  let server: http.Server;
  let baseUrl: string;

  before(async () => {
    const app = express();
    const upload = multer({
      storage: multer.memoryStorage(),
      limits: { fileSize: 1 },
    });

    app.use(express.json());
    app.post("/api/parser-error", (_req, res) => res.json({ ok: true }));
    app.post("/api/upload-error", upload.single("file"), (_req, res) => res.json({ ok: true }));
    app.post("/api/database-error", (_req, _res, next) => {
      next(Object.assign(new Error("database password=private-db-secret"), {
        code: "28P01",
        status: 400,
      }));
    });
    app.post("/api/provider-error", (_req, _res, next) => {
      next(Object.assign(new Error("provider token=private-provider-secret"), {
        statusCode: 502,
      }));
    });
    app.use(createApiErrorHandler((error) => diagnostics.push(error)));

    server = http.createServer(app);
    baseUrl = await listenOnLoopback(server);
  });

  after(async () => {
    await closeHttpServer(server);
  });

  test("returns a safe client error for malformed JSON", async () => {
    const response = await fetch(`${baseUrl}/api/parser-error`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"secret":"private-parser-secret"',
    });
    const body = await response.text();

    assert.equal(response.status, 400);
    assert.equal(body, JSON.stringify({ message: "Invalid JSON request body." }));
    assert.doesNotMatch(body, /private-parser-secret|secret/);
    assert.equal(diagnostics.length, 1);
  });

  test("classifies upload middleware size failures without exposing details", async () => {
    const form = new FormData();
    form.append("file", new Blob(["private-upload-secret"]), "photo.png");
    const response = await fetch(`${baseUrl}/api/upload-error`, {
      method: "POST",
      body: form,
    });
    const body = await response.text();

    assert.equal(response.status, 413);
    assert.equal(body, JSON.stringify({ message: "Uploaded file is too large." }));
    assert.doesNotMatch(body, /private-upload-secret|MulterError|LIMIT_FILE_SIZE/);
    assert.equal(diagnostics.length, 2);
  });

  test("normalizes database-style errors and ignores their untrusted status", async () => {
    const response = await fetch(`${baseUrl}/api/database-error`, { method: "POST" });
    const body = await response.text();

    assert.equal(response.status, 500);
    assert.equal(body, JSON.stringify({ message: "Internal Server Error" }));
    assert.doesNotMatch(body, /private-db-secret|28P01|password/);
    assert.ok(diagnostics.some((error) =>
      error instanceof Error && error.message.includes("private-db-secret"),
    ));
  });

  test("normalizes provider-style errors without reflecting provider details", async () => {
    const response = await fetch(`${baseUrl}/api/provider-error`, { method: "POST" });
    const body = await response.text();

    assert.equal(response.status, 500);
    assert.equal(body, JSON.stringify({ message: "Internal Server Error" }));
    assert.doesNotMatch(body, /private-provider-secret|provider token|502/);
    assert.ok(diagnostics.some((error) =>
      error instanceof Error && error.message.includes("private-provider-secret"),
    ));
  });
});

describe("production Clerk proxy lifecycle guards", () => {
  const originalSecretKey = process.env.CLERK_SECRET_KEY;

  before(() => {
    process.env.CLERK_SECRET_KEY = "routes-test-clerk-secret";
  });

  after(() => {
    if (originalSecretKey === undefined) delete process.env.CLERK_SECRET_KEY;
    else process.env.CLERK_SECRET_KEY = originalSecretKey;
  });

  test("returns a bounded 504 for an upstream that never returns headers", async () => {
    const health = new ClerkProxyHealth();
    const target = http.createServer(() => {
      // Deliberately stall until the proxy's response deadline destroys this request.
    });
    const targetUrl = await listenOnLoopback(target);
    const app = express();
    app.use(
      CLERK_PROXY_PATH,
      createClerkProxyMiddleware({
        target: targetUrl,
        connectTimeoutMs: 200,
        responseTimeoutMs: 35,
        health,
      }),
    );
    const proxy = http.createServer(app);
    const proxyUrl = await listenOnLoopback(proxy);

    try {
      const started = Date.now();
      const response = await rawHttpReq(proxyUrl, "GET", `${CLERK_PROXY_PATH}/v1/client`);
      assert.equal(response.status, 504);
      assert.equal(response.body, "");
      assert.equal(health.snapshot().counters["upstream-response-timeout"], 1);
      assert.ok(Date.now() - started < 1_000, "stalled upstream must not hang the browser request");
    } finally {
      await closeHttpServer(proxy);
      await closeHttpServer(target);
    }
  });

  test("terminates an upstream response that stalls after sending part of its body", async () => {
    const health = new ClerkProxyHealth();
    const target = http.createServer((_req, res) => {
      res.writeHead(200, {
        "content-length": "100",
        "content-type": "application/json",
      });
      res.write('{"partial":true');
      // Deliberately omit the rest of the body and end event.
    });
    const targetUrl = await listenOnLoopback(target);
    const app = express();
    app.use(
      CLERK_PROXY_PATH,
      createClerkProxyMiddleware({
        target: targetUrl,
        connectTimeoutMs: 200,
        responseTimeoutMs: 35,
        health,
      }),
    );
    const proxy = http.createServer(app);
    const proxyUrl = await listenOnLoopback(proxy);

    try {
      const started = Date.now();
      await assert.rejects(
        rawHttpReq(proxyUrl, "GET", `${CLERK_PROXY_PATH}/v1/client`),
      );
      assert.equal(health.snapshot().counters["upstream-response-timeout"], 1);
      assert.ok(Date.now() - started < 1_000, "partial response must not keep the browser request open");
    } finally {
      await closeHttpServer(proxy);
      await closeHttpServer(target);
    }
  });

  test("destroys upstream work when the downstream browser disconnects", async () => {
    const health = new ClerkProxyHealth();
    let upstreamReceived!: () => void;
    let upstreamClosed!: () => void;
    const received = new Promise<void>((resolve) => { upstreamReceived = resolve; });
    const closed = new Promise<void>((resolve) => { upstreamClosed = resolve; });
    const target = http.createServer((req) => {
      upstreamReceived();
      req.once("close", upstreamClosed);
    });
    const targetUrl = await listenOnLoopback(target);
    const app = express();
    app.use(
      CLERK_PROXY_PATH,
      createClerkProxyMiddleware({
        target: targetUrl,
        connectTimeoutMs: 200,
        responseTimeoutMs: 500,
        health,
      }),
    );
    const proxy = http.createServer(app);
    const proxyUrl = await listenOnLoopback(proxy);

    try {
      const url = new URL(`${CLERK_PROXY_PATH}/v1/client`, proxyUrl);
      const downstream = http.request({
        hostname: url.hostname,
        port: url.port,
        path: url.pathname,
        method: "GET",
      });
      downstream.on("error", () => {});
      downstream.end();
      await received;
      downstream.destroy();
      await Promise.race([
        closed,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error("upstream request was not destroyed")), 1_000),
        ),
      ]);
      assert.ok(true, "downstream disconnect closed the upstream request");
      assert.equal(health.snapshot().counters["downstream-aborted"], 1);
    } finally {
      await closeHttpServer(proxy);
      await closeHttpServer(target);
    }
  });

  test("preserves successful and bodyless Clerk response headers and bodies", async () => {
    const target = http.createServer((req, res) => {
      if (req.url === "/empty") {
        res.writeHead(204, { "x-clerk-test": "bodyless" });
        res.end();
        return;
      }
      const body = "clerk-ok";
      res.writeHead(200, {
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(body)),
        "x-clerk-test": "preserved",
      });
      res.end(body);
    });
    const targetUrl = await listenOnLoopback(target);
    const app = express();
    app.use(
      CLERK_PROXY_PATH,
      createClerkProxyMiddleware({
        target: targetUrl,
        connectTimeoutMs: 200,
        responseTimeoutMs: 200,
      }),
    );
    const proxy = http.createServer(app);
    const proxyUrl = await listenOnLoopback(proxy);

    try {
      const successful = await rawHttpReq(proxyUrl, "GET", `${CLERK_PROXY_PATH}/ok`);
      assert.equal(successful.status, 200);
      assert.equal(successful.body, "clerk-ok");
      assert.equal(successful.headers["content-type"], "application/json");
      assert.equal(successful.headers["content-length"], "8");
      assert.equal(successful.headers["x-clerk-test"], "preserved");

      const bodyless = await rawHttpReq(proxyUrl, "GET", `${CLERK_PROXY_PATH}/empty`);
      assert.equal(bodyless.status, 204);
      assert.equal(bodyless.body, "");
      assert.equal(bodyless.headers["x-clerk-test"], "bodyless");
      assert.equal(bodyless.headers["content-length"], undefined);
    } finally {
      await closeHttpServer(proxy);
      await closeHttpServer(target);
    }
  });

  test("preserves a healthy streamed response while each chunk arrives before the deadline", async () => {
    const target = http.createServer((_req, res) => {
      res.writeHead(200, {
        "content-type": "application/json",
        "x-clerk-test": "streamed",
      });
      res.write('{"first":');
      setTimeout(() => {
        res.write('"chunk"');
        setTimeout(() => {
          res.end(',"last":true}');
        }, 5);
      }, 5);
    });
    const targetUrl = await listenOnLoopback(target);
    const app = express();
    app.use(
      CLERK_PROXY_PATH,
      createClerkProxyMiddleware({
        target: targetUrl,
        connectTimeoutMs: 200,
        responseTimeoutMs: 30,
      }),
    );
    const proxy = http.createServer(app);
    const proxyUrl = await listenOnLoopback(proxy);

    try {
      const response = await rawHttpReq(proxyUrl, "GET", `${CLERK_PROXY_PATH}/stream`);
      assert.equal(response.status, 200);
      assert.equal(response.body, '{"first":"chunk","last":true}');
      assert.equal(response.headers["content-type"], "application/json");
      assert.equal(response.headers["x-clerk-test"], "streamed");
      assert.equal(response.headers["content-length"], "29");
    } finally {
      await closeHttpServer(proxy);
      await closeHttpServer(target);
    }
  });

  test("normalizes upstream errors and does not log sensitive request material", async () => {
    const health = new ClerkProxyHealth();
    const target = http.createServer((req, _res) => {
      req.socket.destroy();
    });
    const targetUrl = await listenOnLoopback(target);
    const app = express();
    app.use(
      CLERK_PROXY_PATH,
      createClerkProxyMiddleware({
        target: targetUrl,
        connectTimeoutMs: 200,
        responseTimeoutMs: 200,
        health,
      }),
    );
    const proxy = http.createServer(app);
    const proxyUrl = await listenOnLoopback(proxy);
    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args.join(" "));

    try {
      const response = await rawHttpReq(
        proxyUrl,
        "GET",
        `${CLERK_PROXY_PATH}/sensitive/path?cookie=secret-cookie&token=secret-token`,
      ).catch(() => ({ status: 0, headers: {}, body: "" }));
      assert.ok(response.status === 502 || response.status === 504);
      assert.equal(health.snapshot().counters["upstream-error"], 1);
      const diagnostic = warnings.join("\n");
      assert.match(diagnostic, /\[clerk-proxy\] upstream-error/);
      assert.doesNotMatch(diagnostic, /sensitive|secret-cookie|secret-token/);
      assert.doesNotMatch(JSON.stringify(health.snapshot()), /sensitive|secret-cookie|secret-token/);
    } finally {
      console.warn = originalWarn;
      await closeHttpServer(proxy);
      await closeHttpServer(target);
    }
  });

  test("keeps each health failure class distinct and caps aggregate counters", () => {
    const health = new ClerkProxyHealth(2);
    health.record("upstream-connect-timeout");
    health.record("upstream-connect-timeout");
    health.record("upstream-connect-timeout");
    health.record("upstream-response-timeout");
    health.record("upstream-error");
    health.record("downstream-aborted");
    health.record("downstream-aborted");

    assert.deepEqual(health.snapshot(), {
      counters: {
        "upstream-connect-timeout": 2,
        "upstream-response-timeout": 1,
        "upstream-error": 1,
        "downstream-aborted": 2,
      },
      total: 6,
      capped: true,
    });
  });
});

// ---------------------------------------------------------------------------
// Production route integration tests. Requests pass through the real
// registerRoutes() middleware and handlers. The request auth object is the
// branded shape Clerk's middleware installs, so production authentication,
// approval, capability, resource lookup, and safeParse paths all execute.
// ---------------------------------------------------------------------------

type PatchRouteTestContext = {
  baseUrl: string;
  server: http.Server;
  userId: string;
  photoId: number;
  pinId: number;
  entryId: number;
  cleanup: () => Promise<void>;
};

registerBoundedResourceTests(buildProductionPatchRouteContext);
registerEntryConflictTests(buildProductionPatchRouteContext);
registerPdfCapacityTests(() => buildProductionPatchRouteContext(false, false, (req, ownerId) =>
  typeof req.headers["x-test-identity"] === "string" ? req.headers["x-test-identity"] : ownerId,
));
registerSamplePixelTests(buildProductionPatchRouteContext);
registerDetectReceivedTests(buildProductionPatchRouteContext);
registerHybridAutoPinTests(buildProductionPatchRouteContext);
registerGreenStickerRouteTests(buildProductionPatchRouteContext);
registerSharedWireCatalogTests(createIsolatedPatchTestSchema);
registerRealtimeAuthAdapterTests(createIsolatedPatchTestSchema);
registerGuestSessionTests(() => buildProductionPatchRouteContext(false, false, () => null));
registerPdfPhotoTests(() => buildProductionPatchRouteContext(
  false,
  false,
  (req, ownerId) => typeof req.headers["x-test-identity"] === "string"
    ? req.headers["x-test-identity"] as string
    : ownerId,
));

async function createIsolatedPatchTestSchema(): Promise<() => Promise<void>> {
  const isolated = await createIsolatedTestSchema({ prefix: "routes_patch" });
  return isolated.dispose;
}

async function buildProductionPatchRouteContext(
  useLegacyPinDeleteRoute = false,
  asEditor = false,
  requestUserId?: (req: express.Request, ownerId: string) => string | null,
): Promise<PatchRouteTestContext> {
  const app = express();
  app.use(express.json());

  const userId = `routes-test-${randomUUID()}`;
  const originalPdfOutputStorage = { ...pdfOutputStorage };
  const pdfFixtureObjects = new Map<string, Buffer>();
  const pdfFixtureNames = new Map<string, string>();
  let pdfFixtureBase = "";
  Object.assign(pdfOutputStorage, {
    key: () => `/fixture-bucket/private/pdf-exports/${randomUUID()}.pdf`,
    open(key: string, filename: string) {
      const chunks: Buffer[] = [];
      return new Writable({
        write(chunk, _enc, callback) { chunks.push(Buffer.from(chunk)); callback(); },
        final(callback) { pdfFixtureObjects.set(key, Buffer.concat(chunks)); pdfFixtureNames.set(key, filename); callback(); },
      });
    },
    async verify(key: string, bytes: number) { assert.equal(pdfFixtureObjects.get(key)?.length, bytes); },
    async remove(key: string) { pdfFixtureObjects.delete(key); pdfFixtureNames.delete(key); },
    async grant(key: string) { return `${pdfFixtureBase}/__fixture-pdf/${encodeURIComponent(key)}`; },
  });
  app.get("/__fixture-pdf/:key", (req, res) => {
    const bytes = pdfFixtureObjects.get(req.params.key);
    if (!bytes) return res.status(404).end();
    res.attachment(pdfFixtureNames.get(req.params.key) ?? "fixture.pdf").type("application/pdf").send(bytes);
  });
  let sessionId = 0;
  let server: http.Server | undefined;
  const testUser = {
    id: userId,
    approved: true,
    rejected: false,
    role: "User" as const,
    capabilities: {
      session_create: true,
      session_delete: true,
      exports: true,
      photo_management: true,
      ai_scanning: true,
      collaborator_management: true,
      statistics: true,
      account_settings: true,
    },
  };
  const originalGetUserByClerkId = authStorage.getUserByClerkUserId;
  const originalGetUser = authStorage.getUser;
  const originalCreateActivityLog = storage.createActivityLog;
  const pendingActivityLogs = new Set<Promise<unknown>>();
  let disposeTestSchema: (() => Promise<void>) | undefined;
  let authStoragePatched = false;
  let storagePatched = false;

  const cleanup = async () => {
    if (server?.listening && sessionId) {
      const owned = await pool.query("SELECT id,session_id FROM pdf_export_jobs WHERE user_id=$1", [userId]);
      for (const row of owned.rows) {
        await fetch(`${pdfFixtureBase}/api/sessions/${row.session_id}/export/pdf/${row.id}`, {
          method: "DELETE", headers: { "x-test-identity": userId, "x-replit-e2e": "1" },
          signal: AbortSignal.timeout(3000),
        }).catch(() => {});
      }
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const active = await pool.query(`SELECT count(*)::int AS count FROM pdf_export_jobs
          WHERE user_id=$1 AND state IN ('running','cancelling')`, [userId]);
        if (!active.rows[0].count) break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      await pdfJobRepository.cleanup();
    }
    Object.assign(pdfOutputStorage, originalPdfOutputStorage);
    if (server?.listening) await closeHttpServer(server);
    await new Promise<void>((resolve) => setImmediate(resolve));
    while (pendingActivityLogs.size > 0) {
      await Promise.allSettled([...pendingActivityLogs]);
    }
    if (disposeTestSchema) await disposeTestSchema();
    if (authStoragePatched) {
      authStorage.getUserByClerkUserId = originalGetUserByClerkId;
      authStorage.getUser = originalGetUser;
      authStoragePatched = false;
    }
    if (storagePatched) {
      storage.createActivityLog = originalCreateActivityLog;
      storagePatched = false;
    }
  };

  try {
    disposeTestSchema = await createIsolatedPatchTestSchema();
    authStorage.getUserByClerkUserId = async (clerkUserId: string) =>
      clerkUserId === userId
        ? testUser as any
        : originalGetUserByClerkId.call(authStorage, clerkUserId);
    authStorage.getUser = async (lookupUserId: string) =>
      lookupUserId === userId
        ? testUser as any
        : originalGetUser.call(authStorage, lookupUserId);
    authStoragePatched = true;
    storage.createActivityLog = (log) => {
      const pending = originalCreateActivityLog.call(storage, log);
      pendingActivityLogs.add(pending);
      pending.then(
        () => pendingActivityLogs.delete(pending),
        () => pendingActivityLogs.delete(pending),
      );
      return pending;
    };
    storagePatched = true;

    const [session] = await db
      .insert(databaseSchema.countingSessions)
      .values({ userId: asEditor ? `owner-${randomUUID()}` : userId, name: `__routes-test-${userId}__` })
      .returning();
    sessionId = session.id;
    if (asEditor) {
      await db.insert(databaseSchema.sessionCollaborators).values({ sessionId, userId, role: "editor" });
    }

    const [photo] = await db
      .insert(databaseSchema.photos)
      .values({
        sessionId,
        userId,
        objectStorageKey: `/uploads/${userId}-photo.jpg`,
      })
      .returning();
    const [pin] = await db
      .insert(databaseSchema.pins)
      .values({
        photoId: photo.id,
        xPercent: 10,
        yPercent: 20,
      })
      .returning();
    const [entry] = await db
      .insert(databaseSchema.entries)
      .values({
        sessionId,
        userId,
        photoId: photo.id,
        aisle: "A",
        section: "1",
      })
      .returning();

    app.use((req, _res, next) => {
      const identity = requestUserId ? requestUserId(req, userId) : userId;
      (req as any).auth = Object.assign(
        () => ({
          userId: identity,
          sessionClaims: identity ? { sub: identity } : null,
          tokenType: "session_token",
        }),
        { [Symbol.for("@clerk/express.auth")]: true },
      );
      next();
    });

    server = http.createServer(app);
    await registerRoutes(server, app);
    if (useLegacyPinDeleteRoute) {
      // Express normally reaches the first DELETE registration. Remove that
      // route only in this fixture so the second production handler is tested
      // through the same real authentication and authorization middleware.
      const stack = (app as any).router.stack as Array<{ route?: { path: string; methods: { delete?: boolean } } }>;
      const index = stack.findIndex(layer => layer.route?.path === "/api/pins/:id" && layer.route.methods.delete);
      assert.notEqual(index, -1);
      stack.splice(index, 1);
    }
    const baseUrl = await listenOnLoopback(server);
    pdfFixtureBase = baseUrl;

    return {
      baseUrl,
      server,
      userId,
      photoId: photo.id,
      pinId: pin.id,
      entryId: entry.id,
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

test("shared-session search hides entry snippets after the owner trashes a session", { timeout: 30000 }, async (t) => {
  const context = await buildProductionPatchRouteContext(false, true);
  t.after(async () => {
    t.mock.restoreAll();
    await context.cleanup();
  });

  const photo = await storage.getPhoto(context.photoId);
  assert.ok(photo, "the fixture photo identifies the shared session");
  const sessionId = photo.sessionId;
  const token = `trashed-shared-search-4192-${randomUUID().replace(/-/g, "")}`;
  await db.update(databaseSchema.entries)
    .set({ notes: token })
    .where(eq(databaseSchema.entries.id, context.entryId));

  const search = () => fetch(
    `${context.baseUrl}/api/search/sessions?q=${encodeURIComponent(token)}&inside=true`,
  );
  const activeResponse = await search();
  assert.equal(activeResponse.status, 200);
  const activeResult = await activeResponse.json();
  assert.deepEqual(activeResult.sharedIds, [sessionId], "active collaborator sessions remain searchable");
  assert.equal(activeResult.entrySnippets[sessionId]?.[0]?.preview, token);

  await storage.softDeleteSession(sessionId);
  const trashedResponse = await search();
  assert.equal(trashedResponse.status, 200);
  const trashedResult = await trashedResponse.json();
  assert.deepEqual(trashedResult.sharedIds, [], "trashed shared sessions are not search candidates");
  assert.equal(trashedResult.entrySnippets[sessionId], undefined, "trashed entry snippets are not disclosed");
  assert.equal(trashedResult.reasons[sessionId], undefined, "trashed session match reasons are not returned");
});

test("stale photo-registration HTTP denial contracts preserve pending uploads", { timeout: 45000 }, async (t) => {
  const context = await buildProductionPatchRouteContext(false, true);
  t.after(async () => {
    t.mock.restoreAll();
    await context.cleanup();
  });
  const register = storage.atomicCreatePhoto.bind(storage);
  for (const reduction of ["removal", "downgrade", "lock", "trash"] as const) {
    const session = await storage.createSession({ userId: `owner-${randomUUID()}`, name: `stale photos ${reduction}` });
    const [membership] = await db.insert(databaseSchema.sessionCollaborators).values({
      sessionId: session.id, userId: context.userId, role: "editor",
    }).returning();
    const paths = [0, 1].map(() => `/uploads/${randomUUID()}.jpg`);
    for (const key of paths) await storage.createUploadIntent(key, context.userId);
    const retained = await storage.createPhoto({
      sessionId: session.id, userId: session.userId, objectStorageKey: `/uploads/${randomUUID()}.jpg`,
    });
    const intentsBefore = await db.select().from(databaseSchema.uploadIntents)
      .where(eq(databaseSchema.uploadIntents.userId, context.userId));
    let release!: () => void;
    let reached!: () => void;
    let arrivals = 0;
    const held = new Promise<void>(resolve => { release = resolve; });
    const atBoundary = new Promise<void>(resolve => { reached = resolve; });
    const registrationMock = t.mock.method(storage, "atomicCreatePhoto", async (...args: Parameters<typeof register>) => {
      // Real HTTP access/schema checks have completed. Each file's independent
      // registration callback must reauthorize when released.
      if (++arrivals === 2) reached();
      await held;
      return register(...args);
    });
    const responses = paths.map(objectStorageKey => fetch(
      `${context.baseUrl}/api/sessions/${session.id}/photos`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ objectStorageKey, registrationKey: randomUUID() }),
        signal: AbortSignal.timeout(15000),
      }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([atBoundary, new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("Photo requests did not reach the registration boundary")), 5000);
      })]);
      if (reduction === "removal") await storage.removeCollaborator(membership.id, session.id);
      else if (reduction === "downgrade") await storage.updateCollaboratorRole(membership.id, session.id, "viewer");
      else if (reduction === "lock") await storage.updateSession(session.id, { isLocked: true });
      else await storage.softDeleteSession(session.id);
      release();
      for (const response of await Promise.all(responses)) {
        assert.equal(response.status, reduction === "removal" || reduction === "trash" ? 404 : 403, reduction);
        assert.deepEqual(await response.json(), { message:
          reduction === "removal" || reduction === "trash" ? "Session not found"
            : reduction === "downgrade" ? "You don't have permission to add photos" : "This session is locked",
        });
      }
      assert.equal(arrivals, 2, "both independent callbacks passed the earlier route snapshot");
      assert.deepEqual(await storage.getSessionPhotos(session.id), [retained], "denial creates no rows and preserves foreign photo metadata");
      assert.deepEqual(await db.select().from(databaseSchema.uploadIntents)
        .where(eq(databaseSchema.uploadIntents.userId, context.userId)), intentsBefore);
    } finally {
      if (timer) clearTimeout(timer);
      release();
      await Promise.allSettled(responses);
      registrationMock.mock.restore();
    }
  }
});

test("concurrent online and queued photo registrations reconcile sections per aisle", { timeout: 45000 }, async (t) => {
  const context = await buildProductionPatchRouteContext(false, true);
  t.after(async () => {
    t.mock.restoreAll();
    await context.cleanup();
  });
  const session = await storage.createSession({
    userId: context.userId,
    name: `automatic section race ${randomUUID()}`,
  });
  await storage.createPhoto({
    sessionId: session.id,
    userId: context.userId,
    objectStorageKey: `/uploads/${randomUUID()}.jpg`,
    aisle: "Receiving",
    section: "004",
  });
  await storage.createPhoto({
    sessionId: session.id,
    userId: context.userId,
    objectStorageKey: `/uploads/${randomUUID()}.jpg`,
    aisle: "Damages",
    section: "002",
  });
  await db.insert(databaseSchema.entries).values([
    { sessionId: session.id, userId: context.userId, aisle: " receiving ", section: "006" },
    { sessionId: session.id, userId: context.userId, aisle: "DAMAGES", section: "002" },
  ]);

  const batches = [
    // Direct uploads carry their local reservation; queued uploads let the
    // server reconcile the durable offline reservation against current rows.
    { aisle: "Receiving", section: "007" },
    { aisle: "Receiving", section: "" },
    { aisle: "Damages", section: "003" },
    { aisle: "Damages", section: "" },
  ];
  const uploads = batches.map(({ aisle, section }) => ({
    aisle,
    section,
    objectStorageKey: `/uploads/${randomUUID()}.jpg`,
    registrationKey: randomUUID(),
  }));
  for (const upload of uploads) await storage.createUploadIntent(upload.objectStorageKey, context.userId);

  const register = storage.atomicCreatePhoto.bind(storage);
  let arrivals = 0;
  let release!: () => void;
  let reached!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const atBoundary = new Promise<void>(resolve => { reached = resolve; });
  const registrationMock = t.mock.method(storage, "atomicCreatePhoto", async (...args: Parameters<typeof register>) => {
    if (++arrivals === uploads.length) reached();
    await held;
    return register(...args);
  });
  const responses = uploads.map(upload => fetch(
    `${context.baseUrl}/api/sessions/${session.id}/photos`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...upload, autoSection: true, autoSectionStep: 1 }),
      signal: AbortSignal.timeout(15000),
    },
  ));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([atBoundary, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Overlapping photo requests did not reach registration")), 5000);
    })]);
    release();
    const results = await Promise.all(responses.map(async responsePromise => {
      const response = await responsePromise;
      return { status: response.status, photo: await response.json() };
    }));
    assert.equal(arrivals, uploads.length);
    for (const result of results) assert.equal(result.status, 200);

    for (const [aisle, expected] of [["Receiving", ["007", "008"]], ["Damages", ["003", "004"]]] as const) {
      const actual = results
        .filter(result => result.photo.aisle === aisle)
        .map(result => result.photo.section)
        .sort();
      assert.deepEqual(actual, [...expected].sort(), `${aisle} uses the entry/photo maximum and avoids duplicate sections`);
    }

    const manualKey = `/uploads/${randomUUID()}.jpg`;
    await storage.createUploadIntent(manualKey, context.userId);
    const manualResponse = await fetch(`${context.baseUrl}/api/sessions/${session.id}/photos`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        objectStorageKey: manualKey,
        registrationKey: randomUUID(),
        aisle: "Receiving",
        section: "001",
      }),
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(manualResponse.status, 200);
    assert.equal((await manualResponse.json()).section, "001", "manual section values are not reconciled");
  } finally {
    if (timer) clearTimeout(timer);
    release();
    await Promise.allSettled(responses);
    registrationMock.mock.restore();
  }
});

test("PDF cancellation stops owned reads, releases work and rejects foreign users and sessions", { timeout: 30_000 }, async (t) => {
  const context = await buildProductionPatchRouteContext(false, false, (req) =>
    typeof req.headers["x-test-identity"] === "string" ? req.headers["x-test-identity"] : null,
  );
  t.after(async () => {
    t.mock.restoreAll();
    await context.cleanup();
  });
  const sessionId = (await storage.getPhoto(context.photoId))!.sessionId;
  const headers = { "x-test-identity": context.userId, "x-replit-e2e": "1" };
  const foreignUserId = `pdf-collaborator-${randomUUID()}`;
  const foreignUser = {
    id: foreignUserId, approved: true, rejected: false, role: "User",
    capabilities: { exports: true },
  };
  const getUser = authStorage.getUser.bind(authStorage);
  const getClerkUser = authStorage.getUserByClerkUserId.bind(authStorage);
  t.mock.method(authStorage, "getUser", async (id: string) => id === foreignUserId ? foreignUser as any : getUser(id));
  t.mock.method(authStorage, "getUserByClerkUserId", async (id: string) => id === foreignUserId ? foreignUser as any : getClerkUser(id));
  await db.insert(databaseSchema.sessionCollaborators).values({ sessionId, userId: foreignUserId, role: "viewer" });
  const base = `${context.baseUrl}/api/sessions/${sessionId}/export`;
  const activeBefore = taskTracker.count();
  const originalDestroy = PDFDocument.prototype.destroy;
  let destroyedDocuments = 0;
  t.mock.method(PDFDocument.prototype, "destroy", function (this: InstanceType<typeof PDFDocument>, ...args: Parameters<typeof originalDestroy>) {
    destroyedDocuments++;
    return originalDestroy.apply(this, args);
  });
  const held: { stream: Readable; signal: AbortSignal }[] = [];
  t.mock.method(pdfCloudPhotos, "open", async (_bucket: string, _key: string, signal: AbortSignal) => {
    const stream = new Readable({ read() {} });
    held.push({ stream, signal });
    return stream;
  });
  const waitFor = async (predicate: () => boolean) => {
    for (let i = 0; i < 400 && !predicate(); i++) await new Promise(r => setTimeout(r, 10));
    assert.ok(predicate(), "cancellation lifecycle settled within its bound");
  };
  const foreignSession = await storage.createSession({
    name: "PDF cancellation foreign route", userId: context.userId,
  });
  for (const layout of ["pdf", "pdf/exploded"]) {
    const create = async () => {
      const start = await fetch(`${base}/${layout}/start`, { method: "POST", headers });
      assert.equal(start.status, 200);
      return (await start.json() as {jobId: string}).jobId;
    };
    const jobId = await create();
    const otherJob = await create();
    const foreignHeaders = { ...headers, "x-test-identity": foreignUserId };
    const foreignStart = await fetch(`${base}/${layout}/start`, { method: "POST", headers: foreignHeaders });
    assert.equal(foreignStart.status, 200);
    const { jobId: foreignJobId } = await foreignStart.json() as {jobId: string};
    assert.equal((await fetch(`${base}/pdf/${foreignJobId}`, { method: "DELETE", headers })).status, 404);
    for (const [routeSession, identity] of [
      [sessionId, foreignUserId],
      [foreignSession.id, context.userId],
    ] as const) {
      const response = await fetch(`${context.baseUrl}/api/sessions/${routeSession}/export/pdf/${jobId}`, {
        method: "DELETE", headers: { ...headers, "x-test-identity": identity },
      });
      assert.equal(response.status, 404);
      assert.deepEqual(await response.json(), { error: "Job not found" });
    }
    const before = held.length;
    const destroyedBefore = destroyedDocuments;
    const generated = await fetch(`${base}/${layout}?jobId=${jobId}&quality=standard`, { headers });
    assert.equal(generated.status, 200);
    await generated.arrayBuffer();
    await waitFor(() => held.length > before);
    const cancelled = await fetch(`${base}/pdf/${jobId}`, { method: "DELETE", headers });
    assert.equal(cancelled.status, 204);
    await waitFor(() => held.slice(before).every(read => read.signal.aborted && read.stream.destroyed) &&
      taskTracker.count() === activeBefore);
    assert.ok(destroyedDocuments > destroyedBefore, "cancellation destroys the real PDF renderer");
    assert.equal(taskTracker.getSessionTasks(sessionId).pdf, false);
    // A late source completion cannot publish a result or revive this ID.
    for (const read of held.slice(before)) read.stream.push(null);
    for (const suffix of [`pdf/progress/${jobId}`, `pdf/download/${jobId}`, `${layout}?jobId=${jobId}`]) {
      const response = await fetch(`${base}/${suffix}`, { headers });
      assert.equal(response.status, 404);
      await response.arrayBuffer();
    }
    const untouched = await fetch(`${base}/pdf/progress/${otherJob}`, { headers });
    assert.equal(untouched.status, 200);
    assert.equal((await untouched.json() as {complete: boolean}).complete, false);
    assert.equal((await fetch(`${base}/pdf/${otherJob}`, { method: "DELETE", headers })).status, 204);
    assert.equal((await fetch(`${base}/pdf/progress/${foreignJobId}`, { headers: foreignHeaders })).status, 200);
    assert.equal((await fetch(`${base}/pdf/${foreignJobId}`, { method: "DELETE", headers: foreignHeaders })).status, 204);
  }
});

test("PDF job progress and download responses expose only allowlisted failure details", { timeout: 30_000 }, async (t) => {
  const context = await buildProductionPatchRouteContext(false, false, (req) =>
    typeof req.headers["x-test-identity"] === "string" ? req.headers["x-test-identity"] : null,
  );
  t.after(() => context.cleanup());
  try {

  const sessionId = (await storage.getPhoto(context.photoId))!.sessionId;
  const sentinel = "/private/reports/export-secret.pem api_key=PDF_PRIVATE_SENTINEL_7f8c";
  let thrownError: Error = new Error(`Unable to read ${sentinel}`);
  t.mock.method(storage, "getSessionEntries", async () => {
    throw thrownError;
  });
  t.mock.method(storage, "getSessionPhotos", async () => {
    throw thrownError;
  });

  const headers = { "x-test-identity": context.userId };
  const runFailedJob = async (
    expectedFailure: { code: string; message: string; photoId?: number },
    layout: "standard" | "exploded",
  ) => {
    const exportPath = layout === "exploded" ? "pdf/exploded" : "pdf";
    const start = await fetch(`${context.baseUrl}/api/sessions/${sessionId}/export/${exportPath}/start`, {
      method: "POST",
      headers,
      signal: AbortSignal.timeout(5_000),
    });
    assert.equal(start.status, 200);
    const { jobId } = await start.json() as { jobId: string };

    const generation = await fetch(
      `${context.baseUrl}/api/sessions/${sessionId}/export/${exportPath}?jobId=${encodeURIComponent(jobId)}&quality=standard`,
      { headers, signal: AbortSignal.timeout(5_000) },
    );
    assert.equal(generation.status, 200);

    let progressBody: any;
    for (let attempt = 0; attempt < 100; attempt++) {
      const progress = await fetch(
        `${context.baseUrl}/api/sessions/${sessionId}/export/pdf/progress/${jobId}`,
        { headers, signal: AbortSignal.timeout(5_000) },
      );
      assert.equal(progress.status, 200);
      progressBody = await progress.json();
      if (progressBody.complete) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(progressBody.complete, true, "failed generation must settle its background job");
    assert.deepEqual(progressBody.failure, expectedFailure);
    assert.equal(JSON.stringify(progressBody).includes(sentinel), false);

    const download = await fetch(
      `${context.baseUrl}/api/sessions/${sessionId}/export/pdf/download/${jobId}`,
      { headers, signal: AbortSignal.timeout(5_000) },
    );
    assert.equal(download.status, 500);
    const downloadBody = await download.json();
    assert.deepEqual(downloadBody.failure, expectedFailure);
    assert.equal(JSON.stringify(downloadBody).includes(sentinel), false);
  };

  for (const layout of ["standard", "exploded"] as const) {
    thrownError = new Error(`Unable to read ${sentinel}`);
    await runFailedJob({
      code: "PDF_EXPORT_FAILED",
      message: "PDF export failed. Please try again. If the problem persists, contact support.",
    }, layout);

    thrownError = new PdfPhotoError(987654321);
    await runFailedJob({
      code: "PHOTO_UNAVAILABLE",
      message: "Could not load report photo 987654321. Retry the export; if it still fails, replace or remove that photo before exporting.",
      photoId: 987654321,
    }, layout);
  }
  } catch (error) {
    await fsPromises.mkdir(".local/pdf-test-evidence", { recursive: true });
    await fsPromises.writeFile(".local/pdf-test-evidence/public-failure-error.txt",
      error instanceof Error ? error.stack ?? error.message : String(error));
    throw error;
  }
});

test("mounted uploaded-photo route enforces per-user image access", { timeout: 30_000 }, async (t) => {
  const context = await buildProductionPatchRouteContext(false, false, (req) =>
    typeof req.headers["x-test-identity"] === "string" ? req.headers["x-test-identity"] : null,
  );
  const filename = `${context.userId}-photo.jpg`;
  const filePath = `${process.cwd()}/uploads/${filename}`;
  let fileCreated = false;
  t.after(async () => {
    try {
      t.mock.restoreAll();
      if (fileCreated) await fsPromises.unlink(filePath);
    } finally {
      await context.cleanup();
    }
  });

  const fixtureBytes = await sharp(randomBytes(12), {
    raw: { width: 2, height: 2, channels: 3 },
  }).jpeg().toBuffer();
  // Exclusive creation and exact-path cleanup cannot overwrite or remove an
  // existing upload. All database rows belong to the disposable fixture schema.
  await fsPromises.writeFile(filePath, fixtureBytes, { flag: "wx" });
  fileCreated = true;
  const unrelatedUserId = `unrelated-photo-user-${randomUUID()}`;
  await db.insert(authUsers).values({
    id: unrelatedUserId,
    clerkUserId: unrelatedUserId,
    approved: true,
    rejected: false,
    role: "User",
  });
  assert.equal((await authStorage.getUser(unrelatedUserId))?.approved, true);
  const photo = await storage.getPhoto(context.photoId);
  assert.equal(photo?.objectStorageKey, `/uploads/${filename}`);
  assert.equal((await storage.getSession(photo!.sessionId))?.userId, context.userId);
  assert.equal(await storage.getCollaborator(photo!.sessionId, unrelatedUserId), undefined);

  // Keep this authorization test independent of cloud credentials/availability.
  // The owner still streams the actual temporary file via the production route.
  const cloudReads = t.mock.method(objectStorageClient, "bucket", () => {
    throw new Error("Cloud storage unavailable in uploaded-photo access fixture");
  });
  const request = (identity?: string) => fetch(`${context.baseUrl}/uploads/${filename}`, {
    headers: identity ? { "x-test-identity": identity } : {},
    signal: AbortSignal.timeout(10_000),
    redirect: "manual",
  });
  const assertDenied = async (response: Response, status: number, expectedBody: unknown) => {
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.equal(response.status, status);
    assert.match(response.headers.get("content-type") ?? "", /^application\/json\b/);
    assert.equal(bytes.includes(fixtureBytes), false, "denied responses must not contain the photo bytes");
    assert.deepEqual(JSON.parse(bytes.toString("utf8")), expectedBody);
    assert.equal(cloudReads.mock.callCount(), 0, "denied requests must not reach image storage");
  };

  await t.test("no session is rejected without image bytes", async () => {
    await assertDenied(await request(), 401, { message: "Unauthorized" });
  });
  await t.test("an approved unrelated account is denied without image bytes", async () => {
    await assertDenied(await request(unrelatedUserId), 403, { error: "Access denied" });
  });
  await t.test("the authorized owner receives the exact JPEG bytes", async () => {
    const response = await request(context.userId);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "image/jpeg");
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), fixtureBytes);
    assert.equal(cloudReads.mock.callCount(), 1);
  });
});

test("isolated browser image storage skips GCS without bypassing photo authorization", { timeout: 45_000 }, async (t) => {
  const previousIsolated = process.env.BROWSER_TEST_ISOLATED;
  const previousLocalImageStorage = process.env.BROWSER_TEST_LOCAL_IMAGE_STORAGE;
  const previousLocalImageDir = process.env.BROWSER_TEST_LOCAL_IMAGE_DIR;
  const localImageDir = await fsPromises.mkdtemp(join(tmpdir(), "route-browser-images-"));
  process.env.BROWSER_TEST_ISOLATED = "1";
  process.env.BROWSER_TEST_LOCAL_IMAGE_STORAGE = "1";
  process.env.BROWSER_TEST_LOCAL_IMAGE_DIR = localImageDir;
  let context: Awaited<ReturnType<typeof buildProductionPatchRouteContext>>;
  try {
    context = await buildProductionPatchRouteContext(false, false, (req) =>
      typeof req.headers["x-test-identity"] === "string"
        ? req.headers["x-test-identity"]
        : null,
    );
  } catch (error) {
    if (previousIsolated === undefined) delete process.env.BROWSER_TEST_ISOLATED;
    else process.env.BROWSER_TEST_ISOLATED = previousIsolated;
    if (previousLocalImageStorage === undefined) delete process.env.BROWSER_TEST_LOCAL_IMAGE_STORAGE;
    else process.env.BROWSER_TEST_LOCAL_IMAGE_STORAGE = previousLocalImageStorage;
    if (previousLocalImageDir === undefined) delete process.env.BROWSER_TEST_LOCAL_IMAGE_DIR;
    else process.env.BROWSER_TEST_LOCAL_IMAGE_DIR = previousLocalImageDir;
    await fsPromises.rm(localImageDir, { recursive: true, force: true });
    throw error;
  }

  let uploadedFilePath: string | undefined;
  t.after(async () => {
    try {
      t.mock.restoreAll();
      if (uploadedFilePath) await fsPromises.unlink(uploadedFilePath).catch(() => {});
      await context.cleanup();
    } finally {
      if (previousIsolated === undefined) delete process.env.BROWSER_TEST_ISOLATED;
      else process.env.BROWSER_TEST_ISOLATED = previousIsolated;
      if (previousLocalImageStorage === undefined) delete process.env.BROWSER_TEST_LOCAL_IMAGE_STORAGE;
      else process.env.BROWSER_TEST_LOCAL_IMAGE_STORAGE = previousLocalImageStorage;
      if (previousLocalImageDir === undefined) delete process.env.BROWSER_TEST_LOCAL_IMAGE_DIR;
      else process.env.BROWSER_TEST_LOCAL_IMAGE_DIR = previousLocalImageDir;
      await fsPromises.rm(localImageDir, { recursive: true, force: true });
    }
  });

  let cloudCalls = 0;
  t.mock.method(objectStorageClient, "bucket", () => {
    cloudCalls++;
    throw new Error("Cloud storage must not be used by isolated browser image storage");
  });

  const unrelatedUserId = `unrelated-local-photo-user-${randomUUID()}`;
  await db.insert(authUsers).values({
    id: unrelatedUserId,
    clerkUserId: unrelatedUserId,
    approved: true,
    rejected: false,
    role: "User",
  });

  const imageBytes = await sharp({
    create: { width: 3, height: 2, channels: 3, background: "#7351a2" },
  }).png().toBuffer();
  const uploadResponse = await fetch(`${context.baseUrl}/api/uploads/direct`, {
    method: "POST",
    headers: {
      "x-test-identity": context.userId,
      "content-type": "multipart/form-data; boundary=upload-route-fixture",
    },
    body: uploadMultipart(imageBytes, "image/png", "browser-local.png"),
  });
  assert.equal(uploadResponse.status, 200, "isolated direct upload succeeds");
  const upload = await uploadResponse.json() as { objectPath: string };
  assert.match(upload.objectPath, /^\/uploads\/[A-Za-z0-9._-]+\.png$/);
  const filename = upload.objectPath.slice("/uploads/".length);
  uploadedFilePath = join(localImageDir, filename);
  assert.deepEqual(await fsPromises.readFile(uploadedFilePath), imageBytes,
    "isolated uploads persist the exact validated image bytes locally");

  const existingPhoto = await storage.getPhoto(context.photoId);
  assert.ok(existingPhoto);
  const registerResponse = await fetch(
    `${context.baseUrl}/api/sessions/${existingPhoto.sessionId}/photos`,
    {
      method: "POST",
      headers: {
        "x-test-identity": context.userId,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        objectStorageKey: upload.objectPath,
        originalFilename: "browser-local.png",
        mimeType: "image/png",
        fileSize: imageBytes.length,
        aisle: "A",
        section: "1",
        notes: "",
        isDetailShot: false,
      }),
    },
  );
  assert.equal(registerResponse.status, 200, "uploaded image registers to its session");

  const getImage = (identity?: string) => fetch(`${context.baseUrl}${upload.objectPath}`, {
    ...(identity ? { headers: { "x-test-identity": identity } } : {}),
    redirect: "manual",
  });
  const anonymous = await getImage();
  const anonymousBytes = Buffer.from(await anonymous.arrayBuffer());
  assert.equal(anonymous.status, 401);
  assert.equal(anonymousBytes.includes(imageBytes), false,
    "unauthenticated requests never receive local image bytes");

  const unrelated = await getImage(unrelatedUserId);
  const unrelatedBytes = Buffer.from(await unrelated.arrayBuffer());
  assert.equal(unrelated.status, 403);
  assert.equal(unrelatedBytes.includes(imageBytes), false,
    "unrelated approved users never receive local image bytes");

  const owner = await getImage(context.userId);
  assert.equal(owner.status, 200);
  assert.equal(owner.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await owner.arrayBuffer()), imageBytes,
    "authorized reads return the exact locally stored image bytes");
  assert.equal(cloudCalls, 0, "isolated local uploads, reads, and denied reads never reach GCS");
});

test("authenticated session creation validates and inserts through the mounted route", async (t) => {
  const context = await buildProductionPatchRouteContext();
  t.after(context.cleanup);

  const originalCreateSession = storage.createSession;
  let insertCalls = 0;
  (storage as any).createSession = async (session: Parameters<typeof storage.createSession>[0]) => {
    insertCalls++;
    return originalCreateSession.call(storage, session);
  };

  try {
    const invalid = await httpReq(context.baseUrl, "POST", "/api/sessions", {
      body: { name: "  ", location: 42, userId: "attacker-controlled" },
    });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.code, SESSION_VALIDATION_ERROR_CODE);
    assert.deepEqual(invalid.body.errors.name, ["Session name is required"]);
    assert.ok(Array.isArray(invalid.body.errors.location));
    assert.equal(typeof invalid.body.errors.location[0], "string");
    assert.equal(insertCalls, 0, "invalid values must not reach storage");

    const valid = await httpReq(context.baseUrl, "POST", "/api/sessions", {
      body: { name: "  Valid endpoint session  ", location: "Dock 4", userId: "attacker-controlled" },
    });
    assert.equal(valid.status, 200);
    assert.equal(valid.body.name, "Valid endpoint session");
    assert.equal(valid.body.location, "Dock 4");
    assert.equal(valid.body.userId, context.userId);
    assert.ok(Number.isInteger(valid.body.id));
    assert.equal(insertCalls, 1);
  } finally {
    (storage as any).createSession = originalCreateSession;
  }
});

test("mounted session creation keeps storage failures generic", async (t) => {
  const context = await buildProductionPatchRouteContext();
  t.after(context.cleanup);

  const originalCreateSession = storage.createSession;
  (storage as any).createSession = async () => {
    throw new Error("private database failure details");
  };
  try {
    const response = await httpReq(context.baseUrl, "POST", "/api/sessions", {
      body: { name: "Valid endpoint session", location: "Dock 4" },
    });
    assert.equal(response.status, 500);
    assert.deepEqual(response.body, { message: "Failed to create session" });
    assert.doesNotMatch(JSON.stringify(response.body), /private database failure details/);
  } finally {
    (storage as any).createSession = originalCreateSession;
  }
});

function uploadMultipart(bytes: Buffer, mime: string, filename: string): Buffer {
  const boundary = "upload-route-fixture";
  return Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`),
    bytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
}

function testPngChunk(type: string, data: Buffer): Buffer {
  const chunk = Buffer.concat([Buffer.from(type), data]);
  let crc = 0xffffffff;
  for (const byte of chunk) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([length, chunk, checksum]);
}

function testPngWithDimensions(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    testPngChunk("IHDR", header),
    testPngChunk("IDAT", deflateSync(Buffer.from([0, 255, 0, 0, 255]))),
    testPngChunk("IEND", Buffer.alloc(0)),
  ]);
}

test("production upload routes validate image content before all persistence and replacement effects", { timeout: 90_000 }, async () => {
  const context = await buildProductionPatchRouteContext();
  const registeredPhoto = await storage.getPhoto(context.photoId);
  assert.ok(registeredPhoto?.objectStorageKey);
  assert.equal(await storage.isStorageKeyReferenced(registeredPhoto.objectStorageKey), true);
  assert.equal(await storage.isStorageKeyReferenced(`/objects${registeredPhoto.objectStorageKey}`), true);
  const referenceUserId = `profile-image-reference-${randomUUID()}`;
  const referencedAvatarKey = `/uploads/${randomUUID()}.jpg`;
  const referencedLogoKey = `/uploads/${randomUUID()}.png`;
  await db.insert(authUsers).values({ id: referenceUserId, customAvatarKey: referencedAvatarKey });
  await storage.upsertUserSettings(referenceUserId, { companyLogoKey: referencedLogoKey });
  assert.equal(await storage.isStorageKeyReferenced(referencedAvatarKey), true);
  assert.equal(await storage.isStorageKeyReferenced(`/objects${referencedAvatarKey}`), true);
  assert.equal(await storage.isStorageKeyReferenced(referencedLogoKey), true);
  assert.equal(await storage.isStorageKeyReferenced("/uploads/unreferenced-profile-image.png"), false);
  const mutableStorage = storage as any;
  const mutableAuthStorage = authStorage as any;
  const mutableObjectStorage = objectStorageClient as any;
  const originals = {
    reservePhotoUploadIntent: mutableStorage.reservePhotoUploadIntent,
    beginProfileImageReplacement: mutableStorage.beginProfileImageReplacement,
    completeProfileImageReplacement: mutableStorage.completeProfileImageReplacement,
    enqueueProfileImageCleanup: mutableStorage.enqueueProfileImageCleanup,
    getDueProfileImageCleanupJobs: mutableStorage.getDueProfileImageCleanupJobs,
    recordProfileImageCleanupFailure: mutableStorage.recordProfileImageCleanupFailure,
    deleteProfileImageCleanupJob: mutableStorage.deleteProfileImageCleanupJob,
    deleteProfileImageCleanupJobForKey: mutableStorage.deleteProfileImageCleanupJobForKey,
    getUserSettings: mutableStorage.getUserSettings,
    upsertUserSettings: mutableStorage.upsertUserSettings,
    isStorageKeyReferenced: mutableStorage.isStorageKeyReferenced,
    getUser: mutableAuthStorage.getUser,
    updateUserAvatar: mutableAuthStorage.updateUserAvatar,
    bucket: mutableObjectStorage.bucket,
    fetch: globalThis.fetch,
    writeFile: fsPromises.writeFile,
  };
  const writes: Array<{ objectName: string; contentType: string; bytes: Buffer }> = [];
  const intents: Array<{ key: string; userId: string }> = [];
  const deletes: string[] = [];
  const objects = new Map<string, Buffer>();
  const avatarChanges: Array<string | null> = [];
  const logoChanges: Array<string | null> = [];
  const lifecycle: string[] = [];
  const retainedKeys = new Set<string>();
  const imageRevisions = new Map<string, number>();
  const cleanupJobs = new Map<string, { id: number; objectPath: string; retryCount: number; nextAttemptAt: Date | null; createdAt: Date }>();
  let nextCleanupJobId = 1;
  let directUploadCount = 0;
  let avatarKey: string | null = "/uploads/previous-avatar.jpg";
  let settings: { companyLogoKey: string | null } = { companyLogoKey: "/uploads/previous-logo.png" };
  let failNextStorageWrite = false;
  let failLocalWrite = false;
  let stallLocalWrite = false;
  let failLogoPersistence = false;
  let failAvatarPersistence = false;
  let failSharpToBufferCall: number | undefined;
  let sharpToBufferCalls = 0;
  let pauseNextSharpToBuffer: { started: () => void; wait: Promise<void> } | undefined;
  const sharpPrototype = Object.getPrototypeOf(sharp(Buffer.from("test")));
  const originalSharpToBuffer = sharpPrototype.toBuffer;

  try {
    mutableStorage.reservePhotoUploadIntent = async (key: string, userId: string) => {
      intents.push({ key, userId });
    };
    mutableStorage.beginProfileImageReplacement = async (userId: string, imageType: "avatar" | "logo") => {
      const revisionKey = `${userId}:${imageType}`;
      const revision = (imageRevisions.get(revisionKey) ?? 0) + 1;
      imageRevisions.set(revisionKey, revision);
      return revision;
    };
    mutableStorage.completeProfileImageReplacement = async (
      userId: string,
      imageType: "avatar" | "logo",
      revision: number,
      objectPath: string,
    ) => {
      const revisionKey = `${userId}:${imageType}`;
      const currentKey = imageType === "avatar" ? avatarKey : settings.companyLogoKey;
      if (revision !== imageRevisions.get(revisionKey)) {
        return imageType === "avatar"
          ? { kind: "stale", currentKey, user: { customAvatarKey: currentKey } }
          : { kind: "stale", currentKey, settings: { companyLogoKey: currentKey } };
      }
      if (imageType === "avatar" && failAvatarPersistence) {
        failAvatarPersistence = false;
        throw new Error("injected avatar persistence failure");
      }
      if (imageType === "logo" && failLogoPersistence) {
        failLogoPersistence = false;
        throw new Error("injected logo persistence failure");
      }
      const previousKey = currentKey;
      if (imageType === "avatar") {
        avatarKey = objectPath;
        avatarChanges.push(objectPath);
        lifecycle.push(`avatar-saved:${objectPath}`);
        return { kind: "applied", currentKey: objectPath, previousKey, user: { customAvatarKey: objectPath } };
      }
      settings = { ...settings, companyLogoKey: objectPath };
      logoChanges.push(objectPath);
      lifecycle.push(`logo-saved:${objectPath}`);
      return { kind: "applied", currentKey: objectPath, previousKey, settings: { ...settings } };
    };
    mutableStorage.enqueueProfileImageCleanup = async (objectPath: string) => {
      if (!cleanupJobs.has(objectPath)) {
        cleanupJobs.set(objectPath, {
          id: nextCleanupJobId++,
          objectPath,
          retryCount: 0,
          nextAttemptAt: new Date(0),
          createdAt: new Date(),
        });
      }
    };
    mutableStorage.getDueProfileImageCleanupJobs = async (now = new Date()) =>
      [...cleanupJobs.values()].filter(job => job.nextAttemptAt && job.nextAttemptAt <= now).slice(0, 50);
    mutableStorage.recordProfileImageCleanupFailure = async (
      job: { id: number; objectPath: string; retryCount: number },
      now = new Date(),
    ) => {
      const retryCount = Math.min(6, job.retryCount + 1);
      cleanupJobs.set(job.objectPath, {
        ...job,
        retryCount,
        nextAttemptAt: retryCount >= 6
          ? null
          : new Date(now.getTime() + Math.min(60 * 60 * 1000, 60 * 1000 * 2 ** (retryCount - 1))),
        createdAt: cleanupJobs.get(job.objectPath)?.createdAt ?? new Date(),
      });
    };
    mutableStorage.deleteProfileImageCleanupJob = async (id: number) => {
      for (const [key, job] of cleanupJobs) if (job.id === id) cleanupJobs.delete(key);
    };
    mutableStorage.deleteProfileImageCleanupJobForKey = async (objectPath: string) => {
      cleanupJobs.delete(objectPath);
      cleanupJobs.delete(objectPath.startsWith("/objects/") ? objectPath.slice("/objects".length) : `/objects${objectPath}`);
    };
    mutableStorage.getUserSettings = async () => ({ ...settings });
    mutableStorage.upsertUserSettings = async (_userId: string, patch: { companyLogoKey: string | null }) => {
      lifecycle.push(`logo-save-attempt:${patch.companyLogoKey}`);
      if (failLogoPersistence) {
        failLogoPersistence = false;
        throw new Error("injected logo persistence failure");
      }
      settings = { ...settings, ...patch };
      logoChanges.push(settings.companyLogoKey);
      lifecycle.push(`logo-saved:${settings.companyLogoKey}`);
      return { ...settings };
    };
    mutableStorage.isStorageKeyReferenced = async (key: string) => {
      lifecycle.push(`reference-check:${key}`);
      return key === avatarKey || key === settings.companyLogoKey || retainedKeys.has(key);
    };
    mutableAuthStorage.getUser = async (userId: string) => {
      const existingUser = await originals.getUser.call(mutableAuthStorage, userId);
      return existingUser ? { ...existingUser, customAvatarKey: avatarKey } : undefined;
    };
    mutableAuthStorage.updateUserAvatar = async (_userId: string, key: string | null) => {
      lifecycle.push(`avatar-save-attempt:${key}`);
      if (failAvatarPersistence) {
        failAvatarPersistence = false;
        throw new Error("injected avatar persistence failure");
      }
      avatarKey = key;
      avatarChanges.push(key);
      lifecycle.push(`avatar-saved:${key}`);
      return { customAvatarKey: key };
    };
    mutableObjectStorage.bucket = (_bucketName: string) => ({
      file: (objectName: string) => ({
        delete: async () => {
          deletes.push(objectName);
          lifecycle.push(`delete:${objectName.split("/").at(-1)}`);
          objects.delete(objectName.split("/").at(-1)!);
        },
      }),
    });
    (fsPromises as any).writeFile = (...args: any[]) => {
      if (stallLocalWrite) {
        const signal = args[2]?.signal as AbortSignal | undefined;
        if (!signal) return Promise.reject(new Error("bounded storage write did not receive an abort signal"));
        return new Promise((_, reject) => {
          const abort = () => reject(signal.reason ?? new Error("storage write aborted"));
          if (signal.aborted) abort();
          else signal.addEventListener("abort", abort, { once: true });
        });
      }
      if (failLocalWrite) return Promise.reject(new Error("injected local storage failure"));
      return (originals.writeFile as any)(...args);
    };
    sharpPrototype.toBuffer = function (...args: any[]) {
      sharpToBufferCalls++;
      if (pauseNextSharpToBuffer) {
        const paused = pauseNextSharpToBuffer;
        pauseNextSharpToBuffer = undefined;
        paused.started();
        return paused.wait.then(() => originalSharpToBuffer.apply(this, args));
      }
      if (failSharpToBufferCall === sharpToBufferCalls) {
        failSharpToBufferCall = undefined;
        return Promise.reject(new Error("injected image processing failure"));
      }
      return originalSharpToBuffer.apply(this, args);
    };

    const originalFetch = originals.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "http://127.0.0.1:1106/object-storage/signed-object-url") {
        return new Response(JSON.stringify({ signed_url: "https://upload-fixture.invalid/object" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "https://upload-fixture.invalid/object" && init?.method === "PUT") {
        if (failNextStorageWrite) {
          failNextStorageWrite = false;
          return new Response(null, { status: 500 });
        }
        const body = init.body;
        const bytes = Buffer.isBuffer(body)
          ? Buffer.from(body)
          : body instanceof Uint8Array
            ? Buffer.from(body)
            : Buffer.from(await new Response(body as BodyInit).arrayBuffer());
        const contentType = (init.headers as Record<string, string>)["Content-Type"];
        const objectName = writes.length ? `captured-${writes.length}` : "captured-0";
        writes.push({ objectName, contentType, bytes });
        objects.set(objectName.split("/").at(-1)!, bytes);
        return new Response(null, { status: 200 });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    const postImage = async (route: string, bytes: Buffer, mime: string, filename: string) => {
      const boundary = "upload-route-fixture";
      return fetch(`${context.baseUrl}${route}`, {
        method: "POST",
        headers: { "Content-Type": `multipart/form-data; boundary=${boundary}` },
        body: uploadMultipart(bytes, mime, filename),
      });
    };

    const validImages = [];
    for (const format of ["jpeg", "png", "webp"] as const) {
      validImages.push({
        format,
        contentType: `image/${format}`,
        bytes: await sharp({
          create: { width: 18, height: 12, channels: 3, background: "#8a4632" },
        })[format]().toBuffer(),
      });
    }

    let startPausedDecode!: () => void;
    let finishPausedDecode!: () => void;
    const pausedDecodeStarted = new Promise<void>((resolve) => { startPausedDecode = resolve; });
    const pausedDecodeGate = new Promise<void>((resolve) => { finishPausedDecode = resolve; });
    pauseNextSharpToBuffer = { started: startPausedDecode, wait: pausedDecodeGate };
    const heldUpload = postImage(
      "/api/uploads/direct",
      validImages[0].bytes,
      validImages[0].contentType,
      "held-upload.jpg",
    );
    await pausedDecodeStarted;
    const busyRoutes = [
      ["/api/uploads/direct", validImages[0]],
      ["/api/user/profile/avatar", validImages[1]],
      ["/api/settings/logo", validImages[2]],
    ] as const;
    try {
      for (const [route, image] of busyRoutes) {
        const rejectedBusyUpload = await postImage(
          route,
          image.bytes,
          image.contentType,
          `busy-${image.format}`,
        );
        assert.equal(rejectedBusyUpload.status, 503, `${image.format} upload is rejected while the slot is occupied`);
        assert.deepEqual(await rejectedBusyUpload.json(), { message: IMAGE_UPLOAD_BUSY_MESSAGE });
      }
    } finally {
      finishPausedDecode();
    }
    assert.equal((await heldUpload).status, 200, "the admitted upload completes after decoding");
    directUploadCount++;
    assert.equal(
      (await postImage("/api/uploads/direct", validImages[1].bytes, validImages[1].contentType, "after-success.png")).status,
      200,
      "the slot is available after successful decoding",
    );
    directUploadCount++;
    assert.equal(
      (await postImage("/api/uploads/direct", Buffer.from("not an image"), "image/png", "invalid.png")).status,
      400,
      "invalid image content is rejected",
    );
    assert.equal(
      (await postImage("/api/uploads/direct", validImages[2].bytes, validImages[2].contentType, "after-invalid.webp")).status,
      200,
      "the slot is available after invalid image content",
    );
    directUploadCount++;
    sharpToBufferCalls = 0;
    failSharpToBufferCall = 1;
    assert.equal(
      (await postImage("/api/uploads/direct", validImages[0].bytes, validImages[0].contentType, "decoder-error.jpg")).status,
      400,
      "decoder errors are rejected as invalid image content",
    );
    assert.equal(failSharpToBufferCall, undefined, "the decoder error was injected");
    assert.equal(
      (await postImage("/api/uploads/direct", validImages[1].bytes, validImages[1].contentType, "after-decoder-error.png")).status,
      200,
      "the slot is available after a decoder error",
    );
    directUploadCount++;
    assert.equal(intents.length, directUploadCount, "successful slot-recovery uploads each create one intent");

    objects.set("previous-avatar.jpg", Buffer.from("old avatar"));
    objects.set("previous-logo.png", Buffer.from("old logo"));
    assert.equal(directUploadCount, 4, "four setup uploads succeeded");
    assert.equal(intents.length, directUploadCount, "four successful setup uploads each create an intent");
    const directUploadCountBeforeLoop = directUploadCount;
    const intentCountBeforeDirectUploadLoop = intents.length;
    for (const image of validImages) {
      const direct = await postImage("/api/uploads/direct", image.bytes, image.contentType, "not-the-real-type.svg");
      assert.equal(direct.status, 200);
      directUploadCount++;
      const directBody = await direct.json() as { objectPath: string; metadata: { name: string; contentType: string } };
      assert.equal(directBody.metadata.name, "not-the-real-type.svg");
      assert.equal(directBody.metadata.contentType, image.contentType);
      assert.match(directBody.objectPath, new RegExp(`${image.format === "jpeg" ? "\\.jpg" : `\\.${image.format}`}\\s*$`));
      assert.deepEqual(writes.at(-1)?.bytes, image.bytes, "direct uploads keep original bytes");
      assert.equal(writes.at(-1)?.contentType, image.contentType);
      assert.equal(
        intents.length - intentCountBeforeDirectUploadLoop,
        directUploadCount - directUploadCountBeforeLoop,
        "each stored direct photo gets an intent",
      );

      const avatar = await postImage("/api/user/profile/avatar", image.bytes, image.contentType, "avatar-misleading.gif");
      assert.equal(avatar.status, 200);
      assert.match(avatarKey!, /^\/uploads\/avatar-.*\.jpg$/);
      assert.equal(writes.at(-1)?.contentType, "image/jpeg");
      assert.equal((await sharp(writes.at(-1)!.bytes).metadata()).format, "jpeg");

      const logo = await postImage("/api/settings/logo", image.bytes, image.contentType, "logo-misleading.webp");
      assert.equal(logo.status, 200);
      assert.match(settings.companyLogoKey!, /^\/uploads\/logo-.*\.png$/);
      assert.equal(writes.at(-1)?.contentType, "image/png");
      assert.equal((await sharp(writes.at(-1)!.bytes).metadata()).format, "png");
    }
    assert.ok(
      lifecycle.indexOf(`avatar-saved:${avatarChanges[0]}`) < lifecycle.indexOf("delete:previous-avatar.jpg"),
      "the new avatar reference is saved before deleting the previous avatar",
    );
    assert.ok(
      lifecycle.indexOf(`logo-saved:${logoChanges[0]}`) < lifecycle.indexOf("delete:previous-logo.png"),
      "the new logo reference is saved before deleting the previous logo",
    );

    const png = validImages.find(image => image.format === "png")!.bytes;
    const jpeg = validImages.find(image => image.format === "jpeg")!.bytes;
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="3"/>');
    const gif = Buffer.from("GIF89a\x01\x00\x01\x00\x80\x00\x00");
    const rejected = [
      ["arbitrary bytes", Buffer.from("not an image"), "image/png"],
      ["SVG disguised as PNG", svg, "image/png"],
      ["GIF disguised as PNG", gif, "image/png"],
      ["conflicting MIME", jpeg, "image/png"],
      ["zero bytes", Buffer.alloc(0), "image/png"],
      ["truncated PNG", png.subarray(0, png.length - 8), "image/png"],
      ["pixel-limit PNG", testPngWithDimensions(5_000, 5_000), "image/png"],
    ] as const;

    avatarKey = "/uploads/previous-avatar.jpg";
    settings = { companyLogoKey: "/uploads/legacy-logo.png" };
    const existingAvatar = Buffer.from("existing avatar bytes");
    objects.set("previous-avatar.jpg", existingAvatar);
    const existingLogo = Buffer.from("existing logo bytes");
    objects.set("legacy-logo.png", existingLogo);
    const before = {
      writes: writes.length,
      intents: intents.length,
      avatarChanges: avatarChanges.length,
      logoChanges: logoChanges.length,
      deletes: deletes.length,
      objects: [...objects.entries()].map(([key, bytes]) => [key, Buffer.from(bytes)]),
    };
    const routes = [
      ["/api/uploads/direct", "error"],
      ["/api/user/profile/avatar", "message"],
      ["/api/settings/logo", "message"],
    ] as const;
    for (const [label, bytes, mime] of rejected) {
      for (const [route, envelope] of routes) {
        const response = await postImage(route, bytes, mime, "renamed-valid.png");
        assert.equal(response.status, 400, `${label} at ${route}`);
        assert.deepEqual(await response.json(), { [envelope]: INVALID_IMAGE_CONTENT_MESSAGE }, `${label} at ${route}`);
      }
    }
    assert.equal(writes.length, before.writes, "invalid files never reach cloud or local-fallback persistence");
    assert.equal(intents.length, before.intents, "invalid direct photos create no upload intents");
    assert.equal(avatarKey, "/uploads/previous-avatar.jpg");
    assert.equal(avatarChanges.length, before.avatarChanges, "rejected avatars do not change the profile reference");
    assert.deepEqual(settings, { companyLogoKey: "/uploads/legacy-logo.png" });
    assert.equal(logoChanges.length, before.logoChanges, "rejected logos do not update settings");
    assert.equal(deletes.length, before.deletes, "rejected logos do not delete the existing object");
    assert.deepEqual([...objects.entries()], before.objects, "existing stored logo bytes remain unchanged");

    const validImage = validImages[0];
    for (const route of ["/api/user/profile/avatar", "/api/settings/logo"]) {
      const oldAvatarKey: string | null = avatarKey;
      const oldLogoKey: string | null = settings.companyLogoKey;
      sharpToBufferCalls = 0;
      failSharpToBufferCall = 2;
      const response = await postImage(route, validImage.bytes, validImage.contentType, "processing-failure.png");
      assert.equal(response.status, 500, `processing failure at ${route}`);
      assert.equal(avatarKey, oldAvatarKey, `processing failure preserves the avatar at ${route}`);
      assert.equal(settings.companyLogoKey, oldLogoKey, `processing failure preserves the logo at ${route}`);
      assert.equal(failSharpToBufferCall, undefined, `processing failure was injected at ${route}`);
      assert.deepEqual(objects.get("previous-avatar.jpg"), existingAvatar);
      assert.deepEqual(objects.get("legacy-logo.png"), existingLogo);
    }

    for (const route of ["/api/user/profile/avatar", "/api/settings/logo"]) {
      const oldAvatarKey: string | null = avatarKey;
      const oldLogoKey: string | null = settings.companyLogoKey;
      const deleteCount = deletes.length;
      failNextStorageWrite = true;
      failLocalWrite = true;
      const response = await postImage(route, validImage.bytes, validImage.contentType, "storage-failure.png");
      failLocalWrite = false;
      assert.equal(response.status, 500, `storage failure at ${route}`);
      assert.equal(avatarKey, oldAvatarKey, `storage failure preserves the avatar at ${route}`);
      assert.equal(settings.companyLogoKey, oldLogoKey, `storage failure preserves the logo at ${route}`);
      assert.deepEqual(objects.get("previous-avatar.jpg"), existingAvatar);
      assert.deepEqual(objects.get("legacy-logo.png"), existingLogo);
      assert.ok(deletes.length > deleteCount, `failed replacement storage is cleaned up at ${route}`);
      assert.ok(
        !deletes.slice(deleteCount).some(key => key.endsWith(oldAvatarKey!.split("/").at(-1)!))
        && !deletes.slice(deleteCount).some(key => key.endsWith(oldLogoKey!.split("/").at(-1)!)),
        `existing profile images are not deleted after storage failure at ${route}`,
      );
    }

    for (const route of ["/api/user/profile/avatar", "/api/settings/logo"]) {
      const oldAvatarKey: string | null = avatarKey;
      const oldLogoKey: string | null = settings.companyLogoKey;
      const deleteCount = deletes.length;
      if (route.includes("avatar")) failAvatarPersistence = true;
      else failLogoPersistence = true;
      const response = await postImage(route, validImage.bytes, validImage.contentType, "persistence-failure.png");
      assert.equal(response.status, 500, `persistence failure at ${route}`);
      assert.equal(avatarKey, oldAvatarKey, `persistence failure preserves the avatar at ${route}`);
      assert.equal(settings.companyLogoKey, oldLogoKey, `persistence failure preserves the logo at ${route}`);
      assert.deepEqual(objects.get("previous-avatar.jpg"), existingAvatar);
      assert.deepEqual(objects.get("legacy-logo.png"), existingLogo);
      assert.ok(deletes.length > deleteCount, `unreferenced replacement is cleaned up at ${route}`);
      assert.ok(
        !deletes.slice(deleteCount).some(key => key.endsWith(oldAvatarKey!.split("/").at(-1)!))
        && !deletes.slice(deleteCount).some(key => key.endsWith(oldLogoKey!.split("/").at(-1)!)),
        `existing profile images are not deleted after persistence failure at ${route}`,
      );
    }

    const oldAvatarKey = avatarKey;
    const oldLogoKey = settings.companyLogoKey;
    stallLocalWrite = true;
    failNextStorageWrite = true;
    const stalledAvatar = await postImage(
      "/api/user/profile/avatar",
      validImage.bytes,
      validImage.contentType,
      "stalled-storage.png",
    );
    stallLocalWrite = false;
    assert.equal(stalledAvatar.status, 500, "a storage write that exceeds its deadline ends with a safe failure");
    assert.equal(avatarKey, oldAvatarKey, "a timed-out replacement does not change the existing avatar reference");
    assert.equal(settings.companyLogoKey, oldLogoKey, "a timed-out avatar does not change the existing logo reference");
    assert.deepEqual(objects.get("previous-avatar.jpg"), existingAvatar);
    assert.deepEqual(objects.get("legacy-logo.png"), existingLogo);
    const recoveredAvatar = await postImage(
      "/api/user/profile/avatar",
      validImage.bytes,
      validImage.contentType,
      "after-storage-stall.png",
    );
    assert.equal(recoveredAvatar.status, 200, "a later profile upload succeeds without a server restart");
    assert.notEqual(avatarKey, oldAvatarKey, "the avatar reference changes only after replacement storage succeeds");

    const sharedAvatarKey = "/uploads/shared-avatar.jpg";
    const sharedLogoKey = "/uploads/shared-logo.png";
    avatarKey = sharedAvatarKey;
    settings = { companyLogoKey: sharedLogoKey };
    retainedKeys.add(sharedAvatarKey);
    retainedKeys.add(sharedLogoKey);
    const sharedAvatar = Buffer.from("shared avatar");
    const sharedLogo = Buffer.from("shared logo");
    objects.set("shared-avatar.jpg", sharedAvatar);
    objects.set("shared-logo.png", sharedLogo);
    const sharedDeleteCount = deletes.length;
    const avatarReplacement = await postImage("/api/user/profile/avatar", validImage.bytes, validImage.contentType, "shared-avatar-replacement.png");
    assert.equal(avatarReplacement.status, 200);
    const logoReplacement = await postImage("/api/settings/logo", validImage.bytes, validImage.contentType, "shared-logo-replacement.png");
    assert.equal(logoReplacement.status, 200);
    assert.ok(!deletes.slice(sharedDeleteCount).some(key => key.endsWith("shared-avatar.jpg")), "shared avatar objects are retained");
    assert.ok(!deletes.slice(sharedDeleteCount).some(key => key.endsWith("shared-logo.png")), "shared logo objects are retained");
    assert.deepEqual(objects.get("shared-avatar.jpg"), sharedAvatar);
    assert.deepEqual(objects.get("shared-logo.png"), sharedLogo);
    assert.ok(!deletes.slice(sharedDeleteCount).some(key => key.endsWith(avatarKey!.split("/").at(-1)!)), "replacement avatar remains referenced");
    assert.ok(!deletes.slice(sharedDeleteCount).some(key => key.endsWith(settings.companyLogoKey!.split("/").at(-1)!)), "replacement logo remains referenced");
  } finally {
    globalThis.fetch = originals.fetch;
    (fsPromises as any).writeFile = originals.writeFile;
    sharpPrototype.toBuffer = originalSharpToBuffer;
    mutableStorage.reservePhotoUploadIntent = originals.reservePhotoUploadIntent;
    mutableStorage.beginProfileImageReplacement = originals.beginProfileImageReplacement;
    mutableStorage.completeProfileImageReplacement = originals.completeProfileImageReplacement;
    mutableStorage.enqueueProfileImageCleanup = originals.enqueueProfileImageCleanup;
    mutableStorage.getDueProfileImageCleanupJobs = originals.getDueProfileImageCleanupJobs;
    mutableStorage.recordProfileImageCleanupFailure = originals.recordProfileImageCleanupFailure;
    mutableStorage.deleteProfileImageCleanupJob = originals.deleteProfileImageCleanupJob;
    mutableStorage.deleteProfileImageCleanupJobForKey = originals.deleteProfileImageCleanupJobForKey;
    mutableStorage.getUserSettings = originals.getUserSettings;
    mutableStorage.upsertUserSettings = originals.upsertUserSettings;
    mutableStorage.isStorageKeyReferenced = originals.isStorageKeyReferenced;
    mutableAuthStorage.getUser = originals.getUser;
    mutableAuthStorage.updateUserAvatar = originals.updateUserAvatar;
    mutableObjectStorage.bucket = originals.bucket;
    await context.cleanup();
  }
});

test("direct photo uploads enforce a per-account rate limit while PDF export keeps its per-IP limit", { timeout: 90_000 }, async () => {
  const context = await buildProductionPatchRouteContext();
  const mutableStorage = storage as any;
  const originalReservePhotoUploadIntent = mutableStorage.reservePhotoUploadIntent;
  const originalFetch = globalThis.fetch;
  const intents: string[] = [];
  let storageWrites = 0;
  try {
    mutableStorage.reservePhotoUploadIntent = async (key: string) => { intents.push(key); };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "http://127.0.0.1:1106/object-storage/signed-object-url") {
        return new Response(JSON.stringify({ signed_url: "https://upload-rate-fixture.invalid/object" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url === "https://upload-rate-fixture.invalid/object" && init?.method === "PUT") {
        storageWrites++;
        return new Response(null, { status: 200 });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    const jpeg = await sharp({ create: { width: 8, height: 6, channels: 3, background: "#336699" } }).jpeg().toBuffer();
    const uploadCount = 35;
    const statuses: number[] = [];
    for (let i = 0; i < uploadCount; i++) {
      const response = await originalFetch(`${context.baseUrl}/api/uploads/direct`, {
        method: "POST",
        headers: { "Content-Type": "multipart/form-data; boundary=upload-route-fixture" },
        body: uploadMultipart(jpeg, "image/jpeg", `rate-${i}.jpg`),
      });
      statuses.push(response.status);
      await response.arrayBuffer();
    }
    assert.deepEqual(statuses, [...Array(30).fill(200), ...Array(5).fill(429)]);
    assert.equal(intents.length, 30, "rate-limited requests never reserve storage");
    assert.equal(storageWrites, 30, "rate-limited requests never write object storage");

    const pdfStatuses: number[] = [];
    for (let i = 0; i < 31; i++) {
      const response = await originalFetch(`${context.baseUrl}/api/sessions/${(await storage.getPhoto(context.photoId))!.sessionId}/export/pdf/start`, {
        method: "POST",
      });
      pdfStatuses.push(response.status);
      await response.arrayBuffer();
      if (response.status === 429) break;
    }
    assert.equal(pdfStatuses.at(-1), 429, `PDF export is still rate limited: ${pdfStatuses.join(",")}`);
    assert.ok(pdfStatuses.filter(status => status === 200).length <= 30, "PDF export allows at most 30 requests per window");
  } finally {
    globalThis.fetch = originalFetch;
    mutableStorage.reservePhotoUploadIntent = originalReservePhotoUploadIntent;
    await context.cleanup();
  }
});

test("direct photo upload quota rejection happens before any object-storage request", { timeout: 30_000 }, async () => {
  const context = await buildProductionPatchRouteContext();
  const mutableStorage = storage as any;
  const originalReservePhotoUploadIntent = mutableStorage.reservePhotoUploadIntent;
  const originalFetch = globalThis.fetch;
  const storageRequests: string[] = [];
  try {
    mutableStorage.reservePhotoUploadIntent = async () => {
      throw new PhotoStorageQuotaExceededError();
    };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      storageRequests.push(`${String(input)} ${init?.method ?? "GET"}`);
      return originalFetch(input, init);
    }) as typeof fetch;
    const image = await sharp({ create: { width: 8, height: 6, channels: 3, background: "#336699" } })
      .jpeg().toBuffer();
    const response = await originalFetch(`${context.baseUrl}/api/uploads/direct`, {
      method: "POST",
      headers: { "Content-Type": "multipart/form-data; boundary=upload-route-fixture" },
      body: uploadMultipart(image, "image/jpeg", "over-quota.jpg"),
    });
    assert.equal(response.status, 413);
    assert.match((await response.json() as { error: string }).error, /10 GiB/);
    assert.deepEqual(storageRequests, [], "quota denial precedes signed URL lookup and object writes");
  } finally {
    globalThis.fetch = originalFetch;
    mutableStorage.reservePhotoUploadIntent = originalReservePhotoUploadIntent;
    await context.cleanup();
  }
});

test("photo upload rate limits are independent for separate accounts", { timeout: 15_000 }, async () => {
  const app = express();
  app.use((req: any, _res, next) => {
    req.user = { claims: { sub: req.header("x-test-account") } };
    next();
  });
  app.post("/", photoUploadRateLimiter, (_req, res) => res.sendStatus(204));
  const server = http.createServer(app);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  const firstAccount = `upload-limit-${randomUUID()}`;
  const secondAccount = `upload-limit-${randomUUID()}`;
  const post = async (account: string) => fetch(url, {
    method: "POST",
    headers: { "x-test-account": account },
  });
  try {
    for (let index = 0; index < 30; index++) {
      const response = await post(firstAccount);
      assert.equal(response.status, 204);
      await response.arrayBuffer();
    }
    const limited = await post(firstAccount);
    assert.equal(limited.status, 429);
    await limited.arrayBuffer();
    const independent = await post(secondAccount);
    assert.equal(independent.status, 204, "another account retains its own upload allowance");
    await independent.arrayBuffer();
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test("cross-account folder mutations — production HTTP and PostgreSQL", { timeout: 30000 }, async (t) => {
  const context = await buildProductionPatchRouteContext();
  t.after(async () => {
    t.mock.restoreAll();
    await context.cleanup();
  });
  const foreignUserId = `folder-victim-${randomUUID()}`;
  const [ownedParent, ownedFolder, foreignActive, foreignTrashed] = await db
    .insert(databaseSchema.folders)
    .values([
      { userId: context.userId, name: "Owned parent" },
      { userId: context.userId, name: "Owned folder" },
      { userId: foreignUserId, name: "Foreign active", sortOrder: 7 },
      { userId: foreignUserId, name: "Foreign trash", deletedAt: new Date("2026-01-01") },
    ])
    .returning();
  await db.update(databaseSchema.folders)
    .set({ parentFolderId: ownedParent.id })
    .where(eq(databaseSchema.folders.id, ownedFolder.id));
  await db.insert(databaseSchema.folders).values([
    { userId: foreignUserId, name: "Foreign nested child", parentFolderId: foreignActive.id },
    { userId: foreignUserId, name: "Foreign promoted child", trashedFromParentFolderId: foreignTrashed.id },
  ]);
  await db.insert(databaseSchema.countingSessions).values([
    { userId: context.userId, name: "Owned folder session", folderId: ownedFolder.id },
    { userId: foreignUserId, name: "Foreign folder session", folderId: foreignActive.id },
    { userId: foreignUserId, name: "Foreign relink session", trashedFromFolderId: foreignTrashed.id },
  ]);

  // Call through to real storage: a missing route guard would both increment
  // these spies and change the isolated database controls.
  const update = t.mock.method(storage, "updateFolder");
  const trash = t.mock.method(storage, "softDeleteFolder");
  const restore = t.mock.method(storage, "restoreFolder");
  const permanentDelete = t.mock.method(storage, "permanentDeleteFolder");
  const mutationCounts = () => [
    update.mock.callCount(), trash.mock.callCount(),
    restore.mock.callCount(), permanentDelete.mock.callCount(),
  ];
  const readControls = async () => ({
    folders: await db.select().from(databaseSchema.folders).orderBy(databaseSchema.folders.id),
    sessions: await db.select().from(databaseSchema.countingSessions).orderBy(databaseSchema.countingSessions.id),
  });
  const unchanged = await readControls();

  for (const folder of [foreignActive, foreignTrashed]) {
    for (const scenario of [
      { label: "PATCH", method: "PATCH", suffix: "", body: { name: "Intrusion", sortOrder: 99, parentFolderId: ownedParent.id } },
      { label: "trash", method: "DELETE", suffix: "" },
      { label: "restore", method: "POST", suffix: "/restore" },
      { label: "permanent-delete", method: "DELETE", suffix: "/permanent" },
    ]) {
      await t.test(`R1 ${scenario.label} denies foreign ${folder.deletedAt ? "trashed" : "active"} folder without writes`, async () => {
        const response = await httpReq(context.baseUrl, scenario.method, `/api/folders/${folder.id}${scenario.suffix}`, {
          body: scenario.body,
        });
        assert.equal(response.status, 404);
        assert.deepEqual(response.body, { message: "Folder not found" });
        assert.deepEqual(mutationCounts(), [0, 0, 0, 0], "denied requests must never reach a storage mutation");
        assert.deepEqual(await readControls(), unchanged, "both accounts' folder and session controls must remain unchanged");
      });
    }
  }

  await t.test("R2 owned folder cannot move beneath a foreign parent", async () => {
    const response = await httpReq(context.baseUrl, "PATCH", `/api/folders/${ownedFolder.id}`, {
      body: { name: "Must not rename either", sortOrder: 99, parentFolderId: foreignActive.id },
    });
    assert.equal(response.status, 403);
    assert.deepEqual(response.body, { message: "Parent folder not found or access denied" });
    assert.deepEqual(mutationCounts(), [0, 0, 0, 0]);
    assert.deepEqual(await readControls(), unchanged);
  });

  await t.test("R3 authorized owned-folder update reaches storage and persists without changing foreign inventory", async () => {
    const patch = { name: "Authorized rename", sortOrder: 12, parentFolderId: null };
    const response = await httpReq(context.baseUrl, "PATCH", `/api/folders/${ownedFolder.id}`, { body: patch });
    assert.equal(response.status, 200);
    assert.equal(response.body.id, ownedFolder.id);
    assert.equal(response.body.userId, context.userId);
    assert.deepEqual(mutationCounts(), [1, 0, 0, 0], "positive control must reach the real update");
    assert.equal(update.mock.calls[0].arguments[0], ownedFolder.id);
    assert.deepEqual(update.mock.calls[0].arguments[1], patch);
    const expected = structuredClone(unchanged);
    Object.assign(expected.folders.find(folder => folder.id === ownedFolder.id)!, patch);
    assert.deepEqual(await readControls(), expected, "only the authorized folder may change");
  });
});

test("profile image revisions keep the newest replacement and retry only superseded files", { timeout: 30_000 }, async (t) => {
  const disposeSchema = await createIsolatedPatchTestSchema();
  t.after(disposeSchema);
  const userId = `profile-image-lifecycle-${randomUUID()}`;
  const oldAvatar = `/uploads/${userId}-old-avatar.jpg`;
  const activeAvatar = `/uploads/${userId}-active-avatar.jpg`;
  const lateAvatar = `/uploads/${userId}-late-avatar.jpg`;
  const oldLogo = `/uploads/${userId}-old-logo.png`;
  const activeLogo = `/uploads/${userId}-active-logo.png`;
  const lateLogo = `/uploads/${userId}-late-logo.png`;

  await db.insert(databaseSchema.users).values({ id: userId, customAvatarKey: oldAvatar });
  await storage.upsertUserSettings(userId, { companyLogoKey: oldLogo });

  const avatarEarlier = await storage.beginProfileImageReplacement(userId, "avatar");
  const avatarLatest = await storage.beginProfileImageReplacement(userId, "avatar");
  const avatarWinner = await storage.completeProfileImageReplacement(userId, "avatar", avatarLatest, activeAvatar);
  assert.equal(avatarWinner.kind, "applied");
  assert.equal(avatarWinner.previousKey, oldAvatar);
  const avatarLoser = await storage.completeProfileImageReplacement(userId, "avatar", avatarEarlier, lateAvatar);
  assert.equal(avatarLoser.kind, "stale");
  assert.equal(avatarLoser.currentKey, activeAvatar);

  const logoEarlier = await storage.beginProfileImageReplacement(userId, "logo");
  const logoLatest = await storage.beginProfileImageReplacement(userId, "logo");
  const logoWinner = await storage.completeProfileImageReplacement(userId, "logo", logoLatest, activeLogo);
  assert.equal(logoWinner.kind, "applied");
  assert.equal(logoWinner.previousKey, oldLogo);
  const logoLoser = await storage.completeProfileImageReplacement(userId, "logo", logoEarlier, lateLogo);
  assert.equal(logoLoser.kind, "stale");
  assert.equal(logoLoser.currentKey, activeLogo);

  const [savedUser] = await db.select().from(databaseSchema.users).where(eq(databaseSchema.users.id, userId));
  const [savedSettings] = await db.select().from(databaseSchema.userSettings).where(eq(databaseSchema.userSettings.userId, userId));
  assert.equal(savedUser.customAvatarKey, activeAvatar, "late completion cannot replace the newest avatar");
  assert.equal(savedSettings.companyLogoKey, activeLogo, "late completion cannot replace the newest logo");

  const objects = new Set([oldAvatar, oldLogo, activeAvatar, activeLogo, lateAvatar, lateLogo]);
  const deleteIntermediate = async (key: string) => { objects.delete(key); };
  await cleanupSupersededProfileImage(lateAvatar, { store: storage, deleteObject: deleteIntermediate });
  await cleanupSupersededProfileImage(lateLogo, { store: storage, deleteObject: deleteIntermediate });
  assert.ok(!objects.has(lateAvatar), "a stale intermediate avatar upload is removed");
  assert.ok(!objects.has(lateLogo), "a stale intermediate logo upload is removed");
  const deleteAttempts: string[] = [];
  let failAvatarCleanup = true;
  const now = new Date(Date.now() + 10_000);
  const deleteObject = async (key: string) => {
    deleteAttempts.push(key);
    if (key === oldAvatar && failAvatarCleanup) {
      failAvatarCleanup = false;
      throw new Error("injected object-storage outage");
    }
    objects.delete(key);
  };

  const firstPass = await retryProfileImageCleanup({ store: storage, deleteObject, now });
  assert.equal(firstPass.failed, 1, "the first attempt records the unavailable object for retry");
  assert.equal(firstPass.deleted, 1, "the other superseded object is cleaned");
  const [pendingAvatar] = await db.select()
    .from(databaseSchema.profileImageCleanupJobs)
    .where(eq(databaseSchema.profileImageCleanupJobs.objectPath, oldAvatar));
  assert.equal(pendingAvatar.retryCount, 1);
  assert.ok(pendingAvatar.nextAttemptAt, "failed cleanup remains scheduled");
  assert.equal(await storage.isStorageKeyReferenced(activeAvatar), true);
  assert.equal(await storage.isStorageKeyReferenced(activeLogo), true);
  assert.ok(objects.has(activeAvatar));
  assert.ok(objects.has(activeLogo));

  const recovered = await retryProfileImageCleanup({
    store: storage,
    deleteObject,
    now: new Date(now.getTime() + 60_001),
  });
  assert.equal(recovered.deleted, 1, "the due retry deletes the formerly unavailable superseded object");
  assert.equal(recovered.failed, 0);
  assert.ok(!objects.has(oldAvatar));
  assert.ok(objects.has(activeAvatar), "retry never deletes the active avatar");
  assert.ok(objects.has(activeLogo), "retry never deletes the active logo");
  assert.deepEqual(deleteAttempts.filter(key => key === oldAvatar), [oldAvatar, oldAvatar]);
  assert.equal(await storage.isStorageKeyReferenced(activeAvatar), true);
  assert.equal(await storage.isStorageKeyReferenced(activeLogo), true);

  const exhaustedKey = `/uploads/${userId}-persistent-storage-outage.png`;
  await storage.enqueueProfileImageCleanup(exhaustedKey);
  const exhaustedAttempts: string[] = [];
  let retryAt = new Date(Date.now() + 1_000);
  for (let attempt = 0; attempt < 6; attempt++) {
    await retryProfileImageCleanup({
      store: storage,
      deleteObject: async (key) => {
        exhaustedAttempts.push(key);
        throw new Error("injected persistent storage outage");
      },
      now: retryAt,
    });
    retryAt = new Date(retryAt.getTime() + 60 * 60 * 1000 + 1);
  }
  const [exhaustedJob] = await db.select()
    .from(databaseSchema.profileImageCleanupJobs)
    .where(eq(databaseSchema.profileImageCleanupJobs.objectPath, exhaustedKey));
  assert.equal(exhaustedAttempts.length, 6, "each cleanup has a fixed retry limit");
  assert.equal(exhaustedJob.retryCount, 6);
  assert.equal(exhaustedJob.nextAttemptAt, null, "exhausted work remains recorded but is no longer retried automatically");
  const afterLimit = await retryProfileImageCleanup({
    store: storage,
    deleteObject: async () => { throw new Error("exhausted cleanup must not run again"); },
    now: new Date(retryAt.getTime() + 24 * 60 * 60 * 1000),
  });
  assert.equal(afterLimit.processed, 0);
});

describe("restore and invite authorization — production HTTP and PostgreSQL", () => {
  let context: PatchRouteTestContext;
  let localPhoto: databaseSchema.Photo;
  let callerId: string;
  before(async () => {
    context = await buildProductionPatchRouteContext(false, true);
    localPhoto = (await storage.getPhoto(context.photoId))!;
    callerId = localPhoto.userId;
  });
  after(async () => { await context?.cleanup(); });

  const post = (endpoint: string, body = {}) => fetch(`${context.baseUrl}${endpoint}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const restore = (body: object) => post(`/api/sessions/${localPhoto.sessionId}/photos/restore`, body);

  test("foreign, unclaimed, and registered keys cannot be restored even by an editor", async () => {
    const victimId = `victim-${randomUUID()}`;
    const victim = await storage.createSession({ userId: victimId, name: "Private victim session" });
    const key = `/uploads/${randomUUID()}.jpg`;
    const original = await storage.createPhoto({ sessionId: victim.id, userId: victimId, objectStorageKey: key });
    const beforePhotos = await storage.getSessionPhotos(localPhoto.sessionId);
    const beforeEntries = await storage.getSessionEntries(localPhoto.sessionId);
    // Both a consumed registration and a still-pending foreign upload must fail.
    for (const pending of [false, true]) {
      if (pending) await storage.createUploadIntent(key, victimId);
      for (const alias of [key, `/objects${key}`]) {
        const response = await restore({
          objectStorageKey: alias, userId: victimId, sessionId: victim.id, oldPhotoId: original.id,
          entries: [{ id: 42, aisle: "A", section: "1", photoId: original.id }],
          pins: [{ xPercent: 1, yPercent: 2, entryId: 42 }],
        });
        assert.equal(response.status, 400);
      }
    }
    assert.equal((await restore({ objectStorageKey: `/uploads/${randomUUID()}.jpg` })).status, 400);
    assert.equal((await restore({ objectStorageKey: localPhoto.objectStorageKey })).status, 400);
    assert.deepEqual(await storage.getSessionPhotos(localPhoto.sessionId), beforePhotos);
    assert.deepEqual(await storage.getSessionEntries(localPhoto.sessionId), beforeEntries);
    assert.deepEqual(await storage.getPhoto(original.id), original);
    assert.equal((await db.select().from(databaseSchema.uploadIntents)
      .where(eq(databaseSchema.uploadIntents.objectPath, key)))[0].userId, victimId);
  });

  test("authorized keep-file deletion and Undo preserve entries and pins and consume ownership proof", async () => {
    const key = `/uploads/${randomUUID()}.jpg`;
    await storage.createUploadIntent(key, callerId);
    const createdResponse = await restore({ objectStorageKey: `/objects${key}`, aisle: "A", section: "1" });
    assert.equal(createdResponse.status, 200);
    const created = await createdResponse.json();
    assert.equal(created.objectStorageKey, key);
    const [entry] = await db.insert(databaseSchema.entries).values({
      sessionId: localPhoto.sessionId, userId: callerId, photoId: created.id, aisle: "A", section: "1",
    }).returning();
    const [pin] = await db.insert(databaseSchema.pins).values({
      photoId: created.id, entryId: entry.id, xPercent: 3, yPercent: 4, label: "undo-proof",
    }).returning();
    const deleted = await fetch(`${context.baseUrl}/api/photos/${created.id}?keepFile=1`, { method: "DELETE" });
    assert.equal(deleted.status, 200);
    assert.equal(await storage.getPhoto(created.id), undefined);
    const [intent] = await db.select().from(databaseSchema.uploadIntents)
      .where(eq(databaseSchema.uploadIntents.objectPath, key));
    assert.equal(intent.userId, callerId);

    // A different account cannot consume the deleter's proof.
    await db.insert(databaseSchema.sessionCollaborators).values({
      sessionId: localPhoto.sessionId, userId: "other-account", role: "editor",
    });
    await assert.rejects(storage.atomicCreatePhoto({
      sessionId: localPhoto.sessionId, userId: "other-account", objectStorageKey: key,
    }, ".jpg"), /upload intent is invalid/i);
    const response = await restore({
      ...created, objectStorageKey: `/objects${key}`, oldPhotoId: created.id, entries: [entry], pins: [pin],
    });
    assert.equal(response.status, 200);
    const restored = await response.json();
    const restoredPins = await storage.getPhotoPins(restored.id);
    assert.equal(restoredPins.length, 1);
    assert.equal(restoredPins[0].label, pin.label);
    const restoredEntry = await storage.getEntry(restoredPins[0].entryId!);
    assert.equal(restoredEntry?.photoId, restored.id);
    assert.equal(restoredEntry?.sessionId, localPhoto.sessionId);
    assert.deepEqual(await db.select().from(databaseSchema.uploadIntents)
      .where(eq(databaseSchema.uploadIntents.objectPath, key)), []);
    assert.equal((await restore({ objectStorageKey: key })).status, 400, "proof is single use");
  });

  test("failed restore rolls back proof consumption and concurrent restores cannot reuse it", async () => {
    const key = `/uploads/${randomUUID()}.jpg`;
    await storage.createUploadIntent(key, callerId);
    assert.equal((await restore({ objectStorageKey: key, entries: [{ aisle: 123 }] })).status, 500);
    const responses = await Promise.all([restore({ objectStorageKey: key }), restore({ objectStorageKey: `/objects${key}` })]);
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 400]);
    assert.equal((await storage.getSessionPhotos(localPhoto.sessionId)).filter(p => p.objectStorageKey === key).length, 1);
  });

  async function inviteFixture() {
    const session = await storage.createSession({ userId: `owner-${randomUUID()}`, name: "Private invite target" });
    const link = await storage.createInviteLink({
      sessionId: session.id, createdBy: session.userId, token: randomUUID(),
      isActive: true, expiresAt: new Date(Date.now() + 60_000),
    });
    return { session, link };
  }

  test("trashed invites disclose no session and enroll nobody, including owner and existing-member paths", async () => {
    for (const role of ["new", "owner", "member"]) {
      const { session, link } = await inviteFixture();
      if (role === "owner") await storage.updateSession(session.id, { userId: callerId });
      if (role === "member") await storage.addCollaborator({ sessionId: session.id, userId: callerId, role: "viewer" });
      const before = await storage.getSessionCollaborators(session.id);
      await storage.softDeleteSession(session.id);
      const response = await post(`/api/join/${link.token}`);
      assert.equal(response.status, 404);
      assert.deepEqual(await response.json(), { message: "Session no longer exists" });
      assert.deepEqual(await storage.getSessionCollaborators(session.id), before);
      assert.equal((await storage.getInviteLinkById(link.id))?.usedCount, 0);
      await storage.restoreSession(session.id);
      assert.deepEqual(await storage.getSessionCollaborators(session.id), before, "restore must not reveal a new collaborator");
      if (role === "new") {
        assert.equal((await fetch(`${context.baseUrl}/api/sessions/${session.id}`)).status, 404);
      }
    }
  });

  test("active invites retain owner/member handling and only count new enrollment once", async () => {
    const { session, link } = await inviteFixture();
    const responses = await Promise.all([post(`/api/join/${link.token}`), post(`/api/join/${link.token}`)]);
    assert.deepEqual(responses.map(r => r.status), [200, 200]);
    const bodies = await Promise.all(responses.map(r => r.json()));
    assert.deepEqual(bodies.map(b => b.alreadyMember).sort(), [false, true]);
    assert.equal((await storage.getSessionCollaborators(session.id)).length, 1);
    assert.equal((await storage.getCollaborator(session.id, callerId))?.role, "editor");
    assert.equal((await storage.getInviteLinkById(link.id))?.usedCount, 1);
    await storage.updateSession(session.id, { userId: callerId });
    const ownerResponse = await post(`/api/join/${link.token}`);
    assert.equal(ownerResponse.status, 200);
    assert.equal((await ownerResponse.json()).message, "You own this session");
    await storage.revokeInviteLink(link.id);
    assert.equal((await post(`/api/join/${link.token}`)).status, 404);
    const expired = await storage.createInviteLink({
      sessionId: session.id, createdBy: callerId, token: randomUUID(), isActive: true, expiresAt: new Date(0),
    });
    assert.equal((await post(`/api/join/${expired.token}`)).status, 410);
    assert.equal((await post(`/api/join/${randomUUID()}`)).status, 404);
  });

  test("invite enrollment waits for an in-flight soft deletion and rejects the committed trash state", { timeout: 15_000 }, async () => {
    const { session, link } = await inviteFixture();
    let release!: () => void;
    let locked!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const ready = new Promise<void>(resolve => { locked = resolve; });
    const deletion = db.transaction(async tx => {
      await tx.update(databaseSchema.countingSessions).set({ deletedAt: new Date() })
        .where(eq(databaseSchema.countingSessions.id, session.id));
      locked();
      await hold;
    });
    await ready;
    const joining = post(`/api/join/${link.token}`);
    try {
      let blocked = false;
      for (let i = 0; i < 100 && !blocked; i++) {
        const rows = await pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE 'select%counting_sessions%for update%'",
        );
        blocked = rows.rowCount! > 0;
        if (!blocked) await new Promise(resolve => setTimeout(resolve, 25));
      }
      assert.equal(blocked, true, "join must lock and reread the session before enrollment");
    } finally {
      release();
      await deletion;
    }
    const response = await joining;
    assert.equal(response.status, 404);
    assert.equal((await response.json()).session, undefined);
    assert.deepEqual(await storage.getSessionCollaborators(session.id), []);
    assert.equal((await storage.getInviteLinkById(link.id))?.usedCount, 0);
  });
});

describe("label scan object authorization — production HTTP and PostgreSQL", () => {
  let context: PatchRouteTestContext;
  let localPhoto: databaseSchema.Photo;
  let otherPhoto: databaseSchema.Photo;
  let victimPhoto: databaseSchema.Photo;
  let victimPin: databaseSchema.Pin;
  let otherPin: databaseSchema.Pin;
  let victimResult: databaseSchema.ScanResult;

  beforeEach(async () => {
    // Exercise the real approved User/editor path, not an admin bypass.
    context = await buildProductionPatchRouteContext(false, true);
    localPhoto = (await storage.getPhoto(context.photoId))!;
    [otherPhoto] = await db.insert(databaseSchema.photos).values({
      sessionId: localPhoto.sessionId, userId: localPhoto.userId,
      objectStorageKey: "/uploads/scan-other.jpg",
    }).returning();
    [otherPin] = await db.insert(databaseSchema.pins).values({
      photoId: otherPhoto.id, xPercent: 50, yPercent: 50,
    }).returning();
    const [victimSession] = await db.insert(databaseSchema.countingSessions).values({
      userId: `victim-${randomUUID()}`, name: "__scan-victim__",
    }).returning();
    [victimPhoto] = await db.insert(databaseSchema.photos).values({
      sessionId: victimSession.id, userId: victimSession.userId,
      objectStorageKey: "/uploads/scan-victim.jpg",
    }).returning();
    [victimPin] = await db.insert(databaseSchema.pins).values({
      photoId: victimPhoto.id, xPercent: 50, yPercent: 50,
    }).returning();
    [victimResult] = await storage.upsertScanResults([{
      sessionId: victimPhoto.sessionId, photoId: victimPhoto.id, pinId: victimPin.id,
      pinLabel: "victim-label", rawText: "victim OCR", readable: true, scannedBy: "victim",
    }]);
  });
  afterEach(async () => { await context?.cleanup(); });

  const request = (endpoint: string, pins: unknown[]) => fetch(`${context.baseUrl}${endpoint}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pins }),
  });
  const ownRow = () => ({
    sessionId: localPhoto.sessionId, photoId: localPhoto.id, pinId: context.pinId,
    pinLabel: "own-label", rawText: "own OCR", readable: true, scannedBy: "editor",
  });
  const assertVictimUnchanged = async () => {
    assert.deepEqual(await storage.getSessionScanResults(victimPhoto.sessionId), [victimResult]);
  };

  test("both routes reject forged and malformed IDs before image/provider work", async (t) => {
    const imageReads = t.mock.method(objectStorageClient, "bucket", () => {
      throw new Error("Unauthorized scan must not read images");
    });
    const provider = t.mock.method(getPoeProvider(), "completeVision", async () => {
      throw new Error("Unauthorized scan must not call AI");
    });
    const valid = { photoId: localPhoto.id, pinId: context.pinId, x: 50, y: 50 };
    for (const endpoint of [
      `/api/photos/${localPhoto.id}/analyze-labels`,
      `/api/sessions/${localPhoto.sessionId}/analyze-labels`,
    ]) {
      for (const invalid of [
        { ...valid, pinId: victimPin.id },
        { ...valid, pinId: otherPin.id },
        { ...valid, pinId: 2147483647 },
        { ...valid, pinId: "1" },
      ]) {
        // A valid first item must not be processed before the invalid item.
        const response = await request(endpoint, [valid, invalid]);
        assert.equal(response.status, 400, JSON.stringify(invalid));
        await assertVictimUnchanged();
      }
    }
    // Even a pin that genuinely belongs to the supplied photo is foreign
    // when that photo belongs to another session.
    const foreign = await request(`/api/sessions/${localPhoto.sessionId}/analyze-labels`, [{
      photoId: victimPhoto.id, pinId: victimPin.id, x: 50, y: 50,
    }]);
    assert.equal(foreign.status, 400);
    const missingPhoto = await request(`/api/sessions/${localPhoto.sessionId}/analyze-labels`, [{
      pinId: context.pinId, x: 50, y: 50,
    }]);
    assert.equal(missingPhoto.status, 400);
    assert.equal(imageReads.mock.callCount(), 0);
    assert.equal(provider.mock.callCount(), 0);
    assert.deepEqual(await storage.getSessionScanResults(localPhoto.sessionId), []);
    await assertVictimUnchanged();
  });

  test("storage rejects mismatched ownership and rolls back a mixed batch", async () => {
    for (const invalid of [
      { ...ownRow(), pinId: victimPin.id },
      { ...ownRow(), photoId: victimPhoto.id, pinId: victimPin.id },
      { ...ownRow(), sessionId: victimPhoto.sessionId },
      { ...ownRow(), pinId: otherPin.id },
      { ...ownRow(), pinId: 2147483647 },
    ]) {
      await assert.rejects(storage.upsertScanResults([ownRow(), invalid]), /ownership mismatch/);
      assert.deepEqual(await storage.getSessionScanResults(localPhoto.sessionId), []);
      await assertVictimUnchanged();
    }
  });

  test("storage cannot overwrite a conflicting result stored under another scope", async () => {
    // Model an inconsistent legacy row. Valid current pin ownership must not
    // grant permission to update an existing foreign-scoped scan result.
    const [legacy] = await db.insert(databaseSchema.scanResults).values({
      ...ownRow(), pinId: otherPin.id,
      sessionId: victimPhoto.sessionId, photoId: victimPhoto.id,
    }).returning();
    try {
      await assert.rejects(storage.upsertScanResults([
        ownRow(), { ...ownRow(), pinId: otherPin.id, photoId: otherPhoto.id },
      ]), /ownership mismatch/);
      assert.deepEqual(await storage.getSessionScanResults(localPhoto.sessionId), []);
      const [unchanged] = await db.select().from(databaseSchema.scanResults)
        .where(eq(databaseSchema.scanResults.id, legacy.id));
      assert.deepEqual(unchanged, legacy);
    } finally {
      await db.delete(databaseSchema.scanResults).where(eq(databaseSchema.scanResults.id, legacy.id));
    }
    await assertVictimUnchanged();
  });

  test("storage rechecks pin ownership after a pin moves during analysis", async () => {
    await db.update(databaseSchema.pins).set({ photoId: otherPhoto.id })
      .where(eq(databaseSchema.pins.id, context.pinId));
    try {
      await assert.rejects(storage.upsertScanResults([ownRow()]), /ownership mismatch/);
      assert.deepEqual(await storage.getSessionScanResults(localPhoto.sessionId), []);
    } finally {
      await db.update(databaseSchema.pins).set({ photoId: localPhoto.id })
        .where(eq(databaseSchema.pins.id, context.pinId));
    }
  });

  test("an approved editor can scan and update authorized pins through both routes", async (t) => {
    const image = await sharp({ create: {
      width: 100, height: 100, channels: 3, background: "white",
    } }).jpeg().toBuffer();
    const imageReads = t.mock.method(objectStorageClient, "bucket", (() => ({
      file: () => ({
        exists: async () => [true],
        createReadStream: () => Readable.from([image]),
      }),
    })) as any);
    const provider = t.mock.method(getPoeProvider(), "completeVision", (async (args: { expectedLabels: number }) => ({
      labels: Array.from({ length: args.expectedLabels }, () => "authorized OCR"),
    })) as any);
    const valid = { photoId: localPhoto.id, pinId: context.pinId, pinLabel: "own-label", x: 50, y: 50 };
    // The photo route ignores a client-supplied photoId and uses its own ID.
    const photoResponse = await request(`/api/photos/${localPhoto.id}/analyze-labels`,
      [{ ...valid, photoId: victimPhoto.id }]);
    assert.equal(photoResponse.status, 200, await photoResponse.text());
    const initial = await storage.getSessionScanResults(localPhoto.sessionId);
    assert.equal(initial.length, 1);
    assert.equal(initial[0].rawText, "authorized OCR");
    const sessionResponse = await request(`/api/sessions/${localPhoto.sessionId}/analyze-labels`, [
      valid, { ...valid, photoId: otherPhoto.id, pinId: otherPin.id, pinLabel: "other-label" },
    ]);
    assert.equal(sessionResponse.status, 200, await sessionResponse.text());
    const updated = await storage.getSessionScanResults(localPhoto.sessionId);
    assert.equal(updated.length, 2);
    assert.equal(updated.find(row => row.pinId === context.pinId)!.id, initial[0].id);
    assert.ok(updated.every(row => row.rawText === "authorized OCR"));
    assert.equal(provider.mock.callCount(), 2);
    assert.equal(imageReads.mock.callCount(), 3);
    await assertVictimUnchanged();
  });

  test("both scan routes log only the bounded Poe error code on provider failure", async (t) => {
    const image = await sharp({ create: {
      width: 100, height: 100, channels: 3, background: "white",
    } }).jpeg().toBuffer();
    t.mock.method(objectStorageClient, "bucket", (() => ({
      file: () => ({
        exists: async () => [true],
        createReadStream: () => Readable.from([image]),
      }),
    })) as any);
    const provider = t.mock.method(getPoeProvider(), "completeVision", (async () => {
      throw new PoeProviderError("validation", "private model text secret-payload", 502);
    }) as any);
    const loggedCalls: unknown[][] = [];
    t.mock.method(console, "error", (...args: unknown[]) => {
      loggedCalls.push(args);
    });

    const valid = { photoId: localPhoto.id, pinId: context.pinId, pinLabel: "own-label", x: 50, y: 50 };
    const photoResponse = await request(`/api/photos/${localPhoto.id}/analyze-labels`, [valid]);
    assert.equal(photoResponse.status, 502);
    assert.deepEqual(await photoResponse.json(), {
      message: "Label analysis is temporarily unavailable",
      code: "validation",
    });

    const sessionResponse = await request(`/api/sessions/${localPhoto.sessionId}/analyze-labels`, [valid]);
    assert.equal(sessionResponse.status, 502);
    assert.deepEqual(await sessionResponse.json(), {
      message: "Label analysis is temporarily unavailable",
      code: "validation",
    });

    assert.equal(provider.mock.callCount(), 2);
    const serializedLogs = JSON.stringify(loggedCalls);
    assert.ok(
      loggedCalls.some((args) => args[0] === "[analyze-labels] Poe provider error:" && args[1] === "validation"),
      `expected [analyze-labels] error-code log, got: ${serializedLogs}`,
    );
    assert.ok(
      loggedCalls.some((args) => args[0] === "[session-analyze-labels] Poe provider error:" && args[1] === "validation"),
      `expected [session-analyze-labels] error-code log, got: ${serializedLogs}`,
    );
    assert.doesNotMatch(serializedLogs, /secret-payload|data:image|wire reel label/);
  });
});

registerSessionAuthorizationTests(() => buildProductionPatchRouteContext(false, true));


describe("pin entry links — production authorization boundary", () => {
  let context: PatchRouteTestContext;
  let victimEntry: databaseSchema.Entry;
  let localPhoto: databaseSchema.Photo;

  before(async () => {
    context = await buildProductionPatchRouteContext(false, true);
    localPhoto = (await storage.getPhoto(context.photoId))!;
    const [victimSession] = await db.insert(databaseSchema.countingSessions).values({
      userId: `victim-${randomUUID()}`, name: "__pin-link-victim__",
    }).returning();
    victimEntry = await storage.createEntry({
      sessionId: victimSession.id, userId: victimSession.userId, aisle: "V", section: "1",
    });
  });
  after(async () => { await context?.cleanup(); });

  const patch = async (body: unknown) => fetch(`${context.baseUrl}/api/pins/${context.pinId}`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });

  test("foreign and missing entry links reject the whole patch without mutation", async () => {
    const original = await storage.getPin(context.pinId);
    for (const entryId of [victimEntry.id, 2147483647]) {
      const response = await patch({ entryId, label: "must-not-be-saved" });
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { message: "Entry does not belong to this session" });
      assert.deepEqual(await storage.getPin(context.pinId), original);
      assert.deepEqual(await storage.getEntry(victimEntry.id), victimEntry);
    }
  });

  test("same-session linking, omitted links and explicit null detachment remain supported", async () => {
    for (const body of [
      { entryId: context.entryId }, { label: "safe-label" }, { entryId: null },
    ]) {
      const response = await patch(body);
      assert.equal(response.status, 200);
      const pin = await response.json();
      assert.equal(pin.entryId, "entryId" in body ? body.entryId : context.entryId);
    }
    assert.ok(await storage.getEntry(context.entryId), "detaching does not delete the entry");
  });

  const create = async (body: unknown) => fetch(`${context.baseUrl}/api/photos/${context.photoId}/pins`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });

  test("creation and draft promotion reject foreign and missing entry links without mutation", async () => {
    const draft = await storage.atomicCreatePin({
      photoId: context.photoId, xPercent: 10, yPercent: 20, label: "security-draft",
    });
    const originalPins = await storage.getPhotoPins(context.photoId);
    for (const label of [undefined, "security-new-pin", draft.label]) {
      for (const entryId of [victimEntry.id, 2147483647]) {
        const response = await create({ xPercent: 70, yPercent: 80, label, entryId });
        assert.equal(response.status, 400);
        assert.deepEqual(await response.json(), { message: "Entry does not belong to this session" });
        assert.deepEqual(await storage.getPhotoPins(context.photoId), originalPins);
        assert.deepEqual(await storage.getEntry(victimEntry.id), victimEntry);
      }
    }
  });

  test("same-session creation and draft promotion still succeed, including unlabelled pins", async () => {
    const draft = await storage.atomicCreatePin({
      photoId: context.photoId, xPercent: 10, yPercent: 20, label: "safe-draft",
    });
    for (const label of [undefined, "safe-new-pin", draft.label]) {
      const response = await create({ xPercent: 70, yPercent: 80, label, entryId: context.entryId });
      assert.equal(response.status, 200);
      const pin = await response.json();
      assert.equal(pin.entryId, context.entryId);
      assert.equal(pin.photoId, context.photoId);
      if (label === draft.label) assert.equal(pin.id, draft.id, "promotes the existing draft row");
      assert.equal((await storage.getPin(pin.id))!.entryId, context.entryId);
    }
    assert.deepEqual(await storage.getEntry(victimEntry.id), victimEntry);
  });

  test("creation still accepts explicit null and omitted entry links", async () => {
    for (const body of [{ entryId: null }, {}]) {
      const response = await create({ xPercent: 10, yPercent: 20, ...body });
      assert.equal(response.status, 200);
      assert.equal((await response.json()).entryId, null);
    }
  });

  test("storage deletion predicates on both entry ID and authorized session", async () => {
    await storage.deleteEntry(victimEntry.id, localPhoto.sessionId);
    assert.deepEqual(await storage.getEntry(victimEntry.id), victimEntry);
    await storage.deleteEntry(victimEntry.id, victimEntry.sessionId);
    assert.equal(await storage.getEntry(victimEntry.id), undefined);
  });
});

for (const legacy of [false, true]) {
  describe(`pin deletion — ${legacy ? "second" : "first"} production handler`, () => {
    let context: PatchRouteTestContext;
    let localPhoto: databaseSchema.Photo;
    let victimEntry: databaseSchema.Entry;

    before(async () => {
      context = await buildProductionPatchRouteContext(legacy, true);
      localPhoto = (await storage.getPhoto(context.photoId))!;
      const [session] = await db.insert(databaseSchema.countingSessions).values({
        userId: `victim-${randomUUID()}`, name: "__pin-delete-victim__",
      }).returning();
      victimEntry = await storage.createEntry({
        sessionId: session.id, userId: session.userId, aisle: "V", section: "1",
      });
    });
    after(async () => { await context?.cleanup(); });

    test("deleting a pre-existing malformed pin never deletes a foreign entry", async () => {
      await storage.updatePin(context.pinId, { entryId: victimEntry.id });
      const response = await fetch(`${context.baseUrl}/api/pins/${context.pinId}`, { method: "DELETE" });
      assert.equal(response.status, 200);
      assert.equal(await storage.getPin(context.pinId), undefined);
      assert.deepEqual(await storage.getEntry(victimEntry.id), victimEntry);
      assert.ok(await storage.getEntry(context.entryId));
    });

    test("same-session linked and unlinked pin deletion still succeeds", async () => {
      for (const entryId of [context.entryId, null]) {
        const pin = await storage.createPin({
          photoId: localPhoto.id, xPercent: 10, yPercent: 20, entryId,
        });
        const response = await fetch(`${context.baseUrl}/api/pins/${pin.id}`, { method: "DELETE" });
        assert.equal(response.status, 200);
        assert.equal(await storage.getPin(pin.id), undefined);
        if (entryId !== null) assert.equal(await storage.getEntry(entryId), undefined);
        assert.deepEqual(await storage.getEntry(victimEntry.id), victimEntry);
      }
    });
  });
}

describe("Detail-shot references — production session isolation", () => {
  let context: PatchRouteTestContext;
  let localPhoto: databaseSchema.Photo;
  let victimParent: databaseSchema.Photo;
  let victimDetail: databaseSchema.Photo;
  let victimPin: databaseSchema.Pin;
  let localDetail: databaseSchema.Photo;
  let localPin: databaseSchema.Pin;
  const missingPhotoId = 2147483647;

  before(async () => {
    context = await buildProductionPatchRouteContext();
    localPhoto = (await storage.getPhoto(context.photoId))!;
    const [victimSession] = await db.insert(databaseSchema.countingSessions).values({
      userId: `victim-${randomUUID()}`, name: "Private victim inventory",
    }).returning();
    [victimParent] = await db.insert(databaseSchema.photos).values({
      sessionId: victimSession.id, userId: victimSession.userId,
      objectStorageKey: "/uploads/private-parent.jpg", aisle: "PRIVATE", section: "SECRET",
    }).returning();
    [victimDetail] = await db.insert(databaseSchema.photos).values({
      sessionId: victimSession.id, userId: victimSession.userId,
      objectStorageKey: "/uploads/private-detail.jpg", isDetailShot: true,
      parentPhotoId: victimParent.id, linkedPinLabel: "target",
    }).returning();
    [victimPin] = await db.insert(databaseSchema.pins).values({
      photoId: victimParent.id, label: "target", xPercent: 10, yPercent: 20,
    }).returning();
    [localDetail] = await db.insert(databaseSchema.photos).values({
      sessionId: localPhoto.sessionId, userId: localPhoto.userId,
      objectStorageKey: "/uploads/local-detail.jpg", isDetailShot: true,
      parentPhotoId: localPhoto.id, linkedPinLabel: "target",
    }).returning();
    [localPin] = await db.insert(databaseSchema.pins).values({
      photoId: localPhoto.id, label: "target", xPercent: 10, yPercent: 20,
    }).returning();
  });
  after(async () => { await context?.cleanup(); });

  async function createEntry(photoId?: number | null) {
    return httpReq(context.baseUrl, "POST", `/api/sessions/${localPhoto.sessionId}/entries`, {
      body: { aisle: "A", section: "1", ...(photoId === undefined ? {} : { photoId }) },
    });
  }

  test("entry PATCH rejects foreign photos without writing and accepts own-session photos", async () => {
    const created = await createEntry();
    assert.equal(created.status, 200);

    const rejected = await httpReq(context.baseUrl, "PATCH", `/api/entries/${created.body.id}`, {
      body: { photoId: victimParent.id },
    });
    assert.equal(rejected.status, 404);
    assert.deepEqual(rejected.body, { message: "Photo not found" });
    const unchanged = await storage.getEntry(created.body.id);
    assert.equal(unchanged?.photoId, null);
    assert.equal(unchanged?.updatedAt.toISOString(), created.body.updatedAt);

    const accepted = await httpReq(context.baseUrl, "PATCH", `/api/entries/${created.body.id}`, {
      body: { photoId: localDetail.id },
    });
    assert.equal(accepted.status, 200);
    assert.equal(accepted.body.photoId, localDetail.id);
    assert.equal((await storage.getEntry(created.body.id))?.photoId, localDetail.id);
  });

  test("entry POST rejects foreign and missing photos before any writes", async () => {
    const entriesBefore = await db.select().from(databaseSchema.entries);
    const pinsBefore = await db.select().from(databaseSchema.pins);
    for (const photoId of [victimDetail.id, victimParent.id, missingPhotoId]) {
      const result = await createEntry(photoId);
      assert.equal(result.status, 404);
      assert.deepEqual(result.body, { message: "Photo not found" });
    }
    assert.deepEqual(await db.select().from(databaseSchema.entries), entriesBefore);
    assert.deepEqual(await db.select().from(databaseSchema.pins), pinsBefore);
  });

  test("entry POST rejects malformed photo IDs without inserting entries", async () => {
    const entriesBefore = await db.select().from(databaseSchema.entries);
    for (const photoId of ["1", -1, 1.5, {}, []]) {
      const result = await httpReq(context.baseUrl, "POST", `/api/sessions/${localPhoto.sessionId}/entries`, {
        body: { aisle: "A", section: "1", photoId },
      });
      assert.equal(result.status, 400);
    }
    assert.deepEqual(await db.select().from(databaseSchema.entries), entriesBefore);
  });

  test("Zod migration preserves real entry create/edit and safe invalid-input responses", async () => {
    const path = `/api/sessions/${localPhoto.sessionId}/entries`;
    const body = { aisle: "A", section: "1", footage: null, wireType: null, reelTag: null, gauge: null, conductors: "3", notes: null };
    const created = await httpReq(context.baseUrl, "POST", path, { body });
    assert.equal(created.status, 200);
    for (const [key, value] of Object.entries(body)) assert.equal(created.body[key], value);
    assert.equal(created.body.reelCount, 1, "database default survives adapter migration");
    const updated = await httpReq(context.baseUrl, "PATCH", `/api/entries/${created.body.id}`, {
      body: { footage: 250, conductors: "4", wireType: null },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.footage, 250);
    assert.equal(updated.body.conductors, "4");
    for (const [method, url] of [["POST", path], ["PATCH", `/api/entries/${created.body.id}`]]) {
      const invalid = await httpReq(context.baseUrl, method, url, { body: { ...body, footage: "invalid" } });
      assert.equal(invalid.status, 400);
      assert.ok(Array.isArray(invalid.body.errors.footage));
      assert.equal(invalid.body.stack, undefined);
    }
  });

  test("photo PATCH rejects foreign and missing parents without changing either session", async () => {
    const photosBefore = await db.select().from(databaseSchema.photos);
    const entriesBefore = await db.select().from(databaseSchema.entries);
    for (const parentPhotoId of [victimParent.id, missingPhotoId]) {
      const result = await httpReq(context.baseUrl, "PATCH", `/api/photos/${localDetail.id}`, {
        body: { parentPhotoId, isDetailShot: true, linkedPinLabel: "target", notes: "must not save" },
      });
      assert.equal(result.status, 404);
      assert.deepEqual(result.body, { message: "Photo not found" });
    }
    assert.deepEqual(await db.select().from(databaseSchema.photos), photosBefore);
    assert.deepEqual(await db.select().from(databaseSchema.entries), entriesBefore);
    assert.equal((await storage.getPin(victimPin.id))!.entryId, null);
  });

  test("same-session parent updates and explicit unlink still work", async () => {
    for (const parentPhotoId of [localPhoto.id, null, localPhoto.id]) {
      const result = await httpReq(context.baseUrl, "PATCH", `/api/photos/${localDetail.id}`, {
        body: { parentPhotoId },
      });
      assert.equal(result.status, 200);
      assert.equal((await storage.getPhoto(localDetail.id))!.parentPhotoId, parentPhotoId);
    }
  });

  test("detail-photo completion review filters resolved photos and persists intentional unassignment", async () => {
    const [unresolved] = await db.insert(databaseSchema.photos).values({
      sessionId: localPhoto.sessionId,
      userId: localPhoto.userId,
      objectStorageKey: "/uploads/review-unresolved.jpg",
      isDetailShot: true,
      parentPhotoId: localPhoto.id,
    }).returning();
    const [assigned] = await db.insert(databaseSchema.photos).values({
      sessionId: localPhoto.sessionId,
      userId: localPhoto.userId,
      objectStorageKey: "/uploads/review-assigned.jpg",
      isDetailShot: true,
      parentPhotoId: localPhoto.id,
      linkedPinLabel: "target",
    }).returning();
    const [standalone] = await db.insert(databaseSchema.photos).values({
      sessionId: localPhoto.sessionId,
      userId: localPhoto.userId,
      objectStorageKey: "/uploads/review-standalone.jpg",
    }).returning();
    const [foreignParentDetail] = await db.insert(databaseSchema.photos).values({
      sessionId: localPhoto.sessionId,
      userId: localPhoto.userId,
      objectStorageKey: "/uploads/review-foreign-parent.jpg",
      isDetailShot: true,
      parentPhotoId: victimParent.id,
    }).returning();
    const additionalUnresolved = await db.insert(databaseSchema.photos).values(
      Array.from({ length: 55 }, (_, index) => ({
        sessionId: localPhoto.sessionId,
        userId: localPhoto.userId,
        objectStorageKey: `/uploads/review-unresolved-${index}.jpg`,
        isDetailShot: true,
        parentPhotoId: localPhoto.id,
      })),
    ).returning({ id: databaseSchema.photos.id });
    const reviewPath = `/api/sessions/${localPhoto.sessionId}/detail-photo-review`;
    const initialReview = await httpReq(context.baseUrl, "GET", reviewPath);
    assert.equal(initialReview.status, 200);
    assert.equal(initialReview.body.length, additionalUnresolved.length + 1,
      "the review includes unresolved rows beyond the ordinary 50-photo page");
    assert.ok(initialReview.body.some((photo: any) => photo.id === unresolved.id));
    assert.ok(!initialReview.body.some((photo: any) => photo.id === assigned.id));
    assert.ok(!initialReview.body.some((photo: any) => photo.id === standalone.id));
    assert.ok(!initialReview.body.some((photo: any) => photo.id === foreignParentDetail.id));
    const invalidStandaloneDecision = await httpReq(context.baseUrl, "PATCH", `/api/photos/${standalone.id}`, {
      body: { intentionalUnassigned: true },
    });
    assert.equal(invalidStandaloneDecision.status, 400,
      "standalone photos cannot be given a linked-detail disposition");

    const decision = await httpReq(context.baseUrl, "PATCH", `/api/photos/${unresolved.id}`, {
      body: { intentionalUnassigned: true },
    });
    assert.equal(decision.status, 200);
    assert.equal(decision.body.intentionalUnassigned, true);
    const reloadedReview = await httpReq(context.baseUrl, "GET", reviewPath);
    assert.ok(!reloadedReview.body.some((photo: any) => photo.id === unresolved.id),
      "saved decision remains excluded after a separate read");

    const unlinked = await httpReq(context.baseUrl, "PATCH", `/api/photos/${unresolved.id}`, {
      body: { parentPhotoId: null, isDetailShot: false },
    });
    assert.equal(unlinked.status, 200);
    assert.equal(unlinked.body.intentionalUnassigned, false,
      "changing the parent relationship clears the old decision");
    const relinked = await httpReq(context.baseUrl, "PATCH", `/api/photos/${unresolved.id}`, {
      body: { parentPhotoId: localPhoto.id, isDetailShot: true },
    });
    assert.equal(relinked.status, 200);
    assert.equal(relinked.body.intentionalUnassigned, false);
    const afterRelink = await httpReq(context.baseUrl, "GET", reviewPath);
    assert.ok(afterRelink.body.some((photo: any) => photo.id === unresolved.id),
      "a relinked photo is reviewed under its new relationship");
    const secondDecision = await httpReq(context.baseUrl, "PATCH", `/api/photos/${unresolved.id}`, {
      body: { intentionalUnassigned: true },
    });
    assert.equal(secondDecision.status, 200);
    const pinAssigned = await httpReq(context.baseUrl, "PATCH", `/api/photos/${unresolved.id}`, {
      body: { linkedPinLabel: "target" },
    });
    assert.equal(pinAssigned.status, 200);
    assert.equal(pinAssigned.body.intentionalUnassigned, false,
      "assigning a pin clears a stale unassigned disposition");
    const pinRemoved = await httpReq(context.baseUrl, "PATCH", `/api/photos/${unresolved.id}`, {
      body: { linkedPinLabel: null },
    });
    assert.equal(pinRemoved.status, 200);
    const afterPinRemoval = await httpReq(context.baseUrl, "GET", reviewPath);
    assert.ok(afterPinRemoval.body.some((photo: any) => photo.id === unresolved.id));
    const thirdDecision = await httpReq(context.baseUrl, "PATCH", `/api/photos/${unresolved.id}`, {
      body: { intentionalUnassigned: true },
    });
    assert.equal(thirdDecision.status, 200);
    const relinkedToSameParent = await httpReq(context.baseUrl, "PATCH", `/api/photos/${unresolved.id}`, {
      body: { parentPhotoId: localPhoto.id, isDetailShot: true },
    });
    assert.equal(relinkedToSameParent.status, 200);
    assert.equal(relinkedToSameParent.body.intentionalUnassigned, false,
      "reapplying the link through the editor clears the previous decision");

    const [parentToDelete] = await db.insert(databaseSchema.photos).values({
      sessionId: localPhoto.sessionId,
      userId: localPhoto.userId,
      objectStorageKey: "/uploads/review-parent-to-delete.jpg",
    }).returning();
    const [childOfDeletedParent] = await db.insert(databaseSchema.photos).values({
      sessionId: localPhoto.sessionId,
      userId: localPhoto.userId,
      objectStorageKey: "/uploads/review-child-of-deleted-parent.jpg",
      isDetailShot: true,
      parentPhotoId: parentToDelete.id,
      intentionalUnassigned: true,
    }).returning();
    await storage.deletePhoto(parentToDelete.id);
    const childAfterParentDelete = await storage.getPhoto(childOfDeletedParent.id);
    assert.equal(childAfterParentDelete?.parentPhotoId, null);
    assert.equal(childAfterParentDelete?.intentionalUnassigned, false,
      "deleting the parent clears the saved disposition along with the relationship");
  });

  test("resolver refuses foreign detail, foreign entry, and legacy foreign parent relationships", async () => {
    // An attacker's entry referencing a victim detail must never resolve the victim pin.
    const [badEntry] = await db.insert(databaseSchema.entries).values({
      sessionId: localPhoto.sessionId, userId: localPhoto.userId,
      photoId: victimDetail.id, aisle: "A", section: "1",
    }).returning();
    await storage.resolveParentPinForDetailShot(victimDetail.id, badEntry.id, localPhoto.sessionId);
    assert.equal((await storage.getPin(victimPin.id))!.entryId, null);
    // Even supplying the victim session as the expected session cannot use a foreign entry.
    await storage.resolveParentPinForDetailShot(victimDetail.id, badEntry.id, victimDetail.sessionId);
    assert.equal((await storage.getPin(victimPin.id))!.entryId, null);

    const [localEntry] = await db.insert(databaseSchema.entries).values({
      sessionId: localPhoto.sessionId, userId: localPhoto.userId,
      photoId: localDetail.id, aisle: "A", section: "1",
    }).returning();
    await storage.updatePhoto(localDetail.id, { parentPhotoId: victimParent.id });
    await storage.resolveParentPinForDetailShot(localDetail.id, localEntry.id, localPhoto.sessionId);
    assert.equal((await storage.getPin(victimPin.id))!.entryId, null);
    // The route must also be safe when it encounters an old cross-session parent.
    const result = await createEntry(localDetail.id);
    assert.equal(result.status, 200);
    assert.equal((await storage.getPin(victimPin.id))!.entryId, null);
    await storage.updatePhoto(localDetail.id, { parentPhotoId: localPhoto.id });

    // Matching sessions alone are insufficient if the entry references another photo.
    await storage.resolveParentPinForDetailShot(localDetail.id, context.entryId, localPhoto.sessionId);
    assert.equal((await storage.getPin(localPin.id))!.entryId, null);
  });

  test("same-session entry creation resolves only the matching uncommitted parent pin", async () => {
    const result = await createEntry(localDetail.id);
    assert.equal(result.status, 200);
    assert.equal((await storage.getPin(localPin.id))!.entryId, result.body.id);
    assert.equal((await storage.getPin(context.pinId))!.entryId, null, "unlabelled pin is untouched");
    assert.equal((await storage.getPin(victimPin.id))!.entryId, null);
    const second = await createEntry(localDetail.id);
    assert.equal(second.status, 200);
    assert.equal((await storage.getPin(localPin.id))!.entryId, result.body.id, "committed pin is not relinked");
  });

  test("entries with regular, null, or omitted photos remain supported", async () => {
    for (const photoId of [localPhoto.id, null, undefined]) {
      const result = await createEntry(photoId);
      assert.equal(result.status, 200);
      assert.equal(result.body.photoId, photoId ?? null);
    }
  });
});

describe("PATCH production routes — body validation returns 400, not 500", () => {
  let server: http.Server;
  let baseUrl: string;
  let photoId: number;
  let pinId: number;
  let entryId: number;
  let cleanup: () => Promise<void>;

  before(async () => {
    const context = await buildProductionPatchRouteContext();
    ({ baseUrl, server, photoId, pinId, entryId, cleanup } = context);
  });

  after(async () => {
    await cleanup();
  });

  test("PATCH /api/photos/:id — no body → 400", async () => {
    const { status } = await httpReq(baseUrl, "PATCH", `/api/photos/${photoId}`);
    assert.equal(status, 400, "missing body must yield 400");
  });

  test("PATCH /api/photos/:id — wrong Content-Type (text/plain) → 400", async () => {
    const { status } = await httpReq(baseUrl, "PATCH", `/api/photos/${photoId}`, {
      body: "plain text", contentType: "text/plain",
    });
    assert.equal(status, 400, "non-JSON Content-Type leaves body unparsed → 400");
  });

  test("PATCH /api/photos/:id — invalid field type → 400", async () => {
    const { status, body } = await httpReq(baseUrl, "PATCH", `/api/photos/${photoId}`, { body: { rotation: "bad" } });
    assert.equal(status, 400);
    assert.ok(body.errors, "response should include field errors");
  });

  test("PATCH /api/photos/:id — valid partial body → 200", async () => {
    const { status, body } = await httpReq(baseUrl, "PATCH", `/api/photos/${photoId}`, { body: { rotation: 90, notes: "OK" } });
    assert.equal(status, 200);
    assert.equal(body.notes, "OK");
  });

  test("PATCH /api/pins/:id — no body → 400", async () => {
    const { status } = await httpReq(baseUrl, "PATCH", `/api/pins/${pinId}`);
    assert.equal(status, 400);
  });

  test("PATCH /api/pins/:id — wrong Content-Type → 400", async () => {
    const { status } = await httpReq(baseUrl, "PATCH", `/api/pins/${pinId}`, { body: "plain text", contentType: "text/plain" });
    assert.equal(status, 400);
  });

  test("PATCH /api/pins/:id — invalid field type → 400", async () => {
    const { status } = await httpReq(baseUrl, "PATCH", `/api/pins/${pinId}`, { body: { xPercent: "not-a-number" } });
    assert.equal(status, 400);
  });

  test("PATCH /api/pins/:id — valid partial body → 200", async () => {
    const { status } = await httpReq(baseUrl, "PATCH", `/api/pins/${pinId}`, { body: { xPercent: 50.0, yPercent: 25.0 } });
    assert.equal(status, 200);
  });

  test("PATCH /api/pins/:pinId/flag — no body → 400", async () => {
    const { status } = await httpReq(baseUrl, "PATCH", `/api/pins/${pinId}/flag`);
    assert.equal(status, 400);
  });

  test("PATCH /api/pins/:pinId/flag — wrong Content-Type → 400", async () => {
    const { status } = await httpReq(baseUrl, "PATCH", `/api/pins/${pinId}/flag`, { body: "plain text", contentType: "text/plain" });
    assert.equal(status, 400);
  });

  test("PATCH /api/pins/:pinId/flag — invalid flagged type → 400", async () => {
    const { status } = await httpReq(baseUrl, "PATCH", `/api/pins/${pinId}/flag`, { body: { flagged: "yes" } });
    assert.equal(status, 400);
  });

  test("PATCH /api/pins/:pinId/flag — valid flag body → 200", async () => {
    const { status } = await httpReq(baseUrl, "PATCH", `/api/pins/${pinId}/flag`, { body: { flagged: true, flagReason: "blurry image" } });
    assert.equal(status, 200);
  });

  test("PATCH /api/entries/:id — no body → 400", async () => {
    const { status } = await httpReq(baseUrl, "PATCH", `/api/entries/${entryId}`);
    assert.equal(status, 400);
  });

  test("PATCH /api/entries/:id — wrong Content-Type → 400", async () => {
    const { status } = await httpReq(baseUrl, "PATCH", `/api/entries/${entryId}`, { body: "plain text", contentType: "text/plain" });
    assert.equal(status, 400);
  });

  test("PATCH /api/entries/:id — invalid footage type → 400", async () => {
    const { status } = await httpReq(baseUrl, "PATCH", `/api/entries/${entryId}`, { body: { footage: "five-hundred" } });
    assert.equal(status, 400);
  });

  test("PATCH /api/entries/:id — valid partial body → 200", async () => {
    const { status, body } = await httpReq(baseUrl, "PATCH", `/api/entries/${entryId}`, { body: { wireType: "THHN", footage: 250 } });
    assert.equal(status, 200);
    assert.equal(body.wireType, "THHN");
  });
});

describe("account capability route guard", () => {
  let server: http.Server;
  let baseUrl: string;
  let capabilities = {
    ai_scanning: false,
    photo_management: false,
    session_create: true,
    session_delete: false,
  };
  let mutationCalls = 0;
  const userId = "capability-route-test-user";
  const originalGetUser = authStorage.getUser;

  before(async () => {
    authStorage.getUser = async (requestedUserId: string) =>
      requestedUserId === userId
        ? {
            id: userId,
            approved: true,
            rejected: false,
            role: "User",
            capabilities,
          } as User
        : undefined;

    const app = express();
    app.use((req: any, _res, next) => {
      req.user = { claims: { sub: userId } };
      next();
    });
    app.use("/api", accountCapabilityMiddleware);
    app.post("/api/photos/:photoId/analyze-labels", (_req, res) => res.json({ ok: true }));
    app.post("/api/sessions/:sessionId/analyze-labels", (_req, res) => res.json({ ok: true }));
    app.patch("/api/photos/:photoId", (_req, res) => res.json({ ok: true }));
    const mutationHandler: express.RequestHandler = (_req, res) => {
      mutationCalls++;
      res.json({ ok: true });
    };
    app.post("/api/photos/:photoId/duplicate", mutationHandler);
    app.post("/api/sessions/:sessionId/duplicate", mutationHandler);
    app.post("/api/sessions/:sessionId/reset-to-photos", mutationHandler);
    app.post("/api/sessions", mutationHandler);

    server = http.createServer(app);
    baseUrl = await listenOnLoopback(server);
  });

  after(async () => {
    authStorage.getUser = originalGetUser;
    await closeHttpServer(server);
  });

  test("requires AI scanning for both label-analysis URLs and photo management for photo writes", async () => {
    const labelPaths = [
      "/api/photos/12/analyze-labels",
      "/api/sessions/34/analyze-labels",
    ];
    const combinations = [
      { ai_scanning: false, photo_management: false, labelStatus: 403, photoStatus: 403 },
      { ai_scanning: false, photo_management: true, labelStatus: 403, photoStatus: 200 },
      { ai_scanning: true, photo_management: false, labelStatus: 200, photoStatus: 403 },
      { ai_scanning: true, photo_management: true, labelStatus: 200, photoStatus: 200 },
    ];

    for (const combination of combinations) {
      capabilities = {
        ai_scanning: combination.ai_scanning,
        photo_management: combination.photo_management,
        session_create: true,
        session_delete: false,
      };
      for (const path of labelPaths) {
        const response = await httpReq(baseUrl, "POST", path);
        assert.equal(
          response.status,
          combination.labelStatus,
          `${path} with ai_scanning=${combination.ai_scanning} and photo_management=${combination.photo_management}`,
        );
        if (combination.labelStatus === 403) {
          assert.deepEqual(response.body, {
            message: "capability_denied",
            capability: "ai_scanning",
          });
        }
      }

      const photoResponse = await httpReq(baseUrl, "PATCH", "/api/photos/12");
      assert.equal(
        photoResponse.status,
        combination.photoStatus,
        `photo mutation with ai_scanning=${combination.ai_scanning} and photo_management=${combination.photo_management}`,
      );
      if (combination.photoStatus === 403) {
        assert.deepEqual(photoResponse.body, {
          message: "capability_denied",
          capability: "photo_management",
        });
      }
    }
  });

  test("duplication capability matrix keeps photo management separate from session creation", async () => {
    for (const sessionCreate of [false, true]) {
      for (const photoManagement of [false, true]) {
        capabilities = {
          ai_scanning: false,
          session_create: sessionCreate,
          photo_management: photoManagement,
          session_delete: false,
        };
        // Exercise Express's default case-insensitive and optional trailing-slash
        // routing too, so alternate spellings cannot bypass the session rule.
        const operations = [
          { path: "/api/photos/12/duplicate", allowed: photoManagement, capability: "photo_management" },
          { path: "/api/photos/12/duplicate/?source=grid", allowed: photoManagement, capability: "photo_management" },
          { path: "/api/PHOTOS/12/duplicate", allowed: photoManagement, capability: "photo_management" },
          { path: "/API/PHOTOS/12/DUPLICATE/?source=grid", allowed: photoManagement, capability: "photo_management" },
          { path: "/api/sessions/34/duplicate", allowed: sessionCreate, capability: "session_create" },
          { path: "/api/sessions/34/duplicate/?source=dashboard", allowed: sessionCreate, capability: "session_create" },
          { path: "/api/sessions/34/DUPLICATE", allowed: sessionCreate, capability: "session_create" },
          { path: "/api/sessions", allowed: sessionCreate, capability: "session_create" },
        ];
        for (const operation of operations) {
          const callsBefore = mutationCalls;
          const response = await httpReq(baseUrl, "POST", operation.path);
          const context = `${operation.path}: session_create=${sessionCreate}, photo_management=${photoManagement}`;
          assert.equal(response.status, operation.allowed ? 200 : 403, context);
          assert.equal(mutationCalls, callsBefore + (operation.allowed ? 1 : 0), context);
          assert.deepEqual(response.body, operation.allowed
            ? { ok: true }
            : { message: "capability_denied", capability: operation.capability }, context);
        }
      }
    }
  });

  test("mounted photo duplication blocks foreign and viewer access before copying", {
    timeout: 60000,
  }, async (t) => {
    const editorId = `photo-duplicate-editor-${randomUUID()}`;
    const viewerId = `photo-duplicate-viewer-${randomUUID()}`;
    const foreignId = `photo-duplicate-foreign-${randomUUID()}`;
    const context = await buildProductionPatchRouteContext(
      false,
      false,
      (req, ownerId) => typeof req.headers["x-test-identity"] === "string"
        ? req.headers["x-test-identity"] as string
        : ownerId,
    );
    const previousGetUserByClerkUserId = authStorage.getUserByClerkUserId;
    const previousGetUser = authStorage.getUser;
    const previousCreateActivityLog = storage.createActivityLog;
    type StorageCopyCall = { bucket: string; source: string; destination: string };
    const copyCalls: StorageCopyCall[] = [];
    const getFirstCopyCall = (): StorageCopyCall | undefined => copyCalls[0];
    const trackedObjects = new Map<string, string>();
    const activityCalls: unknown[] = [];
    const pendingActivityWrites = new Set<Promise<unknown>>();
    const roomEvents: unknown[] = [];
    let ownerSessionId: number | undefined;
    let existingRoom: Set<any> | undefined;
    let testRoom: Set<any> | undefined;
    const socket = {
      readyState: 1,
      send: (message: string) => roomEvents.push(JSON.parse(message)),
    } as any;

    try {
      const [sourcePhoto] = await db.select()
        .from(databaseSchema.photos)
        .where(eq(databaseSchema.photos.id, context.photoId));
      assert.ok(sourcePhoto, "the mounted route fixture must seed the source photo");
      ownerSessionId = sourcePhoto.sessionId;
      const sourceFilename = sourcePhoto.objectStorageKey.split("/").at(-1)!;
      trackedObjects.set(sourcePhoto.objectStorageKey, "tracked source object");
      assert.equal(trackedObjects.get(sourcePhoto.objectStorageKey), "tracked source object");
      const ownerAccount = await authStorage.getUser(context.userId);
      assert.ok(ownerAccount, "the owner account fixture must be available");
      const makeAccount = (id: string) => ({
        ...ownerAccount,
        id,
        capabilities: {
          ...ownerAccount.capabilities,
          photo_management: true,
          session_create: false,
        },
      });
      const editorAccount = makeAccount(editorId);
      const viewerAccount = makeAccount(viewerId);
      const foreignAccount = makeAccount(foreignId);
      const [foreignSession] = await db.insert(databaseSchema.countingSessions).values({
        userId: foreignId,
        name: `__photo-duplicate-foreign-${randomUUID()}__`,
      }).returning();
      await db.insert(databaseSchema.sessionCollaborators).values({
        sessionId: ownerSessionId,
        userId: editorId,
        role: "editor",
      });
      await db.insert(databaseSchema.sessionCollaborators).values({
        sessionId: ownerSessionId,
        userId: viewerId,
        role: "viewer",
      });

      existingRoom = sessionRooms.get(ownerSessionId);
      testRoom = existingRoom ?? new Set<any>();
      testRoom.add(socket);
      if (!existingRoom) sessionRooms.set(ownerSessionId, testRoom);

      authStorage.getUserByClerkUserId = async (userId: string) =>
        userId === editorId ? editorAccount as any
          : userId === viewerId ? viewerAccount as any
          : userId === foreignId ? foreignAccount as any
            : previousGetUserByClerkUserId.call(authStorage, userId);
      authStorage.getUser = async (userId: string) =>
        userId === editorId ? editorAccount as any
          : userId === viewerId ? viewerAccount as any
          : userId === foreignId ? foreignAccount as any
            : previousGetUser.call(authStorage, userId);
      storage.createActivityLog = ((log: any) => {
        activityCalls.push(log);
        const write = previousCreateActivityLog.call(storage, log);
        pendingActivityWrites.add(write);
        void write.then(
          () => pendingActivityWrites.delete(write),
          () => pendingActivityWrites.delete(write),
        );
        return write;
      }) as typeof storage.createActivityLog;
      t.mock.method(objectStorageClient, "bucket", (bucketName: string) => ({
        file: (objectName: string) => {
          const trackedKey = objectName.endsWith(`/uploads/${sourceFilename}`)
            ? sourcePhoto.objectStorageKey
            : objectName;
          return {
            name: objectName,
            copy: async (destination: { name: string }) => {
              const bytes = trackedObjects.get(trackedKey);
              assert.equal(bytes, "tracked source object", "copy must use the tracked original object");
              copyCalls.push({ bucket: bucketName, source: objectName, destination: destination.name });
              trackedObjects.set(destination.name, bytes);
            },
          };
        },
      }) as any);

      const duplicate = async (userId: string) => {
        const response = await fetch(`${context.baseUrl}/api/photos/${context.photoId}/duplicate`, {
          method: "POST",
          headers: { "x-test-identity": userId },
          signal: AbortSignal.timeout(15000),
        });
        return { status: response.status, body: await response.json() as any };
      };
      const waitForActivityWrites = async () => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        while (pendingActivityWrites.size > 0) {
          await Promise.allSettled([...pendingActivityWrites]);
        }
      };

      const denied = await duplicate(foreignId);
      assert.equal(denied.status, 404);
      assert.deepEqual(denied.body, { message: "Photo not found" });
      await waitForActivityWrites();
      assert.deepEqual(copyCalls, [], "foreign-session denial must not copy the tracked object");
      assert.deepEqual(roomEvents, [], "foreign-session denial must not broadcast to the source session");
      assert.deepEqual(activityCalls, [], "foreign-session denial must not create an activity event");
      assert.equal((await db.select().from(databaseSchema.photos)
        .where(eq(databaseSchema.photos.sessionId, ownerSessionId))).length, 1,
      "foreign-session denial must not create a photo row");
      assert.deepEqual(await db.select().from(databaseSchema.activityLogs)
        .where(eq(databaseSchema.activityLogs.sessionId, ownerSessionId)), [],
      "foreign-session denial must not persist an activity row");

      const viewerDenied = await duplicate(viewerId);
      assert.equal(viewerDenied.status, 403);
      assert.deepEqual(viewerDenied.body, {
        message: "You don't have permission to duplicate photos",
      });
      await waitForActivityWrites();
      assert.deepEqual(copyCalls, [], "a viewer must not copy the tracked object");
      assert.deepEqual(roomEvents, [], "a viewer denial must not broadcast to the source session");
      assert.deepEqual(activityCalls, [], "a viewer denial must not create an activity event");
      assert.equal((await db.select().from(databaseSchema.photos)
        .where(eq(databaseSchema.photos.sessionId, ownerSessionId))).length, 1,
      "a viewer denial must not create a photo row");
      assert.deepEqual(await db.select().from(databaseSchema.activityLogs)
        .where(eq(databaseSchema.activityLogs.sessionId, ownerSessionId)), [],
      "a viewer denial must not persist an activity row");

      const duplicated = await duplicate(editorId);
      assert.equal(duplicated.status, 200, JSON.stringify(duplicated.body));
      assert.equal(duplicated.body.sessionId, ownerSessionId);
      assert.notEqual(duplicated.body.objectStorageKey, sourcePhoto.objectStorageKey,
        "the duplicate must receive its own storage key");
      assert.equal(copyCalls.length, 1, "an authorized editor copies the source exactly once");
      const successfulCopy = getFirstCopyCall();
      assert.ok(successfulCopy, "the authorized editor must copy the tracked object");
      assert.notEqual(successfulCopy.source, successfulCopy.destination);
      assert.equal(trackedObjects.get(successfulCopy.destination), "tracked source object");
      await waitForActivityWrites();
      assert.equal(activityCalls.length, 1, "the authorized duplicate records one activity event");
      const logs = await db.select().from(databaseSchema.activityLogs)
        .where(eq(databaseSchema.activityLogs.sessionId, ownerSessionId));
      assert.equal(logs.length, 1);
      assert.equal(logs[0]?.action, "photo_duplicated");
      assert.ok(roomEvents.some((event: any) =>
        event.type === "sync" && event.entity === "photos" && event.sessionId === ownerSessionId));
      assert.ok(roomEvents.some((event: any) =>
        event.type === "activity" && event.action === "photo_duplicated"));
      assert.equal((await db.select().from(databaseSchema.photos)
        .where(eq(databaseSchema.photos.sessionId, ownerSessionId))).length, 2);
      assert.equal((await db.select().from(databaseSchema.countingSessions)
        .where(eq(databaseSchema.countingSessions.id, foreignSession!.id))).length, 1,
      "the foreign account's separate session remains isolated");
    } finally {
      authStorage.getUserByClerkUserId = previousGetUserByClerkUserId;
      authStorage.getUser = previousGetUser;
      storage.createActivityLog = previousCreateActivityLog;
      if (testRoom && ownerSessionId !== undefined) {
        testRoom.delete(socket);
        if (!existingRoom && testRoom.size === 0) sessionRooms.delete(ownerSessionId);
      }
      await context.cleanup();
    }
  });

  test("mounted photo duplication preserves source details", { timeout: 60000 }, async (t) => {
    const editorId = `photo-duplicate-details-editor-${randomUUID()}`;
    const context = await buildProductionPatchRouteContext(
      false,
      false,
      (req, ownerId) => typeof req.headers["x-test-identity"] === "string"
        ? req.headers["x-test-identity"] as string
        : ownerId,
    );
    const previousGetUserByClerkUserId = authStorage.getUserByClerkUserId;
    const previousGetUser = authStorage.getUser;
    const copiedObjects: Array<{ source: string; destination: string }> = [];

    try {
      const ownerAccount = await authStorage.getUser(context.userId);
      assert.ok(ownerAccount, "the owner account fixture must be available");
      const editorAccount = {
        ...ownerAccount,
        id: editorId,
        capabilities: { ...ownerAccount.capabilities, photo_management: true },
      };
      authStorage.getUserByClerkUserId = async (userId: string) =>
        userId === editorId ? editorAccount as any
          : previousGetUserByClerkUserId.call(authStorage, userId);
      authStorage.getUser = async (userId: string) =>
        userId === editorId ? editorAccount as any
          : previousGetUser.call(authStorage, userId);

      const [parentPhoto] = await db.select()
        .from(databaseSchema.photos)
        .where(eq(databaseSchema.photos.id, context.photoId));
      assert.ok(parentPhoto, "the linked parent photo fixture must exist");
      await db.insert(databaseSchema.sessionCollaborators).values({
        sessionId: parentPhoto.sessionId,
        userId: editorId,
        role: "editor",
      });

      const exifTimestamp = new Date("2021-04-05T06:07:08.000Z");
      const createdAt = new Date("2022-08-09T10:11:12.000Z");
      const [seededSource] = await db.insert(databaseSchema.photos).values({
        sessionId: parentPhoto.sessionId,
        userId: context.userId,
        uploadedBy: "source-uploader@example.test",
        objectStorageKey: `/uploads/${randomUUID()}-original-detail.jpg`,
        originalFilename: "North-Aisle-Detail-Capture.jpg",
        mimeType: "image/jpeg",
        width: 4032,
        height: 3024,
        exifTimestamp,
        exifGps: "47.620500,-122.349300",
        rotation: 270,
        aisle: "North-7",
        section: "Section-Delta",
        notes: "Original capture notes: verify blue label.",
        isDetailShot: true,
        parentPhotoId: parentPhoto.id,
        intentionalUnassigned: true,
        pinScale: 1.375,
        fileSize: 2_345_678,
        createdAt,
      }).returning();
      assert.ok(seededSource, "the source detail photo fixture must be inserted");
      const sourcePhoto = seededSource;

      t.mock.method(objectStorageClient, "bucket", (_bucketName: string) => ({
        file: (objectName: string) => ({
          name: objectName,
          copy: async (destination: { name: string }) => {
            copiedObjects.push({ source: objectName, destination: destination.name });
          },
        }),
      }) as any);

      const response = await fetch(`${context.baseUrl}/api/photos/${sourcePhoto.id}/duplicate`, {
        method: "POST",
        headers: { "x-test-identity": editorId },
        signal: AbortSignal.timeout(15000),
      });
      const duplicate = await response.json() as NonNullable<typeof sourcePhoto>;
      assert.equal(response.status, 200, JSON.stringify(duplicate));

      const preservedMetadata = {
        originalFilename: sourcePhoto.originalFilename,
        mimeType: sourcePhoto.mimeType,
        width: sourcePhoto.width,
        height: sourcePhoto.height,
        exifTimestamp: sourcePhoto.exifTimestamp,
        exifGps: sourcePhoto.exifGps,
        rotation: sourcePhoto.rotation,
        aisle: sourcePhoto.aisle,
        section: sourcePhoto.section,
        notes: sourcePhoto.notes,
        isDetailShot: sourcePhoto.isDetailShot,
        parentPhotoId: sourcePhoto.parentPhotoId,
        pinScale: sourcePhoto.pinScale,
        fileSize: sourcePhoto.fileSize,
        uploadedBy: sourcePhoto.uploadedBy,
        createdAt: sourcePhoto.createdAt,
      };
      const metadataKeys = Object.keys(preservedMetadata) as Array<keyof typeof preservedMetadata>;
      const responseMetadata = {
        originalFilename: duplicate.originalFilename,
        mimeType: duplicate.mimeType,
        width: duplicate.width,
        height: duplicate.height,
        exifTimestamp: duplicate.exifTimestamp,
        exifGps: duplicate.exifGps,
        rotation: duplicate.rotation,
        aisle: duplicate.aisle,
        section: duplicate.section,
        notes: duplicate.notes,
        isDetailShot: duplicate.isDetailShot,
        parentPhotoId: duplicate.parentPhotoId,
        pinScale: duplicate.pinScale,
        fileSize: duplicate.fileSize,
        uploadedBy: duplicate.uploadedBy,
        createdAt: duplicate.createdAt,
      };
      const expectedResponseMetadata = {
        ...preservedMetadata,
        exifTimestamp: sourcePhoto.exifTimestamp?.toISOString() ?? null,
        createdAt: sourcePhoto.createdAt.toISOString(),
      };
      assert.deepEqual(responseMetadata, expectedResponseMetadata,
        "the mounted route response must preserve every source detail");
      assert.equal(duplicate.sessionId, sourcePhoto.sessionId);
      assert.equal(duplicate.userId, editorId, "the authorized actor owns the duplicate");
      assert.notEqual(duplicate.objectStorageKey, sourcePhoto.objectStorageKey,
        "the duplicate must receive a distinct storage key");
      assert.equal(duplicate.intentionalUnassigned, false,
        "the duplicate retains the route's intentionalUnassigned=false behavior");
      assert.equal(copiedObjects.length, 1, "the source object is copied exactly once");

      const [storedDuplicate] = await db.select()
        .from(databaseSchema.photos)
        .where(eq(databaseSchema.photos.id, duplicate.id));
      assert.ok(storedDuplicate, "the duplicate must be persisted");
      assert.deepEqual(Object.fromEntries(
        metadataKeys.map((key) => [key, storedDuplicate[key]]),
      ), preservedMetadata, "the persisted duplicate must preserve every source detail");
      assert.equal(storedDuplicate.userId, editorId);
      assert.notEqual(storedDuplicate.objectStorageKey, sourcePhoto.objectStorageKey);
      assert.equal(storedDuplicate.intentionalUnassigned, false);

      const [unchangedSource] = await db.select()
        .from(databaseSchema.photos)
        .where(eq(databaseSchema.photos.id, sourcePhoto.id));
      assert.deepEqual(unchangedSource, sourcePhoto, "duplicating must leave the source row unchanged");
    } finally {
      authStorage.getUserByClerkUserId = previousGetUserByClerkUserId;
      authStorage.getUser = previousGetUser;
      t.mock.restoreAll();
      await context.cleanup();
    }
  });

  test("mounted photo duplication respects locked-session checks before copying", {
    timeout: 60000,
  }, async (t) => {
    const editorId = `photo-duplicate-locked-editor-${randomUUID()}`;
    const context = await buildProductionPatchRouteContext(
      false,
      false,
      (req, ownerId) => typeof req.headers["x-test-identity"] === "string"
        ? req.headers["x-test-identity"] as string
        : ownerId,
    );
    const previousGetUserByClerkUserId = authStorage.getUserByClerkUserId;
    const previousGetUser = authStorage.getUser;
    const previousCreateActivityLog = storage.createActivityLog;
    type StorageCopyCall = { bucket: string; source: string; destination: string };
    const copyCalls: StorageCopyCall[] = [];
    const trackedObjects = new Map<string, string>();
    const activityCalls: unknown[] = [];
    const pendingActivityWrites = new Set<Promise<unknown>>();
    const roomEvents: unknown[] = [];
    let ownerSessionId: number | undefined;
    let existingRoom: Set<any> | undefined;
    let testRoom: Set<any> | undefined;
    const socket = {
      readyState: 1,
      send: (message: string) => roomEvents.push(JSON.parse(message)),
    } as any;

    try {
      const [sourcePhoto] = await db.select()
        .from(databaseSchema.photos)
        .where(eq(databaseSchema.photos.id, context.photoId));
      assert.ok(sourcePhoto, "the mounted route fixture must seed the source photo");
      ownerSessionId = sourcePhoto.sessionId;
      const sourceFilename = sourcePhoto.objectStorageKey.split("/").at(-1)!;
      trackedObjects.set(sourcePhoto.objectStorageKey, "tracked source object");
      const [ownerSession] = await db.select()
        .from(databaseSchema.countingSessions)
        .where(eq(databaseSchema.countingSessions.id, ownerSessionId));
      assert.ok(ownerSession, "the mounted route fixture must seed the owner session");
      await storage.updateSession(ownerSessionId, { isLocked: true });
      await db.insert(databaseSchema.sessionCollaborators).values({
        sessionId: ownerSessionId,
        userId: editorId,
        role: "editor",
      });

      const ownerAccount = await authStorage.getUser(context.userId);
      assert.ok(ownerAccount, "the owner account fixture must be available");
      const editorAccount = {
        ...ownerAccount,
        id: editorId,
        capabilities: {
          ...ownerAccount.capabilities,
          photo_management: true,
          session_create: false,
        },
      };
      existingRoom = sessionRooms.get(ownerSessionId);
      testRoom = existingRoom ?? new Set<any>();
      testRoom.add(socket);
      if (!existingRoom) sessionRooms.set(ownerSessionId, testRoom);

      authStorage.getUserByClerkUserId = async (userId: string) =>
        userId === editorId ? editorAccount as any
          : previousGetUserByClerkUserId.call(authStorage, userId);
      authStorage.getUser = async (userId: string) =>
        userId === editorId ? editorAccount as any
          : previousGetUser.call(authStorage, userId);
      storage.createActivityLog = ((log: any) => {
        activityCalls.push(log);
        const write = previousCreateActivityLog.call(storage, log);
        pendingActivityWrites.add(write);
        void write.then(
          () => pendingActivityWrites.delete(write),
          () => pendingActivityWrites.delete(write),
        );
        return write;
      }) as typeof storage.createActivityLog;
      t.mock.method(objectStorageClient, "bucket", (bucketName: string) => ({
        file: (objectName: string) => {
          const trackedKey = objectName.endsWith(`/uploads/${sourceFilename}`)
            ? sourcePhoto.objectStorageKey
            : objectName;
          return {
            name: objectName,
            copy: async (destination: { name: string }) => {
              const bytes = trackedObjects.get(trackedKey);
              assert.equal(bytes, "tracked source object", "copy must use the tracked original object");
              copyCalls.push({ bucket: bucketName, source: objectName, destination: destination.name });
              trackedObjects.set(destination.name, bytes);
            },
          };
        },
      }) as any);

      const duplicate = async (userId: string) => {
        const response = await fetch(`${context.baseUrl}/api/photos/${context.photoId}/duplicate`, {
          method: "POST",
          headers: { "x-test-identity": userId },
          signal: AbortSignal.timeout(15000),
        });
        return { status: response.status, body: await response.json() as any };
      };
      const waitForActivityWrites = async () => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        while (pendingActivityWrites.size > 0) {
          await Promise.allSettled([...pendingActivityWrites]);
        }
      };

      const editorDenied = await duplicate(editorId);
      assert.equal(editorDenied.status, 403);
      assert.deepEqual(editorDenied.body, { message: "This session is locked" });
      await waitForActivityWrites();
      assert.deepEqual(copyCalls, [], "a locked editor must not copy the tracked object");
      assert.deepEqual(roomEvents, [], "a locked editor denial must not broadcast");
      assert.deepEqual(activityCalls, [], "a locked editor denial must not create an activity event");
      assert.deepEqual(trackedObjects.size, 1, "a locked editor denial must not create another storage object");
      assert.equal((await db.select().from(databaseSchema.photos)
        .where(eq(databaseSchema.photos.sessionId, ownerSessionId))).length, 1,
      "a locked editor denial must not create a photo row");
      assert.deepEqual(await db.select().from(databaseSchema.activityLogs)
        .where(eq(databaseSchema.activityLogs.sessionId, ownerSessionId)), [],
      "a locked editor denial must not persist an activity row");

      const ownerDuplicated = await duplicate(context.userId);
      assert.equal(ownerDuplicated.status, 200, JSON.stringify(ownerDuplicated.body));
      assert.equal(ownerDuplicated.body.sessionId, ownerSessionId);
      assert.notEqual(ownerDuplicated.body.objectStorageKey, sourcePhoto.objectStorageKey,
        "the owner duplicate must receive its own storage key");
      assert.equal(copyCalls.length, 1, "the owner copies the tracked source exactly once");
      const ownerCopy = copyCalls.at(0) as StorageCopyCall | undefined;
      assert.ok(ownerCopy, "the owner duplicate must copy the tracked source");
      assert.equal(trackedObjects.get(ownerCopy.destination), "tracked source object");
      await waitForActivityWrites();
      assert.equal(activityCalls.length, 1, "the owner duplicate records an activity event");
      assert.ok(roomEvents.some((event: any) =>
        event.type === "sync" && event.entity === "photos" && event.sessionId === ownerSessionId));
      assert.ok(roomEvents.some((event: any) =>
        event.type === "activity" && event.action === "photo_duplicated"));
      const logs = await db.select().from(databaseSchema.activityLogs)
        .where(eq(databaseSchema.activityLogs.sessionId, ownerSessionId));
      assert.equal(logs.length, 1);
      assert.equal(logs[0]?.action, "photo_duplicated");
      assert.equal((await db.select().from(databaseSchema.photos)
        .where(eq(databaseSchema.photos.sessionId, ownerSessionId))).length, 2);
      const [stillLocked] = await db.select()
        .from(databaseSchema.countingSessions)
        .where(eq(databaseSchema.countingSessions.id, ownerSessionId));
      assert.equal(stillLocked?.isLocked, true, "the owner exception must not unlock the session");
    } finally {
      authStorage.getUserByClerkUserId = previousGetUserByClerkUserId;
      authStorage.getUser = previousGetUser;
      storage.createActivityLog = previousCreateActivityLog;
      if (testRoom && ownerSessionId !== undefined) {
        testRoom.delete(socket);
        if (!existingRoom && testRoom.size === 0) sessionRooms.delete(ownerSessionId);
      }
      await context.cleanup();
    }
  });

  test("resetting a session requires the session deletion capability", async () => {
    const resetPaths = [
      "/api/sessions/34/reset-to-photos",
      "/api/sessions/34/reset-to-photos/?source=dashboard",
      "/API/SESSIONS/34/RESET-TO-PHOTOS",
    ];

    for (const path of resetPaths) {
      capabilities = {
        ai_scanning: false,
        photo_management: false,
        session_create: true,
        session_delete: false,
      };
      const callsBeforeDeniedRequest = mutationCalls;
      const denied = await httpReq(baseUrl, "POST", path);
      assert.equal(denied.status, 403, `${path} must be denied when session deletion is disabled`);
      assert.deepEqual(denied.body, {
        message: "capability_denied",
        capability: "session_delete",
      });
      assert.equal(mutationCalls, callsBeforeDeniedRequest, "denied resets must not reach the route handler");

      capabilities.session_delete = true;
      const callsBeforeAllowedRequest = mutationCalls;
      const allowed = await httpReq(baseUrl, "POST", path);
      assert.equal(allowed.status, 200, `${path} must remain available when session deletion is enabled`);
      assert.equal(mutationCalls, callsBeforeAllowedRequest + 1);
    }
  });
});

describe("authenticated Poe route contracts", () => {
  function stubProvider(overrides: Partial<PoeProvider> = {}): PoeProvider {
    return {
      streamText: async () => ({
        model: "stub-text",
        retries: 0,
        usage: Promise.resolve({ promptTokens: 0, completionTokens: 0 }),
        stream: (async function* () { yield "stub response"; })(),
        abort: () => {},
      }),
      completeVision: async () => ({ model: "stub-vision", retries: 0, labels: ["stub"] }),
      ...overrides,
    };
  }

  async function withHelpRoute<T>(
    provider: PoeProvider,
    callback: (port: number) => Promise<T>,
    userId = "owner-user",
  ): Promise<T> {
    const app = express();
    app.use(express.json());
    app.post(
      "/api/help-chat",
      (req, _res, next) => {
        (req as typeof req & { user: { claims: { sub: string } } }).user = { claims: { sub: userId } };
        next();
      },
      helpChatRateLimiter,
      createHelpChatHandler(provider, "stub help prompt", undefined, async () => "Claude-Sonnet-4.6"),
    );
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    try {
      return await callback(port);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  test("does not invoke the provider through unauthenticated, pending, or viewer gates", async () => {
    let calls = 0;
    const provider = stubProvider({
      streamText: async () => {
        calls++;
        return {
          model: "stub-text",
          retries: 0,
          usage: Promise.resolve({ promptTokens: 0, completionTokens: 0 }),
          stream: (async function* () { yield "should not run"; })(),
          abort: () => {},
        };
      },
    });
    const app = express();
    app.use(
      clerkMiddleware({
        publishableKey: buildPublishableKey(CLERK_FRONTEND_API_HOST),
      }),
    );
    app.use(express.json());
    const handler = createHelpChatHandler(provider, "stub help prompt", undefined, async () => "Claude-Sonnet-4.6");
    app.post("/unauthenticated", isAuthenticated, handler);
    app.post(
      "/pending",
      (req, _res, next) => {
        (req as typeof req & { user: { claims: { sub: string } } }).user = {
          claims: { sub: "pending-poe-user" },
        };
        next();
      },
      isApproved,
      handler,
    );
    app.post(
      "/viewer",
      (_req, res, next) => {
        if (!canEdit("viewer")) return res.status(403).json({ message: "viewer cannot scan" });
        next();
      },
      handler,
    );
    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const originalGetUser = authStorage.getUser;
    authStorage.getUser = async (userId: string) =>
      userId === "pending-poe-user" ? ({ approved: false, rejected: false } as any) : undefined;
    try {
      const request = () => fetch(`http://127.0.0.1:${port}/pending`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "test" }] }),
      });
      const unauthenticated = await fetch(`http://127.0.0.1:${port}/unauthenticated`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "test" }] }),
      });
      const pending = await request();
      const viewer = await fetch(`http://127.0.0.1:${port}/viewer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "test" }] }),
      });
      await Promise.all([unauthenticated.text(), pending.text(), viewer.text()]);
      assert.equal(unauthenticated.status, 401);
      assert.equal(pending.status, 403);
      assert.equal(viewer.status, 403);
      assert.equal(calls, 0);
    } finally {
      authStorage.getUser = originalGetUser;
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test("streams the existing SSE wire format and terminates with done", async () => {
    let calls = 0;
    const provider = stubProvider({
      streamText: async () => {
        calls++;
        return {
          model: "stub-text",
          retries: 0,
          usage: Promise.resolve({ promptTokens: 1, completionTokens: 2 }),
          stream: (async function* () {
            yield "Hello";
            yield " world";
          })(),
          abort: () => {},
        };
      },
    });

    const body = await withHelpRoute(provider, async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/help-chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "How do I place pins?" }] }),
      });
      assert.equal(response.status, 200);
      return response.text();
    });

    assert.equal(calls, 1);
    assert.match(body, /data: \{"content":"Hello"\}\n\n/);
    assert.match(body, /data: \{"content":" world"\}\n\n/);
    assert.match(body, /data: \{"done":true\}\n\n/);
  });

  test("normalizes an upstream stream failure as an SSE error frame", async () => {
    const provider = stubProvider({
      streamText: async () => ({
        model: "stub-text",
        retries: 1,
        usage: Promise.resolve({ promptTokens: 1, completionTokens: 0 }),
        stream: (async function* () {
          yield "partial";
          throw new PoeProviderError("upstream", "private upstream detail", 502);
        })(),
        abort: () => {},
      }),
    });

    const body = await withHelpRoute(provider, async (port) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/help-chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: [{ role: "user", content: "What is Mobile Flow?" }] }),
      });
      assert.equal(response.status, 200);
      return response.text();
    });

    assert.match(body, /data: \{"content":"partial"\}\n\n/);
    assert.match(body, /data: \{"error":"Failed to get response"\}\n\n/);
    assert.doesNotMatch(body, /"done":true/);
    assert.doesNotMatch(body, /private upstream detail/);
  });

  test("does not invoke the provider for a rate-limited request", async () => {
    let calls = 0;
    const provider = stubProvider({
      streamText: async () => {
        calls++;
        return {
          model: "stub-text",
          retries: 0,
          usage: Promise.resolve({ promptTokens: 0, completionTokens: 0 }),
          stream: (async function* () { yield "ok"; })(),
          abort: () => {},
        };
      },
    });

    const statuses = await withHelpRoute(provider, async (port) => {
      const results: number[] = [];
      for (let i = 0; i < 21; i++) {
        const response = await fetch(`http://127.0.0.1:${port}/api/help-chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ messages: [{ role: "user", content: `Request ${i}` }] }),
        });
        results.push(response.status);
        await response.text();
      }
      return results;
    }, `rate-limit-${Date.now()}`);

    assert.equal(statuses.at(-1), 429);
    assert.equal(calls, 20);
  });

  test("aborts the provider and does not write a late frame after client disconnect", async () => {
    let abortCalled = false;
    let release!: () => void;
    const provider = stubProvider({
      streamText: async () => ({
        model: "stub-text",
        retries: 0,
        usage: Promise.resolve({ promptTokens: 0, completionTokens: 0 }),
        stream: (async function* () {
          yield "partial";
          await new Promise<void>((resolve) => { release = resolve; });
        })(),
        abort: () => {
          abortCalled = true;
          release?.();
        },
      }),
    });

    await withHelpRoute(provider, async (port) => {
      await new Promise<void>((resolve, reject) => {
        const request = http.request(
          {
            hostname: "127.0.0.1",
            port,
            path: "/api/help-chat",
            method: "POST",
            headers: { "Content-Type": "application/json" },
          },
          (response) => {
            response.once("data", () => request.destroy());
            response.once("close", () => resolve());
          },
        );
        request.once("error", (error) => {
          if ((error as NodeJS.ErrnoException).code !== "ECONNRESET") reject(error);
        });
        request.end(JSON.stringify({ messages: [{ role: "user", content: "Disconnect me" }] }));
      });
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    assert.equal(abortCalled, true);
  });

  test("rejects malformed scanner output before persistence and preserves pin order", () => {
    assert.throws(
      () => buildScanResultsForPins(
        [{ pinId: 11, pinLabel: "P011" }],
        [{ pinId: 11 }],
        [{ rawText: "not a string" }],
      ),
      (error: unknown) => error instanceof PoeProviderError && error.code === "validation",
    );

    assert.deepEqual(
      buildScanResultsForPins(
        [
          { pinId: 22, pinLabel: "P022" },
          { pinId: 11, pinLabel: "P011" },
          { pinId: 33, pinLabel: "P033" },
        ],
        [{ pinId: 11 }, { pinId: 33 }],
        ["first", ""],
      ),
      [
        { pinId: 22, pinLabel: "P022", rawText: null, readable: false },
        { pinId: 11, pinLabel: "P011", rawText: "first", readable: true },
        { pinId: 33, pinLabel: "P033", rawText: null, readable: false },
      ],
    );
  });
});

describe("Admin AI health route contract", () => {
  test("returns configured registry metadata with unknown availability and no Poe traffic", async () => {
    const originalFetch = globalThis.fetch;
    const originalPoeApiKey = process.env.POE_API_KEY_001;
    let upstreamRequests = 0;
    globalThis.fetch = async () => {
      upstreamRequests++;
      throw new Error("admin health must not make provider requests");
    };
    const runHealthCheck = async () => {
      let statusCode = 0;
      let body: unknown;
      const response = {
        setHeader: () => {},
        status(code: number) {
          statusCode = code;
          return this;
        },
        json(payload: unknown) {
          body = payload;
          return this;
        },
      } as any;
      await createAdminAiHealthHandler()({} as any, response, (() => {}) as any);
      return { statusCode, body };
    };
    const expectedModels = [
      {
        id: "Claude-Sonnet-4.6",
        label: "Claude-Sonnet-4.6",
        enabled: true,
        availability: "unknown",
        routes: { "help-chat": true, "label-scan": true, "session-scan": true, "auto-pin": true },
      },
      {
        id: "Gemini-3-Flash",
        label: "Gemini-3-Flash",
        enabled: true,
        availability: "unknown",
        routes: { "help-chat": true, "label-scan": true, "session-scan": true, "auto-pin": true },
      },
      {
        id: "GPT-4.1-mini",
        label: "GPT-4.1-mini",
        enabled: true,
        availability: "unknown",
        routes: { "help-chat": true, "label-scan": true, "session-scan": true, "auto-pin": true },
      },
      {
        id: "GPT-4.1",
        label: "GPT-4.1",
        enabled: true,
        availability: "unknown",
        routes: { "help-chat": true, "label-scan": true, "session-scan": true, "auto-pin": true },
      },
      {
        id: "Gemini-3.1-Pro",
        label: "Gemini 3.1 Pro",
        enabled: true,
        availability: "unknown",
        routes: { "help-chat": true, "label-scan": false, "session-scan": false, "auto-pin": false },
      },
      {
        id: "Claude-Sonnet-4.5",
        label: "Claude Sonnet 4.5",
        enabled: true,
        availability: "unknown",
        routes: { "help-chat": true, "label-scan": true, "session-scan": true, "auto-pin": true },
      },
    ];

    try {
      delete process.env.POE_API_KEY_001;
      const unconfigured = await runHealthCheck();
      assert.equal(unconfigured.statusCode, 0);
      assert.deepEqual(unconfigured.body, {
        configured: false,
        availability: "unknown",
        models: expectedModels,
      });

      process.env.POE_API_KEY_001 = "fake-poe-key";
      const configured = await runHealthCheck();
      assert.equal(configured.statusCode, 0);
      assert.deepEqual(configured.body, {
        configured: true,
        availability: "unknown",
        models: expectedModels,
      });

      assert.equal(upstreamRequests, 0);
    } finally {
      globalThis.fetch = originalFetch;
      if (originalPoeApiKey === undefined) delete process.env.POE_API_KEY_001;
      else process.env.POE_API_KEY_001 = originalPoeApiKey;
    }
  });
});

describe("Admin AI model selection authorization, persistence, and dispatch", () => {
  test("R1 non-admin requests to GET/PATCH /api/admin/ai-models are denied and routes mount adminOnly", async () => {
    const source = readFileSync("server/routes/admin.ts", "utf8");
    assert.match(source, /app\.get\("\/api\/admin\/ai-models",\s*isAuthenticated,\s*adminOnly,/);
    assert.match(source, /app\.patch\("\/api\/admin\/ai-models",\s*isAuthenticated,\s*adminOnly,/);

    const { adminOnly } = await import("../replit_integrations/auth/routes.js");
    const app = express();
    app.use(express.json());
    let storeReads = 0;
    let storeWrites = 0;
    const mockStore = {
      getAiModelSettings: async () => {
        storeReads++;
        return { scanModelId: "Claude-Sonnet-4.6", helpChatModelId: "Claude-Sonnet-4.6", updatedBy: null, updatedAt: null };
      },
      upsertAiModelSettings: async () => {
        storeWrites++;
        throw new Error("non-admin must never write");
      },
    };
    app.use((req: any, _res, next) => {
      req.user = { claims: { sub: "regular-user", role: "User" }, dbRole: "User" };
      req.dbUser = { id: "regular-user", role: "User", approved: true };
      next();
    });
    app.get("/api/admin/ai-models", adminOnly, createAdminAiModelsGetHandler(mockStore as any));
    app.patch("/api/admin/ai-models", adminOnly, createAdminAiModelsPatchHandler(mockStore as any));

    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const port = (server.address() as import("node:net").AddressInfo).port;
    try {
      const getRes = await fetch(`http://127.0.0.1:${port}/api/admin/ai-models`);
      assert.equal(getRes.status, 403);
      await getRes.arrayBuffer();

      const patchRes = await fetch(`http://127.0.0.1:${port}/api/admin/ai-models`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scanModelId: "GPT-4.1" }),
      });
      assert.equal(patchRes.status, 403);
      await patchRes.arrayBuffer();

      assert.equal(storeReads, 0);
      assert.equal(storeWrites, 0);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });

  test("R2 & R3 rejects invalid/incompatible model selections and persists valid Scan and Help Chat models in Postgres", { timeout: 30000 }, async (t) => {
    const schema = `ai_models_${randomUUID().replaceAll("-", "")}`;
    const setup = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 5000,
      options: "-c statement_timeout=10000 -c lock_timeout=8000",
    });
    let isolatedPool: pg.Pool | undefined;
    const originalFetch = globalThis.fetch;
    let poeRequests = 0;

    t.after(async () => {
      globalThis.fetch = originalFetch;
      t.mock.restoreAll();
      try {
        await isolatedPool?.end();
      } finally {
        try {
          await setup.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        } finally {
          await setup.end();
        }
      }
    });

    await setup.query(`CREATE SCHEMA "${schema}"`);
    await setup.query(`
      CREATE TABLE "${schema}".ai_model_settings (
        id integer PRIMARY KEY NOT NULL,
        scan_model_id text NOT NULL,
        help_chat_model_id text NOT NULL,
        updated_by varchar,
        updated_at timestamp NOT NULL DEFAULT now(),
        CONSTRAINT ai_model_settings_singleton_check CHECK (id = 1)
      )
    `);
    isolatedPool = new pg.Pool({
      connectionString: process.env.DATABASE_URL,
      connectionTimeoutMillis: 5000,
      options: `-c search_path=${schema} -c timezone=UTC -c statement_timeout=10000 -c lock_timeout=8000`,
    });
    const isolatedDb = drizzle(isolatedPool, { schema: databaseSchema });
    t.mock.method(db, "select", isolatedDb.select.bind(isolatedDb));
    t.mock.method(db, "insert", isolatedDb.insert.bind(isolatedDb));

    globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("api.poe.com")) {
        poeRequests++;
        throw new Error("admin settings must never call Poe");
      }
      return originalFetch(input, init);
    };

    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => {
      req.user = { claims: { sub: "admin-1", role: "Admin" } };
      next();
    });
    app.get("/api/admin/ai-models", createAdminAiModelsGetHandler(storage));
    app.patch("/api/admin/ai-models", createAdminAiModelsPatchHandler(storage));

    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const port = (server.address() as import("node:net").AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;
    try {
      const initial = await (await fetch(`${base}/api/admin/ai-models`)).json() as any;
      assert.equal(initial.scanModelId, "Claude-Sonnet-4.6");
      assert.equal(initial.helpChatModelId, "Claude-Sonnet-4.6");
      assert.equal(initial.features.scan.models.length, 5);
      assert.equal(initial.features.helpChat.models.length, 5);
      assert.equal(
        initial.features.scan.models.find((m: any) => m.id === "Gemini-3.1-Pro").supported,
        false,
      );
      assert.equal(
        initial.features.helpChat.models.find((m: any) => m.id === "Gemini-3.1-Pro").supported,
        true,
      );

      // Incompatible model for Scan must be rejected before persistence or Poe transport.
      const incompatibleScan = await fetch(`${base}/api/admin/ai-models`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scanModelId: "Gemini-3.1-Pro" }),
      });
      assert.equal(incompatibleScan.status, 400);
      await incompatibleScan.arrayBuffer();

      // Unknown model must be rejected.
      const unknownModel = await fetch(`${base}/api/admin/ai-models`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ helpChatModelId: "unapproved-model" }),
      });
      assert.equal(unknownModel.status, 400);
      await unknownModel.arrayBuffer();

      // Valid separate selections persist and survive a fresh read.
      const saveRes = await fetch(`${base}/api/admin/ai-models`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scanModelId: "GPT-4.1", helpChatModelId: "Gemini-3.1-Pro" }),
      });
      assert.equal(saveRes.status, 200);
      const saved = await saveRes.json() as any;
      assert.equal(saved.scanModelId, "GPT-4.1");
      assert.equal(saved.helpChatModelId, "Gemini-3.1-Pro");

      const reloaded = await (await fetch(`${base}/api/admin/ai-models`)).json() as any;
      assert.equal(reloaded.scanModelId, "GPT-4.1");
      assert.equal(reloaded.helpChatModelId, "Gemini-3.1-Pro");
      assert.equal(poeRequests, 0);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });

  test("R1 & R3 both Scan routes and Help Chat dispatch persisted admin models and ignore client overrides", async () => {
    const source = readFileSync("server/routes/scanner.ts", "utf8");
    const photoScanStart = source.indexOf('app.post("/api/photos/:photoId/analyze-labels"');
    const sessionScanStart = source.indexOf('app.post("/api/sessions/:sessionId/analyze-labels"');
    assert.ok(photoScanStart > 0 && sessionScanStart > photoScanStart);

    const photoScanBlock = source.slice(photoScanStart, sessionScanStart);
    const sessionScanBlock = source.slice(sessionScanStart, sessionScanStart + 4000);
    for (const [label, block, useCase] of [
      ["photo scan", photoScanBlock, "label-scan"],
      ["session scan", sessionScanBlock, "session-scan"],
    ] as const) {
      assert.match(block, /storage\.getAiModelSettings\(\)/, `${label} must read persisted settings`);
      assert.match(
        block,
        new RegExp(`selectPoeModel\\("vision-json",\\s*"${useCase}",\\s*scanModelId\\)`),
        `${label} must validate persisted model before dispatch`,
      );
      assert.match(block, /modelId:\s*scanModelId/, `${label} must pass persisted scanModelId to completeVision`);
      assert.doesNotMatch(block, /req\.body\.model/, `${label} must never trust client model override`);
    }

    // Exercise Help Chat handler with a tampered client model and verify Replit fallback stays intact.
    const app = express();
    app.use(express.json());
    const dispatchedModels: Array<string | undefined> = [];
    let fallbackCalls = 0;
    const provider: PoeProvider = {
      streamText: async ({ modelId }) => {
        dispatchedModels.push(modelId);
        return {
          model: modelId ?? "Claude-Sonnet-4.6",
          retries: 0,
          usage: Promise.resolve({ promptTokens: 0, completionTokens: 0 }),
          stream: (async function* () {
            throw new PoeProviderError("quota", "quota", 503, false, 0, true);
          })(),
          abort: () => {},
        };
      },
      completeVision: async () => ({ model: "GPT-4.1", retries: 0, labels: [] }),
    };
    const fallbackProvider = {
      streamText: async ({ model }: { model: string }) => {
        fallbackCalls++;
        return {
          model,
          abort: () => {},
          stream: (async function* () { yield "replit fallback reply"; })(),
        };
      },
    };
    app.post(
      "/api/help-chat",
      (req: any, _res, next) => {
        req.user = { claims: { sub: "non-admin-user" } };
        next();
      },
      createHelpChatHandler(provider, "help prompt", fallbackProvider as any, async () => "Gemini-3-Flash"),
    );

    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const port = (server.address() as import("node:net").AddressInfo).port;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/help-chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "GPT-4.1",
          messages: [{ role: "user", content: "How do I export a report?" }],
        }),
      });
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.match(text, /replit fallback reply/);
      assert.deepEqual(dispatchedModels, ["Gemini-3-Flash"]);
      assert.equal(fallbackCalls, 1);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    }
  });
});

test("mounted admin cleanup and diagnostics routes deny non-owners before effects and preserve owner contracts", {
  timeout: 30_000,
}, async (t) => {
  const effects = new Set<string>();
  const crash = { timestamp: "2026-12-12T00:00:00.000Z", type: "uncaughtException", fatal: false, message: "fixture" };
  const controller = new AbortController();
  const pdfJobId = `admin-route-${randomUUID()}`;
  const localPdfJob = {
    id: pdfJobId, userId: "admin-fixture", sessionId: 1, createdAt: Date.now(),
    done: 0, total: 0, complete: false, controller,
  };
  pdfJobs.set(pdfJobId, localPdfJob);
  t.after(() => { pdfJobs.delete(pdfJobId); });

  t.mock.method(storage, "getAllKnownStorageKeys", async () => {
    effects.add("known-storage-keys");
    return new Set<string>();
  });
  t.mock.method(storage, "getAllPhotosPaginated", async () => {
    effects.add("photos-page");
    return { photos: [], total: 0 };
  });
  t.mock.method(storage, "getPhoto", async () => {
    effects.add("get-photo");
    return { id: 1, objectStorageKey: "/uploads/admin-route-fixture.png" } as any;
  });
  t.mock.method(storage, "deletePhoto", async () => {
    effects.add("delete-photo");
  });
  t.mock.method(storage, "clearStalledIntentsForUser", async () => {
    effects.add("clear-stalled-intents");
    return 2;
  });
  t.mock.method(authStorage, "getAllUsers", async () => {
    effects.add("all-users");
    return [];
  });
  t.mock.method(objectStorageClient, "bucket", () => ({
    getFiles: async () => {
      effects.add("list-storage-files");
      return [[], {}];
    },
    file: () => ({
      exists: async () => {
        effects.add("check-storage-object");
        return [false];
      },
    }),
  }) as any);
  t.mock.method(db, "execute", async () => {
    effects.add("database-query");
    return { rows: [{ count: 0 }], rowCount: 3 } as any;
  });
  t.mock.method(taskTracker, "crashHistory", () => {
    effects.add("read-crashes");
    return [crash];
  });
  t.mock.method(taskTracker, "clearCrashHistory", () => {
    effects.add("clear-crashes");
  });
  t.mock.method(fsPromises, "writeFile", async () => {
    effects.add("write-crash-log");
  });
  t.mock.method(pdfJobRepository, "metadataForAdmin", async () => {
    effects.add("list-pdf-jobs");
    return [{
      id: "persisted-pdf-fixture", state: "queued",
      created_at: new Date(Date.now() - 1_000), completed_at: null,
    }] as any;
  });
  t.mock.method(pdfJobRepository, "cancel", async () => {
    effects.add("cancel-pdf-job");
    return true;
  });

  const app = express();
  app.use(express.json());
  app.use((_req: any, _res, next) => next());
  registerAdminRoutes(app, {
    purgeOrphanedUploads: async () => { effects.add("purge-orphaned-uploads"); },
    privateDir: "/private",
    bucketName: "fixture-bucket",
    uploadsDir: "/tmp/admin-route-fixture",
    toStorageObjectName: (key) => key.replace(/^\/+/, ""),
  });

  // The real Clerk middleware is intentionally replaced only for the test transport.
  // Each real registered route and its owner check remains mounted and executes.
  for (const layer of app.router.stack as any[]) {
    if (!layer.route) continue;
    const authLayer = layer.route.stack[0];
    authLayer.handle = (req: any, _res: any, next: (error?: unknown) => void) => {
      req.user = {
        claims: { sub: "admin-route-fixture" },
        role: currentRole,
      };
      next();
    };
  }

  let currentRole = "User";
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
  const request = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`${base}${path}`, {
      method,
      ...(body === undefined ? {} : {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    });
    return { status: response.status, body: await response.json() };
  };
  const deniedRoutes: Array<[string, string, unknown?, string?]> = [
    ["POST", "/api/admin/purge-orphaned-uploads", undefined, "Admin only"],
    ["POST", "/api/admin/sweep-legacy-orphans", {}, "Admin only"],
    ["GET", "/api/admin/orphaned-photo-rows", undefined, "Admin only"],
    ["DELETE", "/api/admin/orphaned-photo-rows", { photoIds: [1] }, "Admin only"],
    ["GET", "/api/admin/crashes", undefined, "Admin only"],
    ["DELETE", "/api/admin/crashes", undefined, "Admin only"],
    ["DELETE", "/api/admin/stalled-intents/non-owner-target", undefined, "Forbidden"],
    ["GET", "/api/admin/integrity-checks", undefined, "Forbidden"],
    ["POST", "/api/admin/integrity-fix/stale_upload_intents", undefined, "Forbidden"],
    ["GET", "/api/admin/pdf-jobs", undefined, "Forbidden"],
    ["DELETE", `/api/admin/pdf-jobs/${pdfJobId}`, undefined, "Forbidden"],
  ];

  try {
    for (const [method, path, body, message] of deniedRoutes) {
      assert.deepEqual(
        await request(method, path, body),
        { status: 403, body: { message } },
        `${method} ${path} must preserve its forbidden response`,
      );
    }
    assert.equal(effects.size, 0, "non-owner requests must stop before every cleanup, read, and mutation");
    assert.equal(pdfJobs.get(pdfJobId), localPdfJob, "non-owners cannot remove a local PDF job");
    assert.equal(controller.signal.aborted, false, "non-owners cannot abort a PDF job");

    currentRole = "Admin";
    assert.deepEqual(await request("POST", "/api/admin/purge-orphaned-uploads"), {
      status: 200, body: { message: "Orphan upload purge triggered" },
    });
    assert.deepEqual(await request("POST", "/api/admin/sweep-legacy-orphans", {}), {
      status: 200,
      body: { scanned: 0, deleted: 0, skipped: 0, errors: 0, nextPageToken: null, minAgeDays: 7 },
    });
    assert.deepEqual(await request("GET", "/api/admin/orphaned-photo-rows"), {
      status: 200, body: { scanned: 0, orphans: [], storageCheckErrors: 0, total: 0, nextOffset: null },
    });
    assert.deepEqual(await request("DELETE", "/api/admin/orphaned-photo-rows", { photoIds: [1] }), {
      status: 200, body: { deleted: 1, notFound: 0, errors: 0 },
    });
    const crashHistory = await request("GET", "/api/admin/crashes");
    assert.equal(crashHistory.status, 200);
    assert.equal(crashHistory.body.count, 1);
    assert.deepEqual(crashHistory.body.crashes, [crash]);
    assert.deepEqual(Object.keys(crashHistory.body.pinRetryStats).sort(), [
      "buckets", "commitRetries", "draftRetries", "since", "total",
    ]);
    assert.deepEqual(await request("DELETE", "/api/admin/crashes"), {
      status: 200, body: { cleared: true },
    });
    assert.deepEqual(await request("DELETE", "/api/admin/stalled-intents/target-user"), {
      status: 200, body: { cleared: 2 },
    });

    const checks = await request("GET", "/api/admin/integrity-checks");
    assert.equal(checks.status, 200);
    assert.equal(checks.body.checks.length, 6);
    assert.deepEqual(await request("POST", "/api/admin/integrity-fix/stale_upload_intents"), {
      status: 200, body: { fixed: 3 },
    });

    const pdfListing = await request("GET", "/api/admin/pdf-jobs");
    assert.equal(pdfListing.status, 200);
    assert.deepEqual(pdfListing.body.jobs.map((job: any) => ({
      id: job.id, complete: job.complete, completedAt: job.completedAt,
    })), [{ id: "persisted-pdf-fixture", complete: false, completedAt: undefined }]);
    assert.equal(pdfListing.body.activeCount, 1);
    assert.equal(pdfListing.body.completedCount, 0);
    assert.deepEqual(await request("DELETE", `/api/admin/pdf-jobs/${pdfJobId}`), {
      status: 200, body: { ok: true, jobId: pdfJobId },
    });
    assert.equal(controller.signal.aborted, true, "an Admin cancellation still aborts its local job");

    for (const effect of [
      "purge-orphaned-uploads", "known-storage-keys", "all-users", "list-storage-files",
      "photos-page", "get-photo", "check-storage-object", "delete-photo",
      "read-crashes", "clear-crashes", "write-crash-log",
      "clear-stalled-intents", "database-query", "list-pdf-jobs", "cancel-pdf-job",
    ]) {
      assert.ok(effects.has(effect), `owner route should perform ${effect}`);
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => error ? reject(error) : resolve()),
    );
  }
});

// ---------------------------------------------------------------------------
// Real-server integration tests — hit the actual registerRoutes() handlers
// running on the dev server at localhost:5000 to verify end-to-end that the
// Zod body guards are wired into the real routes (not just the schemas).
// These tests authenticate via the __test__ endpoint, create real DB entities,
// send malformed PATCH requests, and verify 400 is returned before any crash.
// Skipped gracefully when the dev server is not reachable.
// ---------------------------------------------------------------------------

const DEV_SERVER = "http://localhost:5000";

async function devServerReachable(): Promise<boolean> {
  return new Promise((resolve) => {
    const req = http.request(
      { hostname: "localhost", port: 5000, path: "/api/healthz", method: "GET" },
      (res) => { resolve(res.statusCode === 200); }
    );
    req.on("error", () => resolve(false));
    req.setTimeout(2000, () => { req.destroy(); resolve(false); });
    req.end();
  });
}

async function devReq(
  method: string,
  path: string,
  opts: { body?: unknown; contentType?: string; cookie?: string } = {}
): Promise<{ status: number; body: any; cookie?: string }> {
  const raw = opts.body !== undefined ? JSON.stringify(opts.body) : undefined;
  const headers: Record<string, string> = {};
  if (raw !== undefined) {
    headers["Content-Type"] = opts.contentType ?? "application/json";
    headers["Content-Length"] = String(Buffer.byteLength(raw));
  }
  if (opts.cookie) headers["Cookie"] = opts.cookie;

  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: "localhost", port: 5000, path, method, headers },
      (res) => {
        let data = "";
        res.on("data", (c) => { data += c; });
        res.on("end", () => {
          let parsed: any;
          try { parsed = JSON.parse(data); } catch { parsed = data; }
          const setCookie = res.headers["set-cookie"]?.[0]?.split("\n")[0];
          resolve({ status: res.statusCode ?? 0, body: parsed, cookie: setCookie });
        });
      }
    );
    req.on("error", reject);
    if (raw !== undefined) req.write(raw);
    req.end();
  });
}
