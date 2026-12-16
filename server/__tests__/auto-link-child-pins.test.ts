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
import { cropAiRateLimiter } from "../routes/rate-limiters";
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
import { createGreenStickerGeometry } from "@shared/greenStickerGeometry";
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

  test("uncalibrated crop skips do not exhaust vision comparison budget", async () => {
    const input = {
      childPin: makeCandidate({ id: 1, photoId: 1 }).pin,
      parentPin: makeCandidate({ id: 2, photoId: 2 }).pin,
      childRawText: null, parentRawText: null, baseScore: 0.76,
    };

    // 4 uncalibrated pairs returning null must not block a 5th valid borderline pair
    // from invoking compareVision and returning its matchScore.
    let prepCalls = 0;
    let compareCalls = 0;
    const confirm = createChildPinVisionConfirm({
      modelId: "Claude-Sonnet-4.6",
      useCase: "session-scan",
      userId: "actor",
      prepareCrops: async () => {
        prepCalls++;
        if (prepCalls <= CHILD_PIN_VISION_LIMITS.comparisons) return null;
        return ["Y2hpbGQ=", "cGFyZW50"];
      },
      provider: {
        compareVision: async () => {
          compareCalls++;
          return { model: "Claude-Sonnet-4.6", retries: 0, matchScore: 0.94 };
        },
      } as unknown as PoeProvider,
    });

    for (let i = 0; i < CHILD_PIN_VISION_LIMITS.comparisons; i++) {
      assert.equal(await confirm(input), null);
    }
    assert.equal(compareCalls, 0);

    // The 5th pair has valid crops and still gets all 4 provider comparison slots.
    for (let i = 0; i < CHILD_PIN_VISION_LIMITS.comparisons; i++) {
      assert.equal(await confirm(input), 0.94);
    }
    assert.equal(compareCalls, CHILD_PIN_VISION_LIMITS.comparisons);
    assert.equal(prepCalls, CHILD_PIN_VISION_LIMITS.comparisons * 2);

    // A further call after all provider comparisons are used must stop without preparing crops.
    assert.equal(await confirm(input), null);
    assert.equal(compareCalls, CHILD_PIN_VISION_LIMITS.comparisons);
    assert.equal(prepCalls, CHILD_PIN_VISION_LIMITS.comparisons * 2);

    // Repeated null crop preparations must still stop at the bounded crop-prep cap.
    let boundedPrepCalls = 0;
    let boundedCompareCalls = 0;
    const boundedConfirm = createChildPinVisionConfirm({
      modelId: "Claude-Sonnet-4.6",
      useCase: "session-scan",
      userId: "actor",
      prepareCrops: async () => {
        boundedPrepCalls++;
        return null;
      },
      provider: {
        compareVision: async () => {
          boundedCompareCalls++;
          return { model: "Claude-Sonnet-4.6", retries: 0, matchScore: 0.98 };
        },
      } as unknown as PoeProvider,
    });

    for (let i = 0; i < CHILD_PIN_VISION_LIMITS.cropPreparations + 5; i++) {
      assert.equal(await boundedConfirm(input), null);
    }
    assert.equal(boundedPrepCalls, CHILD_PIN_VISION_LIMITS.cropPreparations);
    assert.equal(boundedCompareCalls, 0);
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

  test("preparePinComparisonCrops extracts calibrated sticker reading squares with EXIF and manual rotation", async (t) => {
    await req("PATCH", "/api/settings", { autoLinkChildPins: true });

    // Build EXIF-oriented 1200x800 child and parent layouts, then store them
    // with EXIF orientations 6 (90° CW) and 8 (270° CW) plus manual rotations
    // 90° and 270°. Legacy xPercent/yPercent coordinates sit in the neutral
    // background so any fallback away from calibrated reading squares fails.
    const childOrientedSvg = `<svg width="1200" height="800" xmlns="http://www.w3.org/2000/svg">
      <rect width="1200" height="800" fill="#202020"/>
      <rect x="0" y="0" width="450" height="220" fill="#e02020"/>
      <rect x="0" y="220" width="450" height="220" fill="#2020e0"/>
    </svg>`;
    const childImage = await sharp(Buffer.from(childOrientedSvg))
      .rotate(270)
      .withMetadata({ orientation: 6 })
      .jpeg({ quality: 95 })
      .toBuffer();

    const parentOrientedSvg = `<svg width="1200" height="800" xmlns="http://www.w3.org/2000/svg">
      <rect width="1200" height="800" fill="#202020"/>
      <rect x="700" y="190" width="450" height="225" fill="#20e020"/>
      <rect x="700" y="415" width="450" height="225" fill="#e0e020"/>
    </svg>`;
    const parentImage = await sharp(Buffer.from(parentOrientedSvg))
      .rotate(90)
      .withMetadata({ orientation: 8 })
      .jpeg({ quality: 95 })
      .toBuffer();

    const parentKey = `/uploads/cal-vision-parent-${randomUUID()}.jpg`;
    const childKey = `/uploads/cal-vision-child-${randomUUID()}.jpg`;
    const imagesByKey = new Map<string, Buffer>([
      [parentKey, parentImage],
      [childKey, childImage],
    ]);

    const [calParentPhoto] = await db.insert(photos).values({
      sessionId,
      userId,
      objectStorageKey: parentKey,
      aisle: "A",
      section: "09",
      isDetailShot: false,
      parentPhotoId: null,
      rotation: 270,
    }).returning();
    const [calChildPhoto] = await db.insert(photos).values({
      sessionId,
      userId,
      objectStorageKey: childKey,
      aisle: "A",
      section: "09",
      isDetailShot: true,
      parentPhotoId: calParentPhoto.id,
      rotation: 90,
    }).returning();

    const childGeometry = createGreenStickerGeometry(
      { left: 200, top: 200, width: 50, height: 30 },
      1200, 800, "cal-child-region", "rev-child-1", 90,
    );
    const parentGeometry = createGreenStickerGeometry(
      { left: 900, top: 400, width: 50, height: 30 },
      1200, 800, "cal-parent-region", "rev-parent-1", 270,
    );

    const [parentPin] = await db.insert(pins).values({
      photoId: calParentPhoto.id,
      xPercent: 15,
      yPercent: 15,
      label: "CAL-PARENT",
      stickerGeometry: parentGeometry,
    }).returning();
    const [childPin] = await db.insert(pins).values({
      photoId: calChildPhoto.id,
      xPercent: 85,
      yPercent: 85,
      label: "CAL-CHILD",
      stickerGeometry: childGeometry,
    }).returning();

    await storage.upsertScanResults([{
      sessionId,
      photoId: calParentPhoto.id,
      pinId: parentPin.id,
      pinLabel: "CAL-PARENT",
      rawText: "CUSTOM REEL ALPHA 500FT LOT8",
      readable: true,
      scannedBy: userId,
      geometryRevision: parentGeometry.revision,
    }]);

    t.mock.method(objectStorageClient, "bucket", (() => ({
      file: (name: string) => ({
        exists: async () => [imagesByKey.has(name)],
        createReadStream: () => Readable.from([imagesByKey.get(name)!]),
      }),
    })) as any);
    t.mock.method(getPoeProvider(), "completeVision", async () => ({
      model: "Claude-Sonnet-4.6", retries: 0, labels: ["CUSTOM REEL ALPHA 500FT"],
    }));

    const pixelAt = (
      raw: { data: Buffer; info: { width: number; channels: number } },
      x: number,
      y: number,
    ) => {
      const idx = (y * raw.info.width + x) * raw.info.channels;
      return [raw.data[idx], raw.data[idx + 1], raw.data[idx + 2]] as const;
    };

    const capturedCrops: Array<[Buffer, Buffer]> = [];
    const compare = t.mock.method(getPoeProvider(), "compareVision", async (args) => {
      const imageItems = args.messages[0].content.filter((item) => item.type === "image_url");
      assert.equal(imageItems.length, 2);
      const buffers = imageItems.map((item) => {
        const prefix = "data:image/jpeg;base64,";
        assert.ok(item.image_url.url.startsWith(prefix));
        return Buffer.from(item.image_url.url.slice(prefix.length), "base64");
      });
      capturedCrops.push([buffers[0], buffers[1]]);
      return { model: args.modelId!, retries: 0, matchScore: 0.98 };
    });

    try {
      for (const endpoint of [
        `/api/photos/${calChildPhoto.id}/analyze-labels`,
        `/api/sessions/${sessionId}/analyze-labels`,
      ]) {
        await storage.updatePin(childPin.id, { parentPinId: null });
        const response = await req("POST", endpoint, {
          pins: [{
            pinId: childPin.id,
            photoId: calChildPhoto.id,
            x: 85,
            y: 85,
            zoomLevel: 0.15,
            geometryRevision: childGeometry.revision,
          }],
        });
        assert.equal(response.status, 200, JSON.stringify(response.body));
        assert.equal(response.body.autoLinkSummary.linkedCount, 1);
        assert.equal((await storage.getPin(childPin.id))?.parentPinId, parentPin.id);
      }

      assert.equal(compare.mock.callCount(), 2);
      for (const [childCropBuf, parentCropBuf] of capturedCrops) {
        // Child reading square clips top by 10px -> 450x440, then manual 90° CW rotation -> 440x450:
        // original top (red) rotates to right half, original bottom (blue) rotates to left half.
        const childRaw = await sharp(childCropBuf).raw().toBuffer({ resolveWithObject: true });
        assert.equal(childRaw.info.width, 440);
        assert.equal(childRaw.info.height, 450);
        const [clR, clG, clB] = pixelAt(childRaw, 80, 225);
        assert.ok(clB > 150 && clR < 80 && clG < 80, `expected blue on rotated child left half, got rgb(${clR},${clG},${clB})`);
        const [crR, crG, crB] = pixelAt(childRaw, 360, 225);
        assert.ok(crR > 150 && crG < 80 && crB < 80, `expected red on rotated child right half, got rgb(${crR},${crG},${crB})`);

        // Parent reading square is 450x450, then manual 270° CW (90° CCW) rotation -> 450x450:
        // original top (green) rotates to left half, original bottom (yellow) rotates to right half.
        const parentRaw = await sharp(parentCropBuf).raw().toBuffer({ resolveWithObject: true });
        assert.equal(parentRaw.info.width, 450);
        assert.equal(parentRaw.info.height, 450);
        const [plR, plG, plB] = pixelAt(parentRaw, 80, 225);
        assert.ok(plG > 150 && plR < 80 && plB < 80, `expected green on rotated parent left half, got rgb(${plR},${plG},${plB})`);
        const [prR, prG, prB] = pixelAt(parentRaw, 370, 225);
        assert.ok(prR > 150 && prG > 150 && prB < 80, `expected yellow on rotated parent right half, got rgb(${prR},${prG},${prB})`);
      }
    } finally {
      await db.delete(pins).where(eq(pins.id, childPin.id));
      await db.delete(pins).where(eq(pins.id, parentPin.id));
      await db.delete(photos).where(eq(photos.id, calChildPhoto.id));
      await db.delete(photos).where(eq(photos.id, calParentPhoto.id));
    }
  });

  test("needsCorrection and mismatched source dimensions fall back to deterministic scoring without aborting OCR persistence", async (t) => {
    await req("PATCH", "/api/settings", { autoLinkChildPins: true });

    const photoBuf = await sharp({
      create: { width: 400, height: 400, channels: 3, background: "white" },
    }).jpeg().toBuffer();

    const parentKey = `/uploads/fallback-parent-${randomUUID()}.jpg`;
    const childKey = `/uploads/fallback-child-${randomUUID()}.jpg`;
    const imagesByKey = new Map<string, Buffer>([
      [parentKey, photoBuf],
      [childKey, photoBuf],
    ]);

    const [fbParentPhoto] = await db.insert(photos).values({
      sessionId,
      userId,
      objectStorageKey: parentKey,
      aisle: "A",
      section: "10",
      isDetailShot: false,
      parentPhotoId: null,
    }).returning();
    const [fbChildPhoto] = await db.insert(photos).values({
      sessionId,
      userId,
      objectStorageKey: childKey,
      aisle: "A",
      section: "10",
      isDetailShot: true,
      parentPhotoId: fbParentPhoto.id,
    }).returning();

    const validChildGeometry = createGreenStickerGeometry(
      { left: 100, top: 100, width: 50, height: 30 },
      400, 400, "fb-child-region", "rev-fb-child", 0,
    );
    const uncertainParentGeometry = createGreenStickerGeometry(
      { left: 100, top: 100, width: 10, height: 10 },
      400, 400, "fb-uncertain-region", "rev-fb-uncertain", 0,
    );
    assert.equal(uncertainParentGeometry.needsCorrection, true);

    const mismatchedParentGeometry = createGreenStickerGeometry(
      { left: 100, top: 100, width: 50, height: 30 },
      1000, 800, "fb-mismatch-region", "rev-fb-mismatch", 0,
    );
    assert.equal(mismatchedParentGeometry.needsCorrection, false);

    const [borderlineParent] = await db.insert(pins).values({
      photoId: fbParentPhoto.id,
      xPercent: 50,
      yPercent: 50,
      label: "FB-BORDERLINE-PARENT",
      stickerGeometry: uncertainParentGeometry,
    }).returning();
    const [deterministicParent] = await db.insert(pins).values({
      photoId: fbParentPhoto.id,
      xPercent: 25,
      yPercent: 25,
      label: "FB-DET-PARENT",
      wireDetails: "THHN12BK500",
      vendorCode: "COP",
      footage: 500,
    }).returning();
    const [borderlineChild] = await db.insert(pins).values({
      photoId: fbChildPhoto.id,
      xPercent: 50,
      yPercent: 50,
      label: "FB-BORDERLINE-CHILD",
      stickerGeometry: validChildGeometry,
    }).returning();
    const [deterministicChild] = await db.insert(pins).values({
      photoId: fbChildPhoto.id,
      xPercent: 25,
      yPercent: 25,
      label: "FB-DET-CHILD",
    }).returning();

    await storage.upsertScanResults([{
      sessionId,
      photoId: fbParentPhoto.id,
      pinId: borderlineParent.id,
      pinLabel: "FB-BORDERLINE-PARENT",
      rawText: "CUSTOM REEL ALPHA 500FT LOT8",
      readable: true,
      scannedBy: userId,
      geometryRevision: uncertainParentGeometry.revision,
    }]);

    t.mock.method(objectStorageClient, "bucket", (() => ({
      file: (name: string) => ({
        exists: async () => [imagesByKey.has(name)],
        createReadStream: () => Readable.from([imagesByKey.get(name)!]),
      }),
    })) as any);
    t.mock.method(getPoeProvider(), "completeVision", async () => ({
      model: "Claude-Sonnet-4.6",
      retries: 0,
      labels: ["CUSTOM REEL ALPHA 500FT", "THHN12BK500"],
    }));
    const compare = t.mock.method(getPoeProvider(), "compareVision", async () => {
      throw new Error("compareVision must not be called when sticker crop validation fails");
    });

    try {
      for (const scenario of [
        { name: "needsCorrection", geometry: uncertainParentGeometry },
        { name: "mismatchedDimensions", geometry: mismatchedParentGeometry },
      ]) {
        await storage.updatePin(borderlineParent.id, { stickerGeometry: scenario.geometry });
        for (const endpoint of [
          `/api/photos/${fbChildPhoto.id}/analyze-labels`,
          `/api/sessions/${sessionId}/analyze-labels`,
        ]) {
          await storage.updatePin(borderlineChild.id, { parentPinId: null });
          await storage.updatePin(deterministicChild.id, { parentPinId: null });

          const response = await req("POST", endpoint, {
            pins: [
              {
                pinId: borderlineChild.id,
                photoId: fbChildPhoto.id,
                x: 50,
                y: 50,
                zoomLevel: 0.15,
                geometryRevision: validChildGeometry.revision,
              },
              {
                pinId: deterministicChild.id,
                photoId: fbChildPhoto.id,
                x: 25,
                y: 25,
                zoomLevel: 0.15,
              },
            ],
          });

          assert.equal(response.status, 200, `${scenario.name} (${endpoint}): ${JSON.stringify(response.body)}`);
          assert.equal(response.body.autoLinkSummary.linkedCount, 1, `${scenario.name}: deterministic match should still link`);
          assert.equal(response.body.autoLinkSummary.skippedCount, 1, `${scenario.name}: borderline pin should fall back to skipped`);
          assert.equal(response.body.autoLinkSummary.skipped[0].childPinId, borderlineChild.id);
          assert.equal(response.body.autoLinkSummary.skipped[0].reason, "low_confidence");

          assert.equal((await storage.getPin(borderlineChild.id))?.parentPinId, null);
          assert.equal((await storage.getPin(deterministicChild.id))?.parentPinId, deterministicParent.id);

          const persistedScans = await storage.getPhotoScanResults(fbChildPhoto.id);
          assert.equal(
            persistedScans.find((scan) => scan.pinId === borderlineChild.id)?.rawText,
            "CUSTOM REEL ALPHA 500FT",
            `${scenario.name}: borderline child OCR scan must remain persisted`,
          );
          assert.equal(
            persistedScans.find((scan) => scan.pinId === deterministicChild.id)?.rawText,
            "THHN12BK500",
            `${scenario.name}: deterministic child OCR scan must remain persisted`,
          );
        }
      }
      assert.equal(compare.mock.callCount(), 0);
    } finally {
      await db.delete(pins).where(eq(pins.id, borderlineChild.id));
      await db.delete(pins).where(eq(pins.id, deterministicChild.id));
      await db.delete(pins).where(eq(pins.id, borderlineParent.id));
      await db.delete(pins).where(eq(pins.id, deterministicParent.id));
      await db.delete(photos).where(eq(photos.id, fbChildPhoto.id));
      await db.delete(photos).where(eq(photos.id, fbParentPhoto.id));
    }
  });

  test("batch scan isolates uncalibrated parent pin from valid borderline confirmation", async (t) => {
    cropAiRateLimiter.resetKey(userId);
    await req("PATCH", "/api/settings", { autoLinkChildPins: true });

    const photoBuf = await sharp({
      create: { width: 400, height: 400, channels: 3, background: "white" },
    }).jpeg().toBuffer();

    const uncalParentKey = `/uploads/batch-uncal-parent-${randomUUID()}.jpg`;
    const uncalChildKey = `/uploads/batch-uncal-child-${randomUUID()}.jpg`;
    const validParentKey = `/uploads/batch-valid-parent-${randomUUID()}.jpg`;
    const validChildKey = `/uploads/batch-valid-child-${randomUUID()}.jpg`;
    const imagesByKey = new Map<string, Buffer>([
      [uncalParentKey, photoBuf],
      [uncalChildKey, photoBuf],
      [validParentKey, photoBuf],
      [validChildKey, photoBuf],
    ]);

    const [uncalParentPhoto] = await db.insert(photos).values({
      sessionId,
      userId,
      objectStorageKey: uncalParentKey,
      aisle: "A",
      section: "11",
      isDetailShot: false,
      parentPhotoId: null,
    }).returning();
    const [uncalChildPhoto] = await db.insert(photos).values({
      sessionId,
      userId,
      objectStorageKey: uncalChildKey,
      aisle: "A",
      section: "11",
      isDetailShot: true,
      parentPhotoId: uncalParentPhoto.id,
    }).returning();
    const [validParentPhoto] = await db.insert(photos).values({
      sessionId,
      userId,
      objectStorageKey: validParentKey,
      aisle: "A",
      section: "12",
      isDetailShot: false,
      parentPhotoId: null,
    }).returning();
    const [validChildPhoto] = await db.insert(photos).values({
      sessionId,
      userId,
      objectStorageKey: validChildKey,
      aisle: "A",
      section: "12",
      isDetailShot: true,
      parentPhotoId: validParentPhoto.id,
    }).returning();

    const uncertainParentGeometry = createGreenStickerGeometry(
      { left: 100, top: 100, width: 10, height: 10 },
      400, 400, "batch-uncertain-parent", "rev-batch-uncertain", 0,
    );
    assert.equal(uncertainParentGeometry.needsCorrection, true);

    const mismatchedParentGeometry = createGreenStickerGeometry(
      { left: 100, top: 100, width: 50, height: 30 },
      1000, 800, "batch-mismatch-parent", "rev-batch-mismatch", 0,
    );
    assert.equal(mismatchedParentGeometry.needsCorrection, false);

    const validUncalChildGeometry = createGreenStickerGeometry(
      { left: 100, top: 100, width: 50, height: 30 },
      400, 400, "batch-uncal-child", "rev-batch-uncal-child", 0,
    );
    const validParentGeometry = createGreenStickerGeometry(
      { left: 120, top: 120, width: 50, height: 30 },
      400, 400, "batch-valid-parent", "rev-batch-valid-parent", 0,
    );
    const validChildGeometry = createGreenStickerGeometry(
      { left: 120, top: 120, width: 50, height: 30 },
      400, 400, "batch-valid-child", "rev-batch-valid-child", 0,
    );

    const [uncalParentPin] = await db.insert(pins).values({
      photoId: uncalParentPhoto.id,
      xPercent: 50,
      yPercent: 50,
      label: "BATCH-UNCAL-PARENT",
      stickerGeometry: uncertainParentGeometry,
    }).returning();
    const [uncalChildPin] = await db.insert(pins).values({
      photoId: uncalChildPhoto.id,
      xPercent: 50,
      yPercent: 50,
      label: "BATCH-UNCAL-CHILD",
      stickerGeometry: validUncalChildGeometry,
    }).returning();
    const [validParentPin] = await db.insert(pins).values({
      photoId: validParentPhoto.id,
      xPercent: 50,
      yPercent: 50,
      label: "BATCH-VALID-PARENT",
      stickerGeometry: validParentGeometry,
    }).returning();
    const [validChildPin] = await db.insert(pins).values({
      photoId: validChildPhoto.id,
      xPercent: 50,
      yPercent: 50,
      label: "BATCH-VALID-CHILD",
      stickerGeometry: validChildGeometry,
    }).returning();

    await storage.upsertScanResults([
      {
        sessionId,
        photoId: uncalParentPhoto.id,
        pinId: uncalParentPin.id,
        pinLabel: "BATCH-UNCAL-PARENT",
        rawText: "CUSTOM REEL ALPHA 500FT LOT8",
        readable: true,
        scannedBy: userId,
        geometryRevision: uncertainParentGeometry.revision,
      },
      {
        sessionId,
        photoId: validParentPhoto.id,
        pinId: validParentPin.id,
        pinLabel: "BATCH-VALID-PARENT",
        rawText: "CUSTOM REEL BETA 500FT LOT9",
        readable: true,
        scannedBy: userId,
        geometryRevision: validParentGeometry.revision,
      },
    ]);

    t.mock.method(objectStorageClient, "bucket", (() => ({
      file: (name: string) => ({
        exists: async () => [imagesByKey.has(name)],
        createReadStream: () => Readable.from([imagesByKey.get(name)!]),
      }),
    })) as any);
    t.mock.method(getPoeProvider(), "completeVision", async () => ({
      model: "Claude-Sonnet-4.6",
      retries: 0,
      labels: ["CUSTOM REEL ALPHA 500FT", "CUSTOM REEL BETA 500FT"],
    }));
    const compare = t.mock.method(getPoeProvider(), "compareVision", async (args) => ({
      model: args.modelId!,
      retries: 0,
      matchScore: 0.98,
    }));

    try {
      let expectedCompareCalls = 0;
      for (const scenario of [
        { name: "needsCorrection", geometry: uncertainParentGeometry },
        { name: "mismatchedDimensions", geometry: mismatchedParentGeometry },
      ]) {
        await storage.updatePin(uncalParentPin.id, { stickerGeometry: scenario.geometry });
        await storage.updatePin(uncalChildPin.id, { parentPinId: null });
        await storage.updatePin(validChildPin.id, { parentPinId: null });

        // Put the uncalibrated pair first so any tripped request-wide circuit breaker
        // would block vision confirmation for the second valid borderline pair.
        const response = await req("POST", `/api/sessions/${sessionId}/analyze-labels`, {
          pins: [
            {
              pinId: uncalChildPin.id,
              photoId: uncalChildPhoto.id,
              x: 50,
              y: 50,
              zoomLevel: 0.15,
              geometryRevision: validUncalChildGeometry.revision,
            },
            {
              pinId: validChildPin.id,
              photoId: validChildPhoto.id,
              x: 50,
              y: 50,
              zoomLevel: 0.15,
              geometryRevision: validChildGeometry.revision,
            },
          ],
        });

        expectedCompareCalls += 1;
        assert.equal(response.status, 200, `${scenario.name}: ${JSON.stringify(response.body)}`);
        assert.equal(compare.mock.callCount(), expectedCompareCalls,
          `${scenario.name}: compareVision should skip uncalibrated pair and run once for valid pair`);
        assert.equal(response.body.autoLinkSummary.linkedCount, 1,
          `${scenario.name}: valid borderline child pin should still link`);
        assert.equal(response.body.autoLinkSummary.linked[0].childPinId, validChildPin.id);
        assert.equal(response.body.autoLinkSummary.linked[0].parentPinId, validParentPin.id);
        assert.equal(response.body.autoLinkSummary.skippedCount, 1,
          `${scenario.name}: uncalibrated borderline child pin should stay skipped`);
        assert.equal(response.body.autoLinkSummary.skipped[0].childPinId, uncalChildPin.id);
        assert.equal(response.body.autoLinkSummary.skipped[0].reason, "low_confidence");

        assert.equal((await storage.getPin(uncalChildPin.id))?.parentPinId, null);
        assert.equal((await storage.getPin(validChildPin.id))?.parentPinId, validParentPin.id);
      }
    } finally {
      await db.delete(pins).where(eq(pins.id, uncalChildPin.id));
      await db.delete(pins).where(eq(pins.id, uncalParentPin.id));
      await db.delete(pins).where(eq(pins.id, validChildPin.id));
      await db.delete(pins).where(eq(pins.id, validParentPin.id));
      await db.delete(photos).where(eq(photos.id, uncalChildPhoto.id));
      await db.delete(photos).where(eq(photos.id, uncalParentPhoto.id));
      await db.delete(photos).where(eq(photos.id, validChildPhoto.id));
      await db.delete(photos).where(eq(photos.id, validParentPhoto.id));
    }
  });
});
