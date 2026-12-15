import assert from "node:assert/strict";
import { test } from "node:test";
import { Readable } from "node:stream";
import sharp from "sharp";
import { objectStorageClient } from "../replit_integrations/object_storage";
import { getPoeProvider, PoeProviderError } from "../providers/poe";
import {
  IMAGE_DECODE_MAX_PIXELS,
  IMAGE_UPLOAD_MAX_BYTES,
} from "../lib/imageUpload";
import { validateGreenStickerGeometry } from "../../shared/greenStickerGeometry";

type Context = { baseUrl: string; photoId: number; cleanup(): Promise<void> };

async function buildGreenBlobImage(
  boxes: Array<{ left: number; top: number; width: number; height: number }>,
) {
  const overlays = await Promise.all(
    boxes.map(async (box) => ({
      input: await sharp({
        create: { width: box.width, height: box.height, channels: 3, background: { r: 0, g: 255, b: 0 } },
      }).png().toBuffer(),
      left: box.left,
      top: box.top,
    })),
  );
  return sharp({
    create: { width: 1000, height: 1000, channels: 3, background: { r: 220, g: 220, b: 220 } },
  })
    .composite(overlays)
    .png()
    .toBuffer();
}

export function registerHybridAutoPinTests(buildContext: () => Promise<Context>) {
  test("auto-pin rejects background stickers, filters low confidence, preserves calibrated foreground geometry, and merges unstickered reels", async (t) => {
    const context = await buildContext();
    t.after(context.cleanup);

    const patchRes = await fetch(`${context.baseUrl}/api/photos/${context.photoId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ aisle: "A", section: "10", isDetailShot: false, rotation: 0 }),
    });
    assert.equal(patchRes.status, 200);

    const image = await buildGreenBlobImage([
      { left: 10, top: 480, width: 20, height: 40 },   // left guardrail -> excluded before vision
      { left: 200, top: 400, width: 60, height: 100 }, // S1 (foreground)
      { left: 600, top: 400, width: 60, height: 100 }, // S2 (background rack)
    ]);

    t.mock.method(objectStorageClient, "bucket", (() => ({
      file: () => ({
        exists: async () => [true],
        createReadStream: () => Readable.from([image]),
      }),
    })) as any);

    const seenCalls: Array<{
      expectedCandidateIds: readonly string[];
      useCase: string;
      modelId?: string;
    }> = [];

    t.mock.method(getPoeProvider(), "completeVisionAutoPin", (async (args: {
      expectedCandidateIds: readonly string[];
      useCase: "auto-pin";
      modelId?: string;
    }) => {
      seenCalls.push({
        expectedCandidateIds: args.expectedCandidateIds,
        useCase: args.useCase,
        modelId: args.modelId,
      });
      return {
        model: args.modelId ?? "Claude-Sonnet-4.6",
        retries: 0,
        result: {
          stickerVerdicts: [
            { candidateId: args.expectedCandidateIds[0], verdict: "foreground" as const, confidence: 0.93 },
            { candidateId: args.expectedCandidateIds[1], verdict: "background" as const, confidence: 0.89 },
          ],
          additionalReels: [
            { xPercent: 42, yPercent: 72, confidence: 0.85 }, // kept
            { xPercent: 78, yPercent: 72, confidence: 0.55 }, // below custom threshold 0.7
            { xPercent: 98, yPercent: 50, confidence: 0.95 }, // right guardrail -> excluded
          ],
        },
      };
    }) as any);

    const res = await fetch(`${context.baseUrl}/api/photos/${context.photoId}/auto-pin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confidenceThreshold: 0.7, model: "unapproved-client-override" }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();

    assert.equal(seenCalls.length, 1);
    assert.equal(seenCalls[0].useCase, "auto-pin");
    assert.notEqual(seenCalls[0].modelId, "unapproved-client-override");
    assert.deepEqual(seenCalls[0].expectedCandidateIds, ["S1", "S2"]);

    assert.equal(body.confidenceThreshold, 0.7);
    assert.equal(body.sourceWidth, 1000);
    assert.equal(body.sourceHeight, 1000);
    assert.equal(body.detections.length, 2);

    const stickerDet = body.detections.find((d: any) => d.source === "green_sticker");
    const reelDet = body.detections.find((d: any) => d.source === "vision_reel");
    assert.ok(stickerDet);
    assert.ok(reelDet);
    assert.equal(stickerDet.confidence, 0.93);
    assert.ok(stickerDet.stickerGeometry);
    validateGreenStickerGeometry(stickerDet.stickerGeometry);

    assert.equal(reelDet.xPercent, 42);
    assert.equal(reelDet.yPercent, 72);
    assert.equal(reelDet.confidence, 0.85);

    assert.equal(body.summary.foregroundStickersKept, 1);
    assert.equal(body.summary.unstickeredReelsKept, 1);
    assert.equal(body.summary.rejectedBackgroundStickers, 1);
    assert.equal(body.summary.rejectedLowConfidence, 1);
    assert.equal(body.summary.guardrailExcluded, 2);
  });

  test("auto-pin maps vision coordinates across 90-degree manual rotation and enforces guardrails", async (t) => {
    const context = await buildContext();
    t.after(context.cleanup);

    const patchRes = await fetch(`${context.baseUrl}/api/photos/${context.photoId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ aisle: "C", section: "3", isDetailShot: false, rotation: 90 }),
    });
    assert.equal(patchRes.status, 200);

    const image = await buildGreenBlobImage([]);
    t.mock.method(objectStorageClient, "bucket", (() => ({
      file: () => ({
        exists: async () => [true],
        createReadStream: () => Readable.from([image]),
      }),
    })) as any);

    t.mock.method(getPoeProvider(), "completeVisionAutoPin", (async () => ({
      model: "Claude-Sonnet-4.6",
      retries: 0,
      result: {
        stickerVerdicts: [],
        additionalReels: [
          // Upright (displayX=25, displayY=40) -> EXIF (x=40, y=75) for 90° rotation
          { xPercent: 25, yPercent: 40, confidence: 0.88 },
          // Upright left scroll strip (displayX=2) -> excluded
          { xPercent: 2, yPercent: 50, confidence: 0.92 },
        ],
      },
    })) as any);

    const res = await fetch(`${context.baseUrl}/api/photos/${context.photoId}/auto-pin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.rotation, 90);
    assert.equal(body.detections.length, 1);
    assert.equal(body.detections[0].xPercent, 40);
    assert.equal(body.detections[0].yPercent, 75);
    assert.equal(body.summary.guardrailExcluded, 1);
  });

  test("auto-pin validates confidenceThreshold, fails closed on malformed vision output, and enforces pixel and concurrency bounds", async (t) => {
    const context = await buildContext();
    t.after(context.cleanup);

    let reads = 0;
    let image = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 200, g: 200, b: 200 } },
    }).png().toBuffer();

    t.mock.method(objectStorageClient, "bucket", (() => ({
      file: () => ({
        exists: async () => [true],
        createReadStream: () => {
          reads++;
          return Readable.from([image]);
        },
      }),
    })) as any);

    // Invalid confidenceThreshold -> 400 before any image read
    const badThreshold = await fetch(`${context.baseUrl}/api/photos/${context.photoId}/auto-pin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confidenceThreshold: 1.5 }),
    });
    assert.equal(badThreshold.status, 400);
    assert.equal(reads, 0);

    // Oversized pixel count -> 413
    image = await sharp({
      create: { width: 5000, height: IMAGE_DECODE_MAX_PIXELS / 5000 + 1, channels: 3, background: "gray" },
    }).png().toBuffer();
    const tooManyPixels = await fetch(`${context.baseUrl}/api/photos/${context.photoId}/auto-pin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(tooManyPixels.status, 413);

    // Oversized byte length -> 413
    image = Buffer.alloc(IMAGE_UPLOAD_MAX_BYTES + 1);
    const tooManyBytes = await fetch(`${context.baseUrl}/api/photos/${context.photoId}/auto-pin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(tooManyBytes.status, 413);

    // Valid image + malformed Poe vision output -> 502 with code "validation", slot released
    image = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 200, g: 200, b: 200 } },
    }).png().toBuffer();

    let mode: "fail" | "hold" | "ok" = "fail";
    let releaseHold!: () => void;
    let enteredHold!: () => void;
    const held = new Promise<void>((resolve) => { releaseHold = resolve; });
    const started = new Promise<void>((resolve) => { enteredHold = resolve; });

    t.mock.method(getPoeProvider(), "completeVisionAutoPin", (async () => {
      if (mode === "fail") {
        throw new PoeProviderError("validation", "Poe returned invalid structured output.", 502);
      }
      if (mode === "hold") {
        enteredHold();
        await held;
      }
      return {
        model: "Claude-Sonnet-4.6",
        retries: 0,
        result: { stickerVerdicts: [], additionalReels: [] },
      };
    }) as any);

    const invalidVisionRes = await fetch(`${context.baseUrl}/api/photos/${context.photoId}/auto-pin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(invalidVisionRes.status, 502);
    const invalidVisionBody = await invalidVisionRes.json();
    assert.equal(invalidVisionBody.code, "validation");

    // Overlapping auto-pin request -> 429 while first holds scan slot, then succeeds once released
    mode = "hold";
    const first = fetch(`${context.baseUrl}/api/photos/${context.photoId}/auto-pin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    try {
      await started;
      const overlapping = await fetch(`${context.baseUrl}/api/photos/${context.photoId}/auto-pin`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(overlapping.status, 429);
      assert.ok(overlapping.headers.get("Retry-After"));
    } finally {
      releaseHold();
    }
    assert.equal((await first).status, 200);

    mode = "ok";
    const afterRelease = await fetch(`${context.baseUrl}/api/photos/${context.photoId}/auto-pin`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(afterRelease.status, 200);
  });
}
