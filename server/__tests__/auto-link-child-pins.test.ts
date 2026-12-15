import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";
import http from "node:http";
import { eq } from "drizzle-orm";
import { WebSocket } from "ws";
import sharp from "sharp";
import { Readable } from "node:stream";
import { createChildPinVisionConfirm, CHILD_PIN_VISION_LIMITS } from "../lib/childPinVisionConfirm";
import { getPoeProvider, type PoeProvider } from "../providers/poe";
import { registerScannerRoutes } from "../routes/scanner";
import { objectStorageClient } from "../replit_integrations/object_storage";
import { createIsolatedTestSchema, type IsolatedTestSchema } from "./helpers/isolated-test-schema";

import { db } from "../db.js";
import { storage } from "../storage.js";
import { registerEntryPinRoutes } from "../routes/entries-pins.js";
import { registerProfileStorageSettingsRoutes } from "../routes/account-settings.js";
import { sessionRooms } from "../routes/realtime.js";
import {
  countingSessions,
  entries,
  photos,
  pins,
  scanResults,
  users,
  userSettings,
} from "@shared/schema";
import {
  AUTO_LINK_CONFIDENCE_THRESHOLD,
  evaluateChildPinMatch,
  type PinCandidateInput,
} from "../lib/childPinAutoLinker.js";

function makeCandidate(
  overrides: Partial<PinCandidateInput["pin"]> & { id: number; photoId: number },
  rawText?: string | null,
  readable = true,
): PinCandidateInput {
  return {
    pin: {
      id: overrides.id,
      photoId: overrides.photoId,
      entryId: overrides.entryId ?? null,
      parentPinId: overrides.parentPinId ?? null,
      label: overrides.label ?? String(overrides.id).padStart(3, "0"),
      wireDetails: overrides.wireDetails ?? null,
      vendorCode: overrides.vendorCode ?? null,
      footage: overrides.footage ?? null,
      reelCount: overrides.reelCount ?? 1,
    },
    scanResult: rawText !== undefined ? { rawText, readable } : null,
  };
}

describe("childPinAutoLinker — confidence scoring and safety gates", () => {
  test("matches an unambiguous high-confidence catalog pin with clear margin over runner-up", async () => {
    const child = makeCandidate({ id: 201, photoId: 20, label: "001" }, "THHN12BK500");
    const parents = [
      makeCandidate({ id: 101, photoId: 10, label: "001", wireDetails: "THHN12BK500", vendorCode: "COP", footage: 500 }),
      makeCandidate({ id: 102, photoId: 10, label: "002", wireDetails: "THHN10RD500", vendorCode: "COP", footage: 500 }),
    ];

    const decision = await evaluateChildPinMatch(child, parents);
    assert.equal(decision.status, "matched");
    if (decision.status === "matched") {
      assert.equal(decision.parentPinId, 101);
      assert.ok(decision.score >= AUTO_LINK_CONFIDENCE_THRESHOLD);
      assert.equal(decision.runnerUpScore, 0);
      assert.equal(decision.matchedBy, "catalog");
    }
  });

  test("refuses to auto-link when multiple parent pins share the same wire type (ambiguous tie)", async () => {
    const child = makeCandidate({ id: 202, photoId: 20, label: "002" }, "THHN12BK500");
    const parents = [
      makeCandidate({ id: 103, photoId: 10, label: "003", wireDetails: "THHN12BK500", vendorCode: "COP", footage: 500 }),
      makeCandidate({ id: 104, photoId: 10, label: "004", wireDetails: "THHN12BK500", vendorCode: "COP", footage: 500 }),
    ];

    const decision = await evaluateChildPinMatch(child, parents);
    assert.equal(decision.status, "skipped");
    if (decision.status === "skipped") {
      assert.equal(decision.reason, "ambiguous");
      assert.ok(decision.topScore !== null && decision.runnerUpScore !== null);
      assert.equal(decision.topScore, decision.runnerUpScore);
    }
  });

  test("skips pins with low-confidence or unreadable scan text", async () => {
    const unreadable = makeCandidate({ id: 203, photoId: 20, label: "003" }, "THHN12BK500", false);
    const parents = [
      makeCandidate({ id: 105, photoId: 10, label: "005", wireDetails: "THHN12BK500" }),
    ];

    const noSignal = await evaluateChildPinMatch(unreadable, parents);
    assert.equal(noSignal.status, "skipped");
    if (noSignal.status === "skipped") {
      assert.equal(noSignal.reason, "no_signal");
    }

    const partial = makeCandidate({ id: 204, photoId: 20, label: "004" }, "ZZZ-UNKNOWN-PARTIAL");
    const lowConf = await evaluateChildPinMatch(partial, parents);
    assert.equal(lowConf.status, "skipped");
    if (lowConf.status === "skipped") {
      assert.equal(lowConf.reason, "low_confidence");
    }
  });

  test("preserves already-linked child pins without re-evaluating them", async () => {
    const alreadyLinked = makeCandidate(
      { id: 205, photoId: 20, label: "005", parentPinId: 101 },
      "THHN10RD500",
    );
    const parents = [
      makeCandidate({ id: 101, photoId: 10, label: "001", wireDetails: "THHN12BK500" }),
      makeCandidate({ id: 102, photoId: 10, label: "002", wireDetails: "THHN10RD500" }),
    ];

    const decision = await evaluateChildPinMatch(alreadyLinked, parents);
    assert.equal(decision.status, "skipped");
    if (decision.status === "skipped") {
      assert.equal(decision.reason, "already_linked");
    }
  });

  test("refuses to auto-link when child and parent pins have conflicting committed entries", async () => {
    const child = makeCandidate(
      { id: 206, photoId: 20, label: "006", entryId: 500, wireDetails: "THHN12BK500" },
      "THHN12BK500",
    );
    const parents = [
      makeCandidate({ id: 106, photoId: 10, label: "006", entryId: 600, wireDetails: "THHN12BK500" }),
    ];

    const decision = await evaluateChildPinMatch(child, parents);
    assert.equal(decision.status, "skipped");
    if (decision.status === "skipped") {
      assert.equal(decision.reason, "conflicting_entries");
    }
  });

  test("supports optional vision confirmation for borderline matches", async () => {
    const child = makeCandidate({ id: 207, photoId: 20, label: "007" }, "CUSTOM REEL ALPHA 500FT");
    const parents = [
      makeCandidate({ id: 107, photoId: 10, label: "007" }, "CUSTOM REEL ALPHA 500FT LOT8"),
    ];

    // Without vision confirmation, token overlap alone (0.76) stays below the 0.80 threshold.
    const withoutVision = await evaluateChildPinMatch(child, parents);
    assert.equal(withoutVision.status, "skipped");
    if (withoutVision.status === "skipped") {
      assert.equal(withoutVision.reason, "low_confidence");
    }

    // With strong vision confirmation (0.98), blended score crosses 0.80 cleanly.
    const withVision = await evaluateChildPinMatch(child, parents, {
      visionConfirm: async () => 0.98,
    });
    assert.equal(withVision.status, "matched");
    if (withVision.status === "matched") {
      assert.equal(withVision.parentPinId, 107);
      assert.ok(withVision.score >= AUTO_LINK_CONFIDENCE_THRESHOLD);
    }
  });

  test("rejects mismatches, preserves equal visual ties and falls back on provider errors", async () => {
    const child = makeCandidate({ id: 207, photoId: 20 }, "CUSTOM REEL ALPHA 500FT");
    const parent = makeCandidate({ id: 107, photoId: 10 }, "CUSTOM REEL ALPHA 500FT LOT8");
    const baseline = await evaluateChildPinMatch(child, [parent]);
    const mismatch = await evaluateChildPinMatch(child, [parent], { visionConfirm: async () => 0 });
    assert.equal(mismatch.status, "skipped");
    if (mismatch.status === "skipped") assert.ok(mismatch.topScore! < 0.76);
    for (const invalid of [null, NaN, Infinity, -1, 2]) {
      assert.deepEqual(await evaluateChildPinMatch(child, [parent], {
        visionConfirm: async () => invalid,
      }), baseline);
    }
    assert.deepEqual(await evaluateChildPinMatch(child, [parent], {
      visionConfirm: async () => { throw new Error("offline"); },
    }), baseline);
    const parents = [parent, makeCandidate({ id: 108, photoId: 10 }, "CUSTOM REEL ALPHA 500FT LOT8")];
    const tied = await evaluateChildPinMatch(child, parents, { visionConfirm: async () => 0.99 });
    assert.equal(tied.status, "skipped");
    if (tied.status === "skipped") assert.equal(tied.reason, "ambiguous");
  });

  test("incomplete close-race confirmation cannot let an unconfirmed rival win", async () => {
    const child = makeCandidate({ id: 209, photoId: 20 }, "THHN12BK500");
    const parents = [101, 102].map((id) => makeCandidate({ id, photoId: 10, wireDetails: "THHN12BK500" }));
    const baseline = await evaluateChildPinMatch(child, parents);
    for (const fail of ["null", "throw"]) {
      let calls = 0;
      assert.deepEqual(await evaluateChildPinMatch(child, parents, {
        visionConfirm: async () => {
          if (++calls === 1) return 0;
          if (fail === "throw") throw new Error("quota");
          return null;
        },
      }), baseline);
    }
    const resolved = await evaluateChildPinMatch(child, parents, {
      visionConfirm: async ({ parentPin }) => parentPin.id === 101 ? 1 : 0,
    });
    assert.equal(resolved.status, "matched");
    if (resolved.status === "matched") assert.equal(resolved.parentPinId, 101);
  });

  test("three-way high-confidence ties stay ambiguous and never promote an unconfirmed third parent", async () => {
    const child = makeCandidate({ id: 210, photoId: 20 }, "THHN12BK500");
    const parents = [101, 102, 103].map((id) =>
      makeCandidate({ id, photoId: 10, wireDetails: "THHN12BK500", vendorCode: "COP", footage: 500 }),
    );
    for (const score of [0, 0.5]) {
      let visionCalls = 0;
      const decision = await evaluateChildPinMatch(child, parents, {
        visionConfirm: async () => {
          visionCalls++;
          return score;
        },
      });
      assert.equal(decision.status, "skipped");
      if (decision.status === "skipped") assert.equal(decision.reason, "ambiguous");
      assert.equal(visionCalls, 0, "3+-way tie must skip 2-way vision confirmation");
    }
  });

  test("bounded adapter boosts a borderline match using ordered crops and persisted model", async () => {
    const child = makeCandidate({ id: 207, photoId: 20 }, "CUSTOM REEL ALPHA 500FT");
    const parent = makeCandidate({ id: 107, photoId: 10 }, "CUSTOM REEL ALPHA 500FT LOT8");
    let calls = 0;
    const provider = {
      compareVision: async (args) => {
        calls++;
        assert.equal(args.modelId, "Claude-Sonnet-4.6");
        assert.equal(args.maxTokens, 128);
        assert.equal(args.timeoutMs, 8000);
        assert.equal(args.userId, "actor");
        const images = args.messages[0].content.filter((item) => item.type === "image_url");
        assert.deepEqual(images.map((item) => item.image_url.url), [
          "data:image/jpeg;base64,Y2hpbGQ=", "data:image/jpeg;base64,cGFyZW50",
        ]);
        return { model: args.modelId!, retries: 0, matchScore: 0.98 };
      },
    } satisfies Pick<PoeProvider, "compareVision">;
    const visionConfirm = createChildPinVisionConfirm({
      modelId: "Claude-Sonnet-4.6", useCase: "label-scan", userId: "actor",
      provider: provider as PoeProvider,
      prepareCrops: async () => ["Y2hpbGQ=", "cGFyZW50"],
    });
    assert.equal((await evaluateChildPinMatch(child, [parent], { visionConfirm })).status, "matched");
    assert.equal(calls, 1);
    // High-confidence matches do not consume optional inference.
    await evaluateChildPinMatch(child, [child], { visionConfirm });
    assert.equal(calls, 1);
  });

  test("adapter limits comparisons, expired budgets, missing crops and repeated provider failures", async () => {
    const input = {
      childPin: makeCandidate({ id: 1, photoId: 1 }).pin,
      parentPin: makeCandidate({ id: 2, photoId: 2 }).pin,
      childRawText: null, parentRawText: null, baseScore: 0.76,
    };
    let calls = 0;
    let reads = 0;
    let clock = 0;
    let fail = false;
    const options = {
      modelId: "Claude-Sonnet-4.6", useCase: "session-scan" as const, userId: "actor",
      now: () => clock,
      prepareCrops: async (): Promise<[string, string]> => { reads++; return ["YQ==", "Yg=="]; },
      provider: { compareVision: async () => {
        calls++;
        if (fail) throw new Error("rate limited");
        return { model: "Claude-Sonnet-4.6", retries: 0, matchScore: 0.98 };
      } } as unknown as PoeProvider,
    };
    const confirm = createChildPinVisionConfirm(options);
    for (let i = 0; i < 8; i++) await confirm(input);
    assert.equal(calls, CHILD_PIN_VISION_LIMITS.comparisons);
    assert.equal(reads, calls);
    const expires = createChildPinVisionConfirm(options);
    await expires(input);
    clock += CHILD_PIN_VISION_LIMITS.deadlineMs;
    const before = calls;
    assert.equal(await expires(input), null);
    assert.equal(calls, before);
    fail = true;
    const failed = createChildPinVisionConfirm(options);
    assert.equal(await failed(input), null);
    assert.equal(await failed(input), null);
    assert.equal(calls, before + 1);
    const missing = createChildPinVisionConfirm({ ...options, prepareCrops: async () => null });
    assert.equal(await missing(input), null);
    const unknown = createChildPinVisionConfirm({ ...options, modelId: "unknown" });
    const readsBefore = reads;
    assert.equal(await unknown(input), null);
    assert.equal(reads, readsBefore);
    assert.equal(calls, before + 1);
  });

  test("adapter aborts timed-out comparison and ignores late success", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let signal: AbortSignal | undefined;
    let finish!: (value: { model: string; retries: number; matchScore: number }) => void;
    const confirm = createChildPinVisionConfirm({
      modelId: "Claude-Sonnet-4.6", useCase: "label-scan", userId: "actor",
      prepareCrops: async () => ["YQ==", "Yg=="],
      provider: { compareVision: async (args: { signal: AbortSignal }) => {
        signal = args.signal;
        return new Promise((resolve) => { finish = resolve; });
      } } as unknown as PoeProvider,
    });
    const input = {
      childPin: makeCandidate({ id: 1, photoId: 1 }).pin,
      parentPin: makeCandidate({ id: 2, photoId: 2 }).pin,
      childRawText: null, parentRawText: null, baseScore: 0.76,
    };
    const pending = confirm(input);
    await Promise.resolve();
    assert.ok(signal);
    t.mock.timers.tick(CHILD_PIN_VISION_LIMITS.comparisonTimeoutMs);
    assert.equal(await pending, null);
    assert.equal(signal.aborted, true);
    finish({ model: "Claude-Sonnet-4.6", retries: 0, matchScore: 1 });
    assert.equal(await confirm(input), null);

    // Async rejection after abort must not produce an unhandledRejection event.
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    try {
      let rejectLate!: (reason: Error) => void;
      const rejectingConfirm = createChildPinVisionConfirm({
        modelId: "Claude-Sonnet-4.6", useCase: "label-scan", userId: "actor",
        prepareCrops: async () => ["YQ==", "Yg=="],
        provider: { compareVision: async () => new Promise((_resolve, reject) => { rejectLate = reject; }) } as unknown as PoeProvider,
      });
      const pendingReject = rejectingConfirm(input);
      await Promise.resolve();
      t.mock.timers.tick(CHILD_PIN_VISION_LIMITS.comparisonTimeoutMs);
      assert.equal(await pendingReject, null);
      rejectLate(new Error("aborted after timeout"));
      await Promise.resolve();
      await Promise.resolve();
      assert.deepEqual(unhandled, []);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});

describe("Auto-link child pins API, settings persistence, and collaborator sync", () => {
  const userId = `auto-link-test-${randomUUID()}`;
  let server: http.Server;
  let baseUrl: string;
  let sessionId: number;
  let parentPhotoId: number;
  let childPhotoId: number;
  let unrelatedPhotoId: number;
  let isolated: IsolatedTestSchema | undefined;

  async function req(method: string, path: string, body?: unknown) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: body !== undefined ? { "Content-Type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let json: any = null;
    try { json = text ? JSON.parse(text) : null; } catch {}
    return { status: res.status, body: json };
  }

  before(async () => {
    isolated = await createIsolatedTestSchema({ prefix: "child_pin_vision" });
    await db.insert(users).values({
      id: userId,
      clerkUserId: userId,
      email: `${userId}@example.com`,
      firstName: "Auto",
      lastName: "Linker",
      approved: true,
    }).onConflictDoNothing();

    const [session] = await db.insert(countingSessions).values({
      userId,
      name: `Auto Link Test ${Date.now()}`,
      status: "active",
    }).returning();
    sessionId = session.id;

    const [parentPhoto] = await db.insert(photos).values({
      sessionId,
      userId,
      objectStorageKey: `/uploads/auto-link-parent-${randomUUID()}.jpg`,
      aisle: "A",
      section: "01",
      isDetailShot: false,
      parentPhotoId: null,
    }).returning();
    parentPhotoId = parentPhoto.id;

    const [childPhoto] = await db.insert(photos).values({
      sessionId,
      userId,
      objectStorageKey: `/uploads/auto-link-child-${randomUUID()}.jpg`,
      aisle: "A",
      section: "01",
      isDetailShot: true,
      parentPhotoId,
    }).returning();
    childPhotoId = childPhoto.id;

    const [unrelatedPhoto] = await db.insert(photos).values({
      sessionId,
      userId,
      objectStorageKey: `/uploads/auto-link-unrelated-${randomUUID()}.jpg`,
      aisle: "B",
      section: "02",
      isDetailShot: false,
      parentPhotoId: null,
    }).returning();
    unrelatedPhotoId = unrelatedPhoto.id;

    const app = express();
    app.use(express.json());
    app.use((r: any, _res, next) => {
      r.auth = Object.assign(
        () => ({
          userId,
          sessionId: "test-session",
          sessionClaims: { sub: userId, email: `${userId}@example.com`, first_name: "Auto" },
          tokenType: "session_token",
        }),
        { [Symbol.for("@clerk/express.auth")]: true },
      );
      next();
    });

    registerEntryPinRoutes(app);
    registerScannerRoutes(app, {
      uploadsDir: "/tmp", bucketName: "test-bucket", toStorageObjectName: (key) => key,
    });
    registerProfileStorageSettingsRoutes(app, {
      uploadsDir: "/tmp",
      bucketName: "test-bucket",
      toStorageObjectName: (k) => k,
      toAvatarObjectName: (f) => f,
      deleteProfileImageObject: async () => {},
      putToObjectStorage: async () => {},
      upload: { single: () => (_req: any, _res: any, next: any) => next() } as any,
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    sessionRooms.delete(sessionId);
    await db.delete(userSettings).where(eq(userSettings.userId, userId)).catch(() => {});
    await db.delete(countingSessions).where(eq(countingSessions.id, sessionId)).catch(() => {});
    await db.delete(users).where(eq(users.id, userId)).catch(() => {});
    await isolated?.dispose();
  });

  test("autoLinkChildPins defaults to false, rejects invalid values, and persists toggles", async () => {
    const initial = await req("GET", "/api/settings");
    assert.equal(initial.status, 200);
    assert.equal(initial.body.autoLinkChildPins, false);

    const invalid = await req("PATCH", "/api/settings", { autoLinkChildPins: "yes" });
    assert.equal(invalid.status, 400);

    const enableRes = await req("PATCH", "/api/settings", { autoLinkChildPins: true });
    assert.equal(enableRes.status, 200);
    assert.equal(enableRes.body.autoLinkChildPins, true);

    const persistedOn = await req("GET", "/api/settings");
    assert.equal(persistedOn.status, 200);
    assert.equal(persistedOn.body.autoLinkChildPins, true);

    const disableRes = await req("PATCH", "/api/settings", { autoLinkChildPins: false });
    assert.equal(disableRes.status, 200);
    assert.equal(disableRes.body.autoLinkChildPins, false);
  });

  test("does not auto-link pins when autoLinkChildPins setting is off", async () => {
    await req("PATCH", "/api/settings", { autoLinkChildPins: false });

    const [parentPin] = await db.insert(pins).values({
      photoId: parentPhotoId,
      xPercent: 20,
      yPercent: 20,
      label: "101",
      wireDetails: "THHN12BK500",
      vendorCode: "COP",
      footage: 500,
    }).returning();
    const [childPin] = await db.insert(pins).values({
      photoId: childPhotoId,
      xPercent: 25,
      yPercent: 25,
      label: "201",
    }).returning();
    await db.insert(scanResults).values({
      sessionId,
      photoId: childPhotoId,
      pinId: childPin.id,
      pinLabel: "201",
      rawText: "THHN12BK500",
      readable: true,
      scannedBy: userId,
    });

    const res = await req("POST", `/api/photos/${childPhotoId}/auto-link-pins`, {
      pinIds: [childPin.id],
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.enabled, false);
    assert.equal(res.body.linkedCount, 0);

    const refreshed = await storage.getPin(childPin.id);
    assert.equal(refreshed?.parentPinId, null);

    await db.delete(pins).where(eq(pins.id, childPin.id));
    await db.delete(pins).where(eq(pins.id, parentPin.id));
  });

  test("auto-links high-confidence unambiguous matches, skips ties/conflicts/existing links, and broadcasts sync", async () => {
    await req("PATCH", "/api/settings", { autoLinkChildPins: true });

    // 1. Unambiguous parent + child pair (should auto-link)
    const [uniqueParent] = await db.insert(pins).values({
      photoId: parentPhotoId,
      xPercent: 10,
      yPercent: 10,
      label: "301",
      wireDetails: "THHN12BK500",
      vendorCode: "COP",
      footage: 500,
    }).returning();
    const [uniqueChild] = await db.insert(pins).values({
      photoId: childPhotoId,
      xPercent: 15,
      yPercent: 15,
      label: "401",
    }).returning();
    await db.insert(scanResults).values({
      sessionId,
      photoId: childPhotoId,
      pinId: uniqueChild.id,
      pinLabel: "401",
      rawText: "THHN12BK500",
      readable: true,
      scannedBy: userId,
    });

    // 2. Duplicate-label parent pins (ambiguous — should stay unlinked)
    const [dupParentA] = await db.insert(pins).values({
      photoId: parentPhotoId,
      xPercent: 30,
      yPercent: 30,
      label: "302",
      wireDetails: "THHN10RD500",
      vendorCode: "COP",
      footage: 500,
    }).returning();
    const [dupParentB] = await db.insert(pins).values({
      photoId: parentPhotoId,
      xPercent: 35,
      yPercent: 35,
      label: "303",
      wireDetails: "THHN10RD500",
      vendorCode: "COP",
      footage: 500,
    }).returning();
    const [ambiguousChild] = await db.insert(pins).values({
      photoId: childPhotoId,
      xPercent: 40,
      yPercent: 40,
      label: "402",
    }).returning();
    await db.insert(scanResults).values({
      sessionId,
      photoId: childPhotoId,
      pinId: ambiguousChild.id,
      pinLabel: "402",
      rawText: "THHN10RD500",
      readable: true,
      scannedBy: userId,
    });

    // 3. Existing manual link (must be preserved, never overwritten)
    const [manualTargetParent] = await db.insert(pins).values({
      photoId: parentPhotoId,
      xPercent: 50,
      yPercent: 50,
      label: "304",
      wireDetails: "THHN8WH500",
      vendorCode: "COP",
      footage: 500,
    }).returning();
    const [manuallyLinkedChild] = await db.insert(pins).values({
      photoId: childPhotoId,
      xPercent: 55,
      yPercent: 55,
      label: "403",
      parentPinId: manualTargetParent.id,
    }).returning();
    await db.insert(scanResults).values({
      sessionId,
      photoId: childPhotoId,
      pinId: manuallyLinkedChild.id,
      pinLabel: "403",
      rawText: "THHN12BK500",
      readable: true,
      scannedBy: userId,
    });

    // 4. Conflicting committed entries (must stay unlinked without overwriting either entry)
    const [parentEntry] = await db.insert(entries).values({
      sessionId,
      userId,
      aisle: "A",
      section: "01",
      reelTag: "THHN6BL500",
      footage: 500,
      reelCount: 1,
    }).returning();
    const [childEntry] = await db.insert(entries).values({
      sessionId,
      userId,
      aisle: "A",
      section: "01",
      reelTag: "THHN6BL500",
      footage: 500,
      reelCount: 1,
    }).returning();
    const [committedParent] = await db.insert(pins).values({
      photoId: parentPhotoId,
      entryId: parentEntry.id,
      xPercent: 70,
      yPercent: 70,
      label: "305",
      wireDetails: "THHN6BL500",
      vendorCode: "COP",
      footage: 500,
    }).returning();
    const [conflictingChild] = await db.insert(pins).values({
      photoId: childPhotoId,
      entryId: childEntry.id,
      xPercent: 75,
      yPercent: 75,
      label: "404",
      wireDetails: "THHN6BL500",
      vendorCode: "COP",
      footage: 500,
    }).returning();

    // Attach collaborator socket to verify sync broadcast
    const collaboratorMessages: any[] = [];
    const mockCollaboratorWs = {
      readyState: WebSocket.OPEN,
      send: (payload: string) => {
        collaboratorMessages.push(JSON.parse(payload));
      },
    } as unknown as WebSocket;
    sessionRooms.set(sessionId, new Set([mockCollaboratorWs]));

    const res = await req("POST", `/api/photos/${childPhotoId}/auto-link-pins`, {});
    assert.equal(res.status, 200);
    assert.equal(res.body.enabled, true);
    assert.equal(res.body.linkedCount, 1);
    assert.equal(res.body.skippedCount, 3);
    assert.equal(res.body.linked[0].childPinId, uniqueChild.id);
    assert.equal(res.body.linked[0].parentPinId, uniqueParent.id);

    const skippedById = new Map<number, string>(
      res.body.skipped.map((s: any) => [s.childPinId, s.reason]),
    );
    assert.equal(skippedById.get(ambiguousChild.id), "ambiguous");
    assert.equal(skippedById.get(manuallyLinkedChild.id), "already_linked");
    assert.equal(skippedById.get(conflictingChild.id), "conflicting_entries");

    // Verify DB state
    assert.equal((await storage.getPin(uniqueChild.id))?.parentPinId, uniqueParent.id);
    assert.equal((await storage.getPin(ambiguousChild.id))?.parentPinId, null);
    assert.equal((await storage.getPin(manuallyLinkedChild.id))?.parentPinId, manualTargetParent.id);
    assert.equal((await storage.getPin(conflictingChild.id))?.parentPinId, null);
    assert.ok(await storage.getEntry(parentEntry.id), "parent entry must remain intact");
    assert.ok(await storage.getEntry(childEntry.id), "child entry must remain intact");

    // Verify collaborator sync broadcast fired for pins
    assert.ok(
      collaboratorMessages.some((m) => m.type === "sync" && m.entity === "pins" && m.sessionId === sessionId),
      "expected pins sync broadcast to session collaborators",
    );

    // Verify auto-linked pin remains manually unlinkable
    const unlinkRes = await req("DELETE", `/api/pins/${uniqueChild.id}/link-parent`);
    assert.equal(unlinkRes.status, 200);
    assert.equal((await storage.getPin(uniqueChild.id))?.parentPinId, null);

    // Verify unrelated photo never auto-links
    const [unrelatedPin] = await db.insert(pins).values({
      photoId: unrelatedPhotoId,
      xPercent: 50,
      yPercent: 50,
      label: "901",
      wireDetails: "THHN12BK500",
    }).returning();
    const unrelatedRes = await req("POST", `/api/photos/${unrelatedPhotoId}/auto-link-pins`, {});
    assert.equal(unrelatedRes.status, 200);
    assert.equal(unrelatedRes.body.linkedCount, 0);
    assert.equal((await storage.getPin(unrelatedPin.id))?.parentPinId, null);

    // Cleanup pins and entries
    for (const id of [
      uniqueChild.id,
      ambiguousChild.id,
      manuallyLinkedChild.id,
      conflictingChild.id,
      uniqueParent.id,
      dupParentA.id,
      dupParentB.id,
      manualTargetParent.id,
      committedParent.id,
      unrelatedPin.id,
    ]) {
      await db.delete(pins).where(eq(pins.id, id));
    }
    await db.delete(entries).where(eq(entries.id, parentEntry.id));
    await db.delete(entries).where(eq(entries.id, childEntry.id));
  });

  test("both scanner routes use authorized crops for optional confirmation and preserve scans on failure", async (t) => {
    await req("PATCH", "/api/settings", { autoLinkChildPins: true });
    const image = await sharp({ create: { width: 100, height: 100, channels: 3, background: "white" } }).jpeg().toBuffer();
    t.mock.method(objectStorageClient, "bucket", (() => ({
      file: () => ({ exists: async () => [true], createReadStream: () => Readable.from([image]) }),
    })) as any);
    t.mock.method(getPoeProvider(), "completeVision", async () => ({
      model: "Claude-Sonnet-4.6", retries: 0, labels: ["CUSTOM REEL ALPHA 500FT"],
    }));
    const [parent] = await db.insert(pins).values({
      photoId: parentPhotoId, xPercent: 50, yPercent: 50, label: "VISION-PARENT",
    }).returning();
    const [child] = await db.insert(pins).values({
      photoId: childPhotoId, xPercent: 50, yPercent: 50, label: "VISION-CHILD",
    }).returning();
    await storage.upsertScanResults([{
      sessionId, photoId: parentPhotoId, pinId: parent.id, pinLabel: "VISION-PARENT",
      rawText: "CUSTOM REEL ALPHA 500FT LOT8", readable: true, scannedBy: userId,
    }]);
    let reject = false;
    const compare = t.mock.method(getPoeProvider(), "compareVision", async (args) => {
      assert.ok(args.signal);
      assert.ok(args.modelId);
      assert.equal(args.messages[0].content.filter((item) => item.type === "image_url").length, 2);
      if (reject) throw new Error("provider unavailable");
      return { model: args.modelId!, retries: 0, matchScore: 0.98 };
    });
    try {
      for (const endpoint of [
        `/api/photos/${childPhotoId}/analyze-labels`,
        `/api/sessions/${sessionId}/analyze-labels`,
      ]) {
        for (const unavailable of [false, true]) {
          reject = unavailable;
          await storage.updatePin(child.id, { parentPinId: null });
          const response = await req("POST", endpoint, {
            pins: [{ pinId: child.id, photoId: childPhotoId, x: 50, y: 50, zoomLevel: 0.15 }],
          });
          assert.equal(response.status, 200, JSON.stringify(response.body));
          assert.equal(response.body.autoLinkSummary.linkedCount, unavailable ? 0 : 1);
          assert.equal((await storage.getPin(child.id))?.parentPinId, unavailable ? null : parent.id);
          assert.equal((await storage.getPhotoScanResults(childPhotoId)).find((scan) => scan.pinId === child.id)?.rawText,
            "CUSTOM REEL ALPHA 500FT");
        }
      }
      assert.equal(compare.mock.callCount(), 4);
    } finally {
      await db.delete(pins).where(eq(pins.id, child.id));
      await db.delete(pins).where(eq(pins.id, parent.id));
    }
  });
});
