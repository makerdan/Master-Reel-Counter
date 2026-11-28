import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { Readable } from "node:stream";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { inflateSync } from "node:zlib";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { entries, photos, pins } from "../../shared/schema";
import { objectStorageClient } from "../replit_integrations/object_storage";
import { loadPdfPhoto, readPdfPhoto, PDF_PHOTO_READ_TIMEOUT_MS } from "../lib/pdfPhoto";
import { pdfCloudPhotos } from "../lib/pdfCloudPhoto";

type Context = {
  baseUrl: string; photoId: number; pinId: number; entryId: number; userId: string;
  cleanup(): Promise<void>;
};
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
// These cases test report content, not the module-wide per-IP request quota.
// Without the existing dev-test exemption they consume the upload suite's quota.
const fetchPdf = (url: string, init: RequestInit = {}) => fetch(url, {
  ...init,
  headers: { ...init.headers, "x-replit-e2e": "1" },
});

// Resolve each page's /Name Do operation through its resource dictionary to
// the image stream actually drawn. Merely embedding an unused image cannot pass.
function drawnImages(pdf: Buffer) {
  const objects = new Map<number, string>();
  for (const match of pdf.toString("latin1").matchAll(/(?:^|\n)(\d+) 0 obj\r?\n([\s\S]*?)\r?\nendobj/g)) {
    objects.set(Number(match[1]), match[2]);
  }
  function stream(object: string) {
    const start = /stream\r?\n/.exec(object)!;
    const size = Number(/\/Length\s+(\d+)/.exec(object)![1]);
    return Buffer.from(object.slice(start.index + start[0].length, start.index + start[0].length + size), "latin1");
  }
  const drawn: { width: number; height: number; hash: string }[] = [];
  let text = "";
  for (const page of objects.values()) {
    if (!/\/Type\s*\/Page\b/.test(page)) continue;
    const content = objects.get(Number(/\/Contents\s+(\d+) 0 R/.exec(page)![1]))!;
    const ops = inflateSync(stream(content)).toString("latin1");
    text += [...ops.matchAll(/<([0-9a-f]+)>/gi)].map(m => Buffer.from(m[1], "hex").toString("latin1")).join("");
    const resources = objects.get(Number(/\/Resources\s+(\d+) 0 R/.exec(page)![1]))!;
    for (const [, name] of ops.matchAll(/\/(\w+)\s+Do\b/g)) {
      const reference = new RegExp(`/${name}\\s+(\\d+) 0 R`).exec(resources);
      assert.ok(reference, "drawing operation must reference a page resource");
      const image = objects.get(Number(reference[1]))!;
      if (!/\/Subtype\s*\/Image\b/.test(image)) continue;
      drawn.push({
        width: Number(/\/Width\s+(\d+)/.exec(image)![1]),
        height: Number(/\/Height\s+(\d+)/.exec(image)![1]),
        hash: digest(stream(image)),
      });
    }
  }
  return { drawn, text, source: pdf.toString("latin1") };
}

export function registerPdfPhotoTests(build: () => Promise<Context>) {
  async function fixture(t: TestContext) {
    const context = await build();
    t.after(context.cleanup);
    const [parent] = await db.select().from(photos).where(eq(photos.id, context.photoId));
    await db.update(photos).set({ aisle: "A", section: "1", originalFilename: "Original-fixture", rotation: 90 })
      .where(eq(photos.id, parent.id));
    await db.update(pins).set({ entryId: context.entryId, label: "1" }).where(eq(pins.id, context.pinId));
    const [detail] = await db.insert(photos).values({
      sessionId: parent.sessionId, userId: context.userId,
      objectStorageKey: `/uploads/${context.userId}-detail.jpg`,
      aisle: "A", section: "1", originalFilename: "Detail-fixture",
      isDetailShot: true, parentPhotoId: parent.id, linkedPinLabel: "1", linkReason: "Closer view",
    }).returning();
    const [flagged] = await db.insert(photos).values({
      sessionId: parent.sessionId, userId: context.userId,
      objectStorageKey: `/uploads/${context.userId}-flagged.jpg`,
      aisle: "B", section: "2", originalFilename: "Flagged-fixture",
    }).returning();
    await db.insert(pins).values({
      photoId: flagged.id, xPercent: 50, yPercent: 50, label: "2",
      flagged: true, flagReason: "Fixture flag", wireDetails: "Flagged reel",
    });
    const images = new Map<string, Buffer>();
    const shapes = [[parent, 73, 41, "red"], [detail, 67, 37, "green"], [flagged, 61, 31, "blue"]] as const;
    for (const [photo, width, height, background] of shapes) {
      images.set(path.basename(photo.objectStorageKey), await sharp({
        create: { width, height, channels: 3, background },
      }).jpeg().toBuffer());
    }
    return { ...context, parent, detail, flagged, images, sessionId: parent.sessionId };
  }

  for (const metadata of ["denied", "slow"] as const) {
    test(`PDF photos: ${metadata} metadata cannot suppress cloud original/detail/flagged drawings in either quality`, { timeout: 30_000 }, async t => {
      const f = await fixture(t);
      let probes = 0;
      const reads: string[] = [];
      t.mock.method(objectStorageClient, "bucket", (() => ({
        getMetadata: () => {
          probes++;
          return metadata === "denied" ? Promise.reject(new Error("denied")) : new Promise(() => {});
        },
      })) as any);
      t.mock.method(pdfCloudPhotos, "open", async (_bucket: string, key: string) => {
        reads.push(key);
        const image = f.images.get(path.basename(key));
        assert.ok(image, "only authorized fixture photos should be read");
        return Readable.from([image]);
      });
      for (const quality of ["standard", "full"] as const) {
        const response = await fetchPdf(`${f.baseUrl}/api/sessions/${f.sessionId}/export/pdf?quality=${quality}`);
        assert.equal(response.status, 200, await response.clone().text());
        const pdf = drawnImages(Buffer.from(await response.arrayBuffer()));
        for (const [id, width, height] of [[f.parent.id, 41, 73], [f.detail.id, 67, 37], [f.flagged.id, 61, 31]]) {
          assert.ok(pdf.drawn.some(image => image.width === width && image.height === height), `photo ${id} must be drawn with correct rotation`);
        }
        // Flagged photo occurs both in its section and on the flagged page.
        assert.equal(pdf.drawn.filter(image => image.width === 61).length, 2);
        for (const caption of ["Original-fixture", "Detail-fixture", "Flagged-fixture", "[FLAGGED]"]) assert.ok(pdf.text.includes(caption), caption);
        assert.match(pdf.source, /location-section-/);
        assert.match(pdf.source, /flagged-reels/);
        for (const [photo, width] of [[f.parent, 41], [f.detail, 67], [f.flagged, 61]] as const) {
          let image = sharp(f.images.get(path.basename(photo.objectStorageKey))!).rotate();
          if (quality === "standard") image = image.resize(1600, 1200, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 82 });
          if (photo.id === f.parent.id) image = image.rotate(90);
          const expected = await image.toBuffer();
          assert.ok(pdf.drawn.some(image => image.width === width && image.hash === digest(expected)), "drawn JPEG must be the expected fixture, not another image");
        }
      }
      assert.equal(probes, 0, "bucket-wide metadata is not required to read an object");
      assert.equal(reads.length, 8);
    });
  }

  test("PDF photos: canonical and legacy aliases draw the same legitimate local photo", async t => {
    const f = await fixture(t);
    // One photo isolates fallback and makes exact image comparison possible.
    await db.delete(pins).where(eq(pins.photoId, f.flagged.id));
    await db.delete(photos).where(eq(photos.id, f.flagged.id));
    await db.delete(photos).where(eq(photos.id, f.detail.id));
    const local = path.join(process.cwd(), "uploads", path.basename(f.parent.objectStorageKey));
    await fs.mkdir(path.dirname(local), { recursive: true });
    await fs.writeFile(local, f.images.get(path.basename(local))!);
    t.after(() => fs.unlink(local));
    t.mock.method(pdfCloudPhotos, "open", async () => {
      throw new Error("unavailable");
    });
    const hashes: string[] = [];
    for (const key of [f.parent.objectStorageKey, `/objects${f.parent.objectStorageKey}`]) {
      await db.update(photos).set({ objectStorageKey: key }).where(eq(photos.id, f.parent.id));
      const response = await fetchPdf(`${f.baseUrl}/api/sessions/${f.sessionId}/export/pdf?quality=standard`);
      assert.equal(response.status, 200);
      const result = drawnImages(Buffer.from(await response.arrayBuffer()));
      assert.equal(result.drawn.length, 1);
      hashes.push(result.drawn[0].hash);
    }
    assert.equal(hashes[0], hashes[1]);
  });

  for (const failure of ["missing", "corrupt", "stalled"] as const) {
    test(`PDF photos: mixed readable/${failure} photos fail direct and background exports explicitly`, { timeout: 35_000 }, async t => {
      const f = await fixture(t);
      const streams: Readable[] = [];
      t.mock.method(pdfCloudPhotos, "open", async (_bucket: string, key: string) => {
        const stream = path.basename(key) !== path.basename(f.detail.objectStorageKey)
          ? Readable.from([f.images.get(path.basename(key))!])
          : failure === "corrupt" ? Readable.from([Buffer.from("not an image")])
          : new Readable({ read() { if (failure === "missing") this.destroy(new Error("private storage details")); } });
        streams.push(stream);
        return stream;
      });
      const url = `${f.baseUrl}/api/sessions/${f.sessionId}/export/pdf`;
      const started = Date.now();
      const direct = await fetchPdf(url, { signal: AbortSignal.timeout(25_000) });
      assert.equal(direct.status, 500);
      const message = (await direct.json()).message;
      assert.match(message, new RegExp(`report photo ${f.detail.id}`));
      assert.match(message, /Retry.*replace or remove/);
      assert.doesNotMatch(message, /private storage|uploads/);
      const start = await fetchPdf(`${url}/start`, { method: "POST" });
      assert.equal(start.status, 200);
      const { jobId } = await start.json();
      assert.equal((await fetchPdf(`${url}?jobId=${jobId}`)).status, 200);
      let job: any;
      const deadline = Date.now() + 15_000;
      do {
        job = await (await fetchPdf(`${url}/progress/${jobId}`)).json();
        if (!job.complete) await new Promise(resolve => setTimeout(resolve, 20));
      } while (!job.complete && Date.now() < deadline);
      assert.equal(job.complete, true);
      assert.equal(job.error, message);
      const download = await fetchPdf(`${url}/download/${jobId}`);
      assert.equal(download.status, 500);
      assert.equal((await download.json()).error, message);
      assert.ok(Date.now() - started < 2 * PDF_PHOTO_READ_TIMEOUT_MS + 6_000);
      assert.ok(streams.every(stream => stream.destroyed), "all reads must settle and release before failure");
    });
  }

  test("PDF photos: sessions with no photos export without touching storage", async t => {
    const f = await fixture(t);
    await db.delete(pins);
    await db.delete(entries);
    await db.delete(photos);
    t.mock.method(objectStorageClient, "bucket", (() => { throw new Error("no photo reads expected"); }) as any);
    t.mock.method(pdfCloudPhotos, "open", async () => { throw new Error("no photo reads expected"); });
    const response = await fetchPdf(`${f.baseUrl}/api/sessions/${f.sessionId}/export/pdf`);
    assert.equal(response.status, 200);
    const pdf = drawnImages(Buffer.from(await response.arrayBuffer()));
    assert.equal(pdf.drawn.length, 0);
  });

  test("PDF photos: stream timeout cancels reads; errors, premature close and unsafe fallback fail closed", async () => {
    const stalled = new Readable({ read() {} });
    await assert.rejects(readPdfPhoto(() => stalled, 20), /timed out/);
    assert.equal(stalled.destroyed, true);
    await assert.rejects(readPdfPhoto(() => new Readable({ read() { this.destroy(); } }), 100), /closed/);
    await assert.rejects(loadPdfPhoto({ id: 9 }, "full",
      () => { throw new Error("missing"); },
      () => { throw new Error("unsafe local path"); }), /report photo 9/);
  });

  for (const stage of ["signing", "headers", "body", "rejected", "readable"] as const) {
    test(`PDF photos: real cloud transport settles ${stage} work without retries`, { timeout: 5_000 }, async t => {
      const realFetch = globalThis.fetch;
      let signingRequests = 0;
      let objectRequests = 0;
      let signingBody = "";
      let active = 0;
      let baseUrl = "";
      let entered!: () => void;
      let disconnected!: () => void;
      const requestEntered = new Promise<void>(resolve => { entered = resolve; });
      const requestClosed = new Promise<void>(resolve => { disconnected = resolve; });
      const server = createServer((request, response) => {
        if (request.url === "/sign") {
          signingRequests++;
          request.on("data", chunk => { signingBody += chunk.toString(); });
          if (stage !== "signing") {
            response.setHeader("Content-Type", "application/json");
            response.end(JSON.stringify({ signed_url: `${baseUrl}/object` }));
            return;
          }
        } else {
          assert.equal(request.url, "/object");
          objectRequests++;
        }
        active++;
        response.once("close", () => { active--; disconnected(); });
        entered();
        if (stage === "body") response.writeHead(200).write(Buffer.from("partial"));
        if (stage === "rejected") response.writeHead(503).end("unavailable");
        if (stage === "readable") response.end("fixture image bytes");
        // Other modes deliberately send no response headers.
      });
      await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      t.after(() => new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections();
      }));
      t.mock.method(globalThis, "fetch", (input: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]) => {
        const url = String(input);
        const isSigner = url === "http://127.0.0.1:1106/object-storage/signed-object-url";
        assert.ok(isSigner || url === `${baseUrl}/object`, "fixture must never read live storage");
        return realFetch(isSigner ? `${baseUrl}/sign` : input, init);
      });
      const reading = readPdfPhoto(signal => pdfCloudPhotos.open("fixture-bucket", "uploads/photo.jpg", signal), 200);
      const settled = stage === "readable"
        ? reading.then(bytes => assert.equal(bytes.toString(), "fixture image bytes"))
        : assert.rejects(reading, stage === "rejected" ? /object read failed/ : /timed out/);
      await requestEntered;
      await settled;
      // Observe actual server-side disconnect, not just a destroyed wrapper.
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          requestClosed,
          new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error("cloud transport was not cancelled")), 1_000); }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
      assert.equal(active, 0);
      await new Promise(resolve => setTimeout(resolve, 100));
      assert.equal(signingRequests, 1, "signing must not retry after settlement");
      assert.equal(objectRequests, stage === "signing" ? 0 : 1, "object request must not retry after settlement");
      const signing = JSON.parse(signingBody);
      assert.equal(signing.bucket_name, "fixture-bucket");
      assert.equal(signing.object_name, "uploads/photo.jpg");
      assert.equal(signing.method, "GET");
      assert.ok(Number.isFinite(Date.parse(signing.expires_at)));
    });
  }
}
