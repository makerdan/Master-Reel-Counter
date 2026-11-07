import assert from "node:assert/strict";
import { test } from "node:test";
import { Readable } from "node:stream";
import sharp from "sharp";
import { objectStorageClient } from "../replit_integrations/object_storage";

type Context = { baseUrl: string; photoId: number; cleanup(): Promise<void> };

export function registerSamplePixelTests(buildContext: () => Promise<Context>) {
  test("sample-pixel rejects oversized native decode, preserves valid samples, and rate-limits before reads", async (t) => {
    const context = await buildContext();
    t.after(context.cleanup);
    // A genuinely decodable compressed PNG over OCR's 20M cap, but far below
    // Sharp's default cap. No huge raw buffer is retained by the fixture.
    let image = await sharp({ create: {
      width: 5000, height: 4001, channels: 3, background: "red",
    } }).png().toBuffer();
    assert.ok(image.length < 1024 * 1024);
    let reads = 0;
    t.mock.method(objectStorageClient, "bucket", (() => ({
      file: () => ({
        exists: async () => [true],
        createReadStream: () => { reads++; return Readable.from([image]); },
      }),
    })) as any);
    const request = () => fetch(`${context.baseUrl}/api/photos/${context.photoId}/sample-pixel`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-replit-e2e": "1" },
      body: JSON.stringify({ xPercent: 50, yPercent: 50 }),
    });
    const oversized = await request();
    assert.equal(oversized.status, 413);
    assert.match((await oversized.json()).message, /20 million pixel/);
    image = await sharp({ create: {
      width: 10, height: 6, channels: 3, background: { r: 20, g: 40, b: 60 },
    } }).png().toBuffer();
    const valid = await request();
    assert.equal(valid.status, 200, "failure must release the active slot");
    assert.deepEqual(await valid.json(), {
      exact: { r: 20, g: 40, b: 60 }, avg: { r: 20, g: 40, b: 60 },
      width: 10, height: 6, px: 5, py: 3,
    });
    for (let i = 2; i < 10; i++) assert.equal((await request()).status, 200);
    const limited = await request();
    assert.equal(limited.status, 429, "E2E headers must not bypass the limiter");
    assert.ok(limited.headers.get("Retry-After"));
    assert.equal(reads, 10, "rejected requests must not read or decode another image");
  });

  test("sample-pixel rejects overlapping requests before image loading and releases slots", async (t) => {
    const context = await buildContext();
    t.after(context.cleanup);
    const image = await sharp({ create: {
      width: 3, height: 3, channels: 3, background: "red",
    } }).png().toBuffer();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    let reads = 0;
    t.mock.method(objectStorageClient, "bucket", (() => ({
      file: () => ({
        exists: async () => [true],
        createReadStream: () => {
          reads++;
          return Readable.from((async function* () {
            entered();
            await held;
            yield image;
          })());
        },
      }),
    })) as any);
    const request = () => fetch(`${context.baseUrl}/api/photos/${context.photoId}/sample-pixel`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ xPercent: 50, yPercent: 50 }),
    });
    const first = request();
    try {
      await started;
      const overlap = await request();
      assert.equal(overlap.status, 429);
      assert.equal(reads, 1);
    } finally {
      release();
      await first;
    }
    assert.equal((await request()).status, 200);
    assert.equal(reads, 2);
  });
}
