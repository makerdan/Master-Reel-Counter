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
import PDFDocument from "pdfkit";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { countingSessions, entries, photos, pins } from "../../shared/schema";
import { objectStorageClient } from "../replit_integrations/object_storage";
import { loadPdfPhoto, readPdfPhoto, PDF_PHOTO_READ_TIMEOUT_MS } from "../lib/pdfPhoto";
import { pdfCloudPhotos } from "../lib/pdfCloudPhoto";
import { taskTracker } from "../lib/taskTracker";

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
  const drawn: { width: number; height: number; hash: string; page: number; x: number; y: number; widthPoints: number; heightPoints: number }[] = [];
  const textRuns: { page: number; text: string; x: number; y: number; fontSize: number }[] = [];
  const paths: { page: number; stroke: string; dashed: boolean; paint: string; ops: { command: string; values: number[] }[] }[] = [];
  let text = "";
  const pages = [...objects.entries()]
    .filter(([, page]) => /\/Type\s*\/Page\b/.test(page))
    .sort(([a], [b]) => a - b);
  for (const [pageIndex, [, page]] of pages.entries()) {
    if (!/\/Type\s*\/Page\b/.test(page)) continue;
    const content = objects.get(Number(/\/Contents\s+(\d+) 0 R/.exec(page)![1]))!;
    const ops = inflateSync(stream(content)).toString("latin1");
    let stroke = "";
    let dashed = false;
    const stack: { stroke: string; dashed: boolean }[] = [];
    let current: typeof paths[number]["ops"] = [];
    for (const line of ops.split("\n")) {
      if (line === "q") stack.push({ stroke, dashed });
      else if (line === "Q") ({ stroke, dashed } = stack.pop()!);
      else if (line.endsWith(" SCN")) stroke = line;
      else if (/ d$/.test(line)) dashed = !/^\[\s*\]/.test(line);
      else {
        const operation = /^([-\d. ]+)\s([mlc])$/.exec(line);
        if (operation) current.push({ command: operation[2], values: operation[1].trim().split(/\s+/).map(Number) });
        else if (/^[SfBn](?:\*)?$/.test(line)) {
          if (current.length) paths.push({ page: pageIndex + 1, stroke, dashed, paint: line, ops: current });
          current = [];
        }
      }
    }
    const pageHeight = Number(/\/MediaBox\s+\[\s*[-\d.]+\s+[-\d.]+\s+[-\d.]+\s+([-\d.]+)/.exec(page)?.[1] || 792);
    text += [...ops.matchAll(/<([0-9a-f]+)>/gi)].map(m => Buffer.from(m[1], "hex").toString("latin1")).join("");
    for (const [, block] of ops.matchAll(/BT([\s\S]*?)ET/g)) {
      const matrix = /1 0 0 1\s+([-\d.]+)\s+([-\d.]+)\s+Tm/.exec(block);
      const font = /\/F\d+\s+([\d.]+)\s+Tf/.exec(block);
      const renderedText = [...block.matchAll(/<([0-9a-f]+)>/gi)]
        .map(match => Buffer.from(match[1], "hex").toString("latin1"))
        .join("");
      if (!matrix || !font || !renderedText) continue;
      textRuns.push({
        page: pageIndex + 1,
        text: renderedText,
        x: Number(matrix[1]),
        y: pageHeight - Number(matrix[2]),
        fontSize: Number(font[1]),
      });
    }
    const resources = objects.get(Number(/\/Resources\s+(\d+) 0 R/.exec(page)![1]))!;
    for (const [, a, d, x, y, name] of ops.matchAll(/([-\d.]+)\s+0\s+0\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+cm\s*\/(\w+)\s+Do\b/g)) {
      const reference = new RegExp(`/${name}\\s+(\\d+) 0 R`).exec(resources);
      assert.ok(reference, "drawing operation must reference a page resource");
      const image = objects.get(Number(reference[1]))!;
      if (!/\/Subtype\s*\/Image\b/.test(image)) continue;
      drawn.push({
        width: Number(/\/Width\s+(\d+)/.exec(image)![1]),
        height: Number(/\/Height\s+(\d+)/.exec(image)![1]),
        hash: digest(stream(image)),
        page: pageIndex + 1,
        x: Number(x),
        y: Number(y) - Math.abs(Number(d)),
        widthPoints: Number(a),
        heightPoints: Math.abs(Number(d)),
      });
    }
  }
  return { drawn, text, textRuns, paths, source: pdf.toString("latin1") };
}

type ParsedPdf = ReturnType<typeof drawnImages>;
// PDFKit emits normalized color components without rounding them.
const ORANGE_STROKE = `${[234 / 255, 88 / 255, 12 / 255].join(" ")} SCN`;

function assertPinAt(pdf: ParsedPdf, image: ParsedPdf["drawn"][number], label: string, x: number, y: number) {
  const centerX = image.x + x * image.widthPoints;
  const centerY = image.y + y * image.heightPoints;
  const marker = pdf.paths.find(p => p.page === image.page && p.paint === "f"
    && p.ops.length === 5 && p.ops[0].command === "m"
    && p.ops.slice(1).every(op => op.command === "c")
    // PDFKit circles begin at centerX-radius, centerY.
    && Math.abs(p.ops[0].values[1] - centerY) < 0.01
    && Math.abs((p.ops[0].values[0] + p.ops[2].values[4]) / 2 - centerX) < 0.01);
  assert.ok(marker, `${label} marker must be centered on its displayed photo (${centerX}, ${centerY})`);
  const measure = new PDFDocument({ autoFirstPage: false });
  measure.font("Helvetica-Bold").fontSize(7);
  const labelWidth = measure.widthOfString(label);
  assert.ok(pdf.textRuns.some(run => run.page === image.page && run.text === label && run.fontSize === 7
    && Math.abs(run.x + labelWidth / 2 - centerX) < 0.02
    && Math.abs(run.y - centerY) < 4), `${label} must be legible and centered on its marker`);
}

function assertConnectors(pdf: ParsedPdf, expected: { page: number; x: number; y: number; endY: number }[]) {
  const connectors = pdf.paths.filter(p => p.paint === "S" && p.stroke === ORANGE_STROKE);
  assert.equal(connectors.length, expected.length, "one solid orange stroke per detail, not separated segments");
  for (const [i, want] of expected.entries()) {
    const path = connectors[i];
    assert.equal(path.page, want.page);
    assert.equal(path.dashed, false);
    assert.deepEqual(path.ops.map(op => op.command), ["m", "c"], "connector must be one continuous cubic path");
    assert.ok(Math.abs(path.ops[0].values[0] - want.x) < 0.01, "connector must start at the resolved parent pin x");
    assert.ok(Math.abs(path.ops[0].values[1] - want.y) < 0.01, "connector must start at the resolved parent pin y");
    assert.deepEqual(path.ops[1].values.slice(4), [380, want.endY], "connector must reach its detail card");
  }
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

  for (const quality of ["standard", "full"] as const) {
  test(`exploded PDF: ${quality} preserves all photo pins, local references, rotation and solid orange paths`, { timeout: 30_000 }, async t => {
    try {
    const f = await fixture(t);
    const extraDetails = await db.insert(photos).values([
      {
        sessionId: f.sessionId, userId: f.userId,
        objectStorageKey: `/uploads/${f.userId}-detail-no-pin.jpg`,
        originalFilename: "Detail-no-pin", isDetailShot: true, parentPhotoId: f.parent.id,
        linkReason: "Reel identification", notes: "No pin reference was saved.",
      },
      {
        sessionId: f.sessionId, userId: f.userId,
        objectStorageKey: `/uploads/${f.userId}-detail-missing-pin.jpg`,
        originalFilename: "Detail-missing-pin", isDetailShot: true, parentPhotoId: f.parent.id,
        linkedPinLabel: "99", linkReason: "Tag close-up",
      },
      {
        sessionId: f.sessionId, userId: f.userId,
        objectStorageKey: `/uploads/${f.userId}-detail-four.jpg`,
        originalFilename: "Detail-four", isDetailShot: true, parentPhotoId: f.parent.id,
        linkedPinLabel: "1", linkReason: "Cable jacket",
      },
    ]).returning();
    await db.update(pins).set({ xPercent: 20, yPercent: 30, label: "0001" }).where(eq(pins.id, f.pinId));
    await db.update(photos).set({ linkedPinLabel: "0001", rotation: 180 }).where(eq(photos.id, f.detail.id));
    await db.update(photos).set({ linkedPinLabel: "0001", rotation: 270 }).where(eq(photos.id, extraDetails[2].id));
    await db.insert(pins).values([
      { photoId: f.parent.id, label: "007", xPercent: 70, yPercent: 60 },
      { photoId: f.detail.id, label: "0001d2", xPercent: 25, yPercent: 35 },
      { photoId: extraDetails[0].id, label: "008d", xPercent: 40, yPercent: 60 },
      { photoId: extraDetails[2].id, label: "0001d3", xPercent: 20, yPercent: 40 },
      { photoId: f.flagged.id, label: "0001", xPercent: 80, yPercent: 20 },
      { photoId: f.flagged.id, label: "99", xPercent: 10, yPercent: 70 },
    ]);
    const savedPins = await db.select().from(pins).where(eq(pins.photoId, f.parent.id));
    for (const [photo, width, height, background] of [
      [extraDetails[0], 59, 31, "yellow"],
      [extraDetails[1], 57, 33, "purple"],
      [extraDetails[2], 53, 29, "orange"],
    ] as const) {
      f.images.set(path.basename(photo.objectStorageKey), await sharp({
        create: { width, height, channels: 3, background },
      }).jpeg().toBuffer());
    }

    const reads: string[] = [];
    t.mock.method(pdfCloudPhotos, "open", async (_bucket: string, key: string) => {
      reads.push(path.basename(key));
      const image = f.images.get(path.basename(key));
      assert.ok(image, "the export may read only photos belonging to this session");
      return Readable.from([image]);
    });

    const base = `${f.baseUrl}/api/sessions/${f.sessionId}/export/pdf`;
    const start = await fetchPdf(`${base}/exploded/start?quality=${quality}`, { method: "POST" });
    assert.equal(start.status, 200);
    const { jobId } = await start.json();

    const wrongRenderer = await fetchPdf(`${base}?jobId=${jobId}&quality=standard`);
    assert.equal(wrongRenderer.status, 404, "an exploded job cannot enter the standard PDF renderer");

    const triggered = await fetchPdf(`${base}/exploded?jobId=${jobId}&quality=${quality}`);
    assert.equal(triggered.status, 200);
    assert.deepEqual(await triggered.json(), { started: true });

    let progress: any;
    const deadline = Date.now() + 20_000;
    do {
      progress = await (await fetchPdf(`${base}/progress/${jobId}`)).json();
      if (!progress.complete) await new Promise(resolve => setTimeout(resolve, 20));
    } while (!progress.complete && Date.now() < deadline);
    assert.equal(progress.complete, true);
    assert.equal(progress.error, undefined);
    assert.equal(progress.total, 3, "four detail photos use two pages, followed by the standalone photo");
    assert.equal(progress.done, 3);

    const download = await fetchPdf(`${base}/download/${jobId}`);
    assert.equal(download.status, 200);
    assert.match(download.headers.get("content-disposition") ?? "", /Exploded_Photo_Report\.pdf/);
    const pdf = drawnImages(Buffer.from(await download.arrayBuffer()));
    assert.equal(pdf.drawn.filter(image => image.width === 41 && image.height === 73).length, 2,
      "the parent overview is repeated on its continuation page");
    assert.equal(pdf.drawn.filter(image => image.width === 67).length, 1);
    assert.equal(pdf.drawn.filter(image => image.width === 59).length, 1);
    assert.equal(pdf.drawn.filter(image => image.width === 57).length, 1);
    assert.equal(pdf.drawn.filter(image => image.width === 29 && image.height === 53).length, 1);
    assert.equal(pdf.drawn.filter(image => image.width === 61).length, 1,
      "the unrelated standalone photo remains included as its own parent page");
    assert.ok(pdf.drawn.some(image => image.width === 67 && image.page === 1));
    assert.ok(pdf.drawn.some(image => image.width === 29 && image.page === 2));
    assert.ok(pdf.drawn.some(image => image.width === 61 && image.page === 3));
    for (const label of [
      "PARENT PIN P0001",
      "PIN REF UNAVAILABLE",
      "P099 NOT FOUND",
      "No pin reference was saved.",
      "DETAIL 04",
      "PAGE 1 OF 3",
      "PAGE 2 OF 3",
      "PAGE 3 OF 3",
    ]) assert.ok(pdf.text.includes(label), `report should contain ${label}`);
    const parentImages = pdf.drawn.filter(image => image.width === 41);
    for (const image of parentImages) {
      assertPinAt(pdf, image, "P0001", 0.7, 0.2); // parent rotation 90
      assertPinAt(pdf, image, "P007", 0.4, 0.7); // unreferenced, repeated on continuation
    }
    assertPinAt(pdf, pdf.drawn.find(image => image.width === 67)!, "P0001d2", 0.75, 0.65); // 180
    assertPinAt(pdf, pdf.drawn.find(image => image.width === 59)!, "P008d", 0.4, 0.6); // 0
    assertPinAt(pdf, pdf.drawn.find(image => image.width === 29)!, "P0001d3", 0.4, 0.8); // 270
    const standalone = pdf.drawn.find(image => image.width === 61)!;
    assertPinAt(pdf, standalone, "P002", 0.5, 0.5);
    assertPinAt(pdf, standalone, "P0001", 0.8, 0.2); // same label on another parent
    assertPinAt(pdf, standalone, "P099", 0.1, 0.7); // cannot resolve first parent's missing reference
    const expected = [
      { page: 1, x: parentImages[0].x + parentImages[0].widthPoints * 0.7, y: parentImages[0].y + parentImages[0].heightPoints * 0.2, endY: 204 },
      { page: 1, x: parentImages[0].x + parentImages[0].widthPoints, y: 330, endY: 341 },
      { page: 1, x: parentImages[0].x + parentImages[0].widthPoints, y: 330, endY: 478 },
      { page: 2, x: parentImages[1].x + parentImages[1].widthPoints * 0.7, y: parentImages[1].y + parentImages[1].heightPoints * 0.2, endY: 204 },
    ];
    assertConnectors(pdf, expected);
    // Isolated old-behavior controls: omission, wrong photo origin, segmented or dashed paths must fail.
    assert.throws(() => assertPinAt({ ...pdf, paths: [] }, standalone, "P0001", 0.8, 0.2), /marker/);
    assert.throws(() => assertPinAt({ ...pdf, textRuns: [] }, standalone, "P0001", 0.8, 0.2), /legible/);
    assert.throws(() => assertConnectors(pdf, [{ ...expected[0], x: standalone.x }, ...expected.slice(1)]), /start/);
    assert.throws(() => assertConnectors({ ...pdf, paths: pdf.paths.map(p => ({
      ...p, ops: p.ops.map(op => op.command === "c" ? { command: "l", values: op.values.slice(4) } : op),
    })) }, expected), /continuous/);
    assert.throws(() => assertConnectors({ ...pdf, paths: pdf.paths.map(p => ({ ...p, dashed: true })) }, expected));
    assert.throws(() => assertConnectors({ ...pdf, paths: pdf.paths.filter(p => p.stroke !== ORANGE_STROKE) }, expected));
    assert.deepEqual(await db.select().from(pins).where(eq(pins.photoId, f.parent.id)), savedPins,
      "export does not rewrite stored coordinates or labels");
    assert.equal(reads.length, 6, "the parent image is loaded once and only the six session photos are read");
    } catch (error) {
      // The guarded retry reporter can omit imported-case assertion details.
      // Keep a fixture-only diagnostic, with no user content or credentials.
      await fs.mkdir(".local/pdf-test-evidence", { recursive: true });
      await fs.writeFile(`.local/pdf-test-evidence/exploded-${quality}.json`,
        JSON.stringify(error, Object.getOwnPropertyNames(error as Error), 2));
      throw error;
    }
  });
  }

  test("exploded PDF: rejects users without session access before reading photos", { timeout: 30_000 }, async t => {
    const f = await fixture(t);
    await db.update(countingSessions)
      .set({ userId: `different-owner-${f.userId}` })
      .where(eq(countingSessions.id, f.sessionId));
    taskTracker.startSession(f.sessionId, "pdf");
    t.after(() => taskTracker.endSession(f.sessionId, "pdf"));
    let photoReads = 0;
    t.mock.method(pdfCloudPhotos, "open", async () => {
      photoReads++;
      throw new Error("an unauthorized request must not read photos");
    });
    const response = await fetchPdf(`${f.baseUrl}/api/sessions/${f.sessionId}/export/pdf/exploded/start`, {
      method: "POST",
      signal: AbortSignal.timeout(10_000),
    });
    assert.equal(response.status, 404, "a session with no owner or collaborator grant is not exportable");
    assert.equal(photoReads, 0);
    assert.equal(taskTracker.getSessionTasks(f.sessionId).pdf, true,
      "a denied request must not clear another active export's session status");
  });

  test("PDF photos: long Standard Quality captions wrap and move with photos near page bottoms", async t => {
    const f = await fixture(t);
    await db.delete(pins).where(eq(pins.photoId, f.parent.id));
    await db.delete(pins).where(eq(pins.photoId, f.detail.id));
    await db.delete(pins).where(eq(pins.photoId, f.flagged.id));
    await db.delete(entries).where(eq(entries.id, f.entryId));
    await db.delete(photos).where(eq(photos.id, f.detail.id));
    await db.delete(photos).where(eq(photos.id, f.flagged.id));

    const filename = `near-bottom-caption-start ${Array.from({ length: 110 }, (_, i) => `caption-part-${String(i + 1).padStart(2, "0")}`).join(" ")}.jpg`;
    const fillerImage = await sharp({
      create: { width: 73, height: 41, channels: 3, background: "green" },
    }).jpeg().toBuffer();
    const targetImage = await sharp({
      create: { width: 73, height: 41, channels: 3, background: "gold" },
    }).jpeg().toBuffer();
    const fillerKeys = [
      `${f.userId}-caption-filler-1.jpg`,
      `${f.userId}-caption-filler-2.jpg`,
      `${f.userId}-caption-target.jpg`,
    ];
    await db.update(photos).set({
      aisle: "A", section: "1", originalFilename: "Caption fixture original", rotation: 0,
      createdAt: new Date("2024-01-04T00:00:00.000Z"),
    }).where(eq(photos.id, f.parent.id));
    for (let i = 0; i < fillerKeys.length; i++) {
      const isTarget = i === fillerKeys.length - 1;
      const objectStorageKey = `/uploads/${fillerKeys[i]}`;
      await db.insert(photos).values({
        sessionId: f.sessionId, userId: f.userId, objectStorageKey,
        aisle: "A", section: "1", originalFilename: isTarget ? filename : `Caption filler ${i + 1}`,
        rotation: 0, createdAt: new Date(Date.UTC(2024, 0, 3 - i)),
      });
      f.images.set(path.basename(objectStorageKey), isTarget ? targetImage : fillerImage);
    }
    t.mock.method(pdfCloudPhotos, "open", async (_bucket: string, key: string) => {
      const image = f.images.get(path.basename(key));
      assert.ok(image, "only the layout fixture photos should be read");
      return Readable.from([image]);
    });

    const response = await fetchPdf(`${f.baseUrl}/api/sessions/${f.sessionId}/export/pdf?quality=standard`);
    assert.equal(response.status, 200, await response.clone().text());
    const pdf = drawnImages(Buffer.from(await response.arrayBuffer()));
    const expectedTarget = await sharp(targetImage).resize(1600, 1200, {
      fit: "inside", withoutEnlargement: true,
    }).jpeg({ quality: 82 }).toBuffer();
    const targetPhoto = pdf.drawn.find(image => image.hash === digest(expectedTarget));
    assert.ok(targetPhoto, "the uniquely colored target photo must be drawn");
    const previousPhotoPage = Math.max(...pdf.drawn.filter(image => image.page < targetPhoto.page).map(image => image.page));
    assert.ok(Number.isFinite(previousPhotoPage), "earlier photo content must precede the target row");
    const previousRowBottom = Math.max(...pdf.drawn
      .filter(image => image.page === previousPhotoPage)
      .map(image => image.y + image.heightPoints));
    const expectedFiller = await sharp(fillerImage).resize(1600, 1200, {
      fit: "inside", withoutEnlargement: true,
    }).jpeg({ quality: 82 }).toBuffer();
    assert.ok(pdf.drawn.some(image => image.hash === digest(expectedFiller)
      && image.page === targetPhoto.page
      && Math.abs(image.y - targetPhoto.y) < 0.1), "the complete photo row must move together");

    const pageHeight = 612;
    const margin = 36;
    const captionRuns = pdf.textRuns
      .filter(run => run.page === targetPhoto.page
        && run.fontSize === 6
        && run.x >= targetPhoto.x - 1
        && run.x < targetPhoto.x + targetPhoto.widthPoints
        && run.y >= targetPhoto.y + targetPhoto.heightPoints - 1
        && run.y < pageHeight - margin)
      .sort((a, b) => a.y - b.y);
    assert.ok(captionRuns.length >= 2, "the long filename must render on multiple measured lines");
    const normalizedFilename = filename.replace(/\s+/g, " ").trim();
    const normalizedCaption = captionRuns.map(run => run.text).join(" ")
      .replace(/-\s+/g, "-").replace(/\s+/g, " ").trim();
    assert.ok(normalizedCaption.includes(normalizedFilename),
      "all filename words must remain in the rendered caption");

    const lineY = [...new Set(captionRuns.map(run => Math.round(run.y * 10) / 10))];
    assert.ok(lineY.length >= 2, "wrapped lines must have distinct baselines");
    for (let i = 1; i < lineY.length; i++) {
      assert.ok(lineY[i] - lineY[i - 1] >= 6, "caption baselines must not collide");
    }
    const attemptedNextRowY = previousRowBottom + 18;
    const captionHeight = lineY[lineY.length - 1] - lineY[0] + captionRuns[0].fontSize;
    assert.ok(attemptedNextRowY + targetPhoto.heightPoints + captionHeight > pageHeight - margin,
      "the fixture must force the long caption block past the previous page's bottom margin");
    for (const run of captionRuns) {
      assert.ok(run.y + 1 <= pageHeight - margin, "caption text must stay above the page's bottom margin");
      assert.ok(run.y - run.fontSize >= targetPhoto.y + targetPhoto.heightPoints - 2, "caption must begin below its photo");
    }

    const geometryDoc = new PDFDocument({ autoFirstPage: false });
    const widthOf = (run: typeof captionRuns[number]) => {
      geometryDoc.font("Helvetica").fontSize(run.fontSize);
      return geometryDoc.widthOfString(run.text);
    };
    const captionBoxes = captionRuns.map(run => ({
      left: run.x, right: run.x + widthOf(run),
      top: run.y - run.fontSize, bottom: run.y + 1,
    }));
    for (const box of captionBoxes) {
      for (const photo of pdf.drawn.filter(image => image.page === targetPhoto.page)) {
        const photoRight = photo.x + photo.widthPoints;
        const photoBottom = photo.y + photo.heightPoints;
        assert.ok(box.right <= photo.x || box.left >= photoRight || box.bottom <= photo.y || box.top >= photoBottom,
          "caption text must not intersect a photo");
      }
      for (const run of pdf.textRuns.filter(run => run.page === targetPhoto.page && !captionRuns.includes(run))) {
        const otherRight = run.x + widthOf(run);
        const otherTop = run.y - run.fontSize;
        const otherBottom = run.y + 1;
        assert.ok(box.right <= run.x || box.left >= otherRight || box.bottom <= otherTop || box.top >= otherBottom,
          `caption text must not overlap nearby report text: ${run.text}`);
      }
    }
  });

  test("PDF photos: long flagged captions stay clear after a page break", async t => {
    const f = await fixture(t);
    const filename = `flagged-caption-start ${Array.from(
      { length: 250 },
      (_, i) => `caption-part-${String(i + 1).padStart(3, "0")}`,
    ).join(" ")}.jpg`;
    const targetImage = await sharp({
      create: { width: 61, height: 31, channels: 3, background: "gold" },
    }).jpeg().toBuffer();
    f.images.set(path.basename(f.flagged.objectStorageKey), targetImage);
    await db.update(photos).set({
      aisle: "3", section: "3", originalFilename: filename,
      createdAt: new Date("2024-01-04T00:00:00.000Z"),
    }).where(eq(photos.id, f.flagged.id));

    const fillers = [
      { aisle: "1", section: "1", name: "Flagged filler one", color: "red" },
      { aisle: "2", section: "2", name: "Flagged filler two", color: "green" },
      { aisle: "4", section: "4", name: "After-break", color: "orange" },
    ] as const;
    for (const [index, filler] of fillers.entries()) {
      const objectStorageKey = `/uploads/${f.userId}-flagged-layout-${index}.jpg`;
      const [photo] = await db.insert(photos).values({
        sessionId: f.sessionId, userId: f.userId, objectStorageKey,
        aisle: filler.aisle, section: filler.section, originalFilename: filler.name,
        createdAt: new Date(Date.UTC(2024, 0, 1 + index)),
      }).returning();
      f.images.set(path.basename(objectStorageKey), await sharp({
        create: { width: 61, height: 31, channels: 3, background: filler.color },
      }).jpeg().toBuffer());
      await db.insert(pins).values({
        photoId: photo.id, xPercent: 50, yPercent: 50, label: String(index + 3),
        flagged: true, flagReason: `Fixture ${filler.name}`,
        wireDetails: filler.name, vendorCode: "Fixture vendor",
        reelCount: 1, footage: 10,
      });
    }

    t.mock.method(pdfCloudPhotos, "open", async (_bucket: string, key: string) => {
      const image = f.images.get(path.basename(key));
      assert.ok(image, "only the flagged layout fixture photos should be read");
      return Readable.from([image]);
    });
    const response = await fetchPdf(`${f.baseUrl}/api/sessions/${f.sessionId}/export/pdf?quality=standard`);
    assert.equal(response.status, 200, await response.clone().text());
    const pdf = drawnImages(Buffer.from(await response.arrayBuffer()));
    const expectedTarget = await sharp(targetImage).resize(1600, 1200, {
      fit: "inside", withoutEnlargement: true,
    }).jpeg({ quality: 82 }).toBuffer();
    const targetImages = pdf.drawn.filter(image => image.hash === digest(expectedTarget));
    assert.ok(targetImages.length >= 2, "the flagged photo must appear in its section and flagged reels");
    const targetPhoto = targetImages.sort((a, b) => b.page - a.page)[0];
    assert.ok(targetPhoto.page > 1, "the long flagged photo must be moved to a continuation page");

    const captionRuns = pdf.textRuns
      .filter(run => run.page === targetPhoto.page
        && run.fontSize === 5.5
        && run.x >= targetPhoto.x - 1
        && run.x < targetPhoto.x + targetPhoto.widthPoints
        && run.y >= targetPhoto.y + targetPhoto.heightPoints - 1
        && run.y < 612)
      .sort((a, b) => a.y - b.y);
    assert.ok(captionRuns.length >= 2, "the long flagged filename must wrap into measured lines");
    const normalizedFilename = filename.replace(/\s+/g, " ").trim();
    const normalizedCaption = captionRuns.map(run => run.text).join(" ")
      .replace(/-\s+/g, "-").replace(/\s+/g, " ").trim();
    assert.ok(normalizedCaption.includes(normalizedFilename),
      "the complete flagged filename must remain in the caption");

    const lineY = [...new Set(captionRuns.map(run => Math.round(run.y * 10) / 10))];
    for (let i = 1; i < lineY.length; i++) {
      assert.ok(lineY[i] - lineY[i - 1] >= 5.5, "flagged caption lines must not collide");
    }
    const pageHeight = 612;
    const pageWidth = 792;
    const margin = 36;
    const geometryDoc = new PDFDocument({ autoFirstPage: false });
    const widthOf = (run: typeof captionRuns[number]) => {
      geometryDoc.font("Helvetica").fontSize(run.fontSize);
      return geometryDoc.widthOfString(run.text);
    };
    const captionBoxes = captionRuns.map(run => ({
      left: run.x, right: run.x + widthOf(run),
      top: run.y - run.fontSize, bottom: run.y + 1,
    }));
    const infoColumnX = targetPhoto.x + 280 + 14;
    for (const box of captionBoxes) {
      assert.ok(box.left >= 0 && box.right <= pageWidth, "caption text must stay within page width");
      assert.ok(box.top >= 0 && box.bottom <= pageHeight - margin,
        "the complete caption must stay within the page's bottom margin");
      assert.ok(box.right <= infoColumnX, "caption text must not enter the flagged information column");
      for (const photo of pdf.drawn.filter(image => image.page === targetPhoto.page)) {
        const photoRight = photo.x + photo.widthPoints;
        const photoBottom = photo.y + photo.heightPoints;
        if (photo === targetPhoto) {
          assert.ok(box.top >= photoBottom - 2, "flagged caption must begin below its photo");
          continue;
        }
        assert.ok(box.right <= photo.x || box.left >= photoRight || box.bottom <= photo.y || box.top >= photoBottom,
          "flagged caption text must not intersect a photo");
      }
      for (const run of pdf.textRuns.filter(run => run.page === targetPhoto.page && !captionRuns.includes(run))) {
        const otherRight = run.x + widthOf(run);
        const otherTop = run.y - run.fontSize;
        const otherBottom = run.y + 1;
        assert.ok(box.right <= run.x || box.left >= otherRight || box.bottom <= otherTop || box.top >= otherBottom,
          `flagged caption text must not overlap report details or continuation content: ${run.text}`);
      }
    }
    assert.ok(pdf.textRuns.some(run => run.page > targetPhoto.page && run.text.includes("After-break")),
      "the following flagged item must continue after the long caption's page");
  });

  test("PDF photos: long receiving captions stay clear of reel details and later sections", async t => {
    const f = await fixture(t);
    await db.delete(pins).where(eq(pins.photoId, f.detail.id));
    await db.delete(pins).where(eq(pins.photoId, f.flagged.id));
    await db.delete(photos).where(eq(photos.id, f.detail.id));
    await db.delete(photos).where(eq(photos.id, f.flagged.id));

    const filename = `receiving long caption ${Array.from(
      { length: 38 },
      (_, i) => `receiving-caption-part-${String(i + 1).padStart(2, "0")}`,
    ).join(" ")}.jpg`;
    const receivingImage = await sharp({
      create: { width: 73, height: 41, channels: 3, background: "gold" },
    }).jpeg().toBuffer();
    const laterImage = await sharp({
      create: { width: 61, height: 31, channels: 3, background: "purple" },
    }).jpeg().toBuffer();
    const laterKey = `${f.userId}-later-section.jpg`;
    const receivingCreatedAt = new Date("2024-01-04T00:00:00.000Z");
    await db.update(photos).set({
      aisle: "Receiving", section: "1", originalFilename: filename,
      rotation: 0, createdAt: receivingCreatedAt,
    }).where(eq(photos.id, f.parent.id));
    await db.update(entries).set({
      aisle: "Receiving", section: "1", reelTag: "RECEIVING REEL DETAILS",
      reelCount: 3, footage: 450, manufacturer: "Receiving Vendor",
    }).where(eq(entries.id, f.entryId));
    f.images.set(path.basename(f.parent.objectStorageKey), receivingImage);

    const [laterPhoto] = await db.insert(photos).values({
      sessionId: f.sessionId, userId: f.userId,
      objectStorageKey: `/uploads/${laterKey}`,
      aisle: "Z-later", section: "2", originalFilename: "Later content photo",
      rotation: 0, createdAt: new Date("2024-01-05T00:00:00.000Z"),
    }).returning();
    const [laterEntry] = await db.insert(entries).values({
      sessionId: f.sessionId, userId: f.userId, photoId: laterPhoto.id,
      aisle: "Z-later", section: "2", reelTag: "LATER SECTION REEL",
      reelCount: 1, footage: 90,
    }).returning();
    await db.insert(pins).values({
      photoId: laterPhoto.id, entryId: laterEntry.id,
      xPercent: 50, yPercent: 50, label: "1",
    });
    f.images.set(laterKey, laterImage);
    t.mock.method(pdfCloudPhotos, "open", async (_bucket: string, key: string) => {
      const image = f.images.get(path.basename(key));
      assert.ok(image, "only the layout fixture photos should be read");
      return Readable.from([image]);
    });

    const response = await fetchPdf(`${f.baseUrl}/api/sessions/${f.sessionId}/export/pdf?quality=standard`);
    assert.equal(response.status, 200, await response.clone().text());
    const pdf = drawnImages(Buffer.from(await response.arrayBuffer()));
    const expectedReceiving = await sharp(receivingImage).resize(1600, 1200, {
      fit: "inside", withoutEnlargement: true,
    }).jpeg({ quality: 82 }).toBuffer();
    const targetPhoto = pdf.drawn.find(image => image.hash === digest(expectedReceiving));
    assert.ok(targetPhoto, "the long-caption receiving photo must be drawn");
    const expectedLater = await sharp(laterImage).resize(1600, 1200, {
      fit: "inside", withoutEnlargement: true,
    }).jpeg({ quality: 82 }).toBuffer();
    const laterDrawnPhoto = pdf.drawn.find(image => image.hash === digest(expectedLater));
    assert.ok(laterDrawnPhoto, "later section content must be drawn");
    assert.ok(laterDrawnPhoto.page > targetPhoto.page
      || (laterDrawnPhoto.page === targetPhoto.page && laterDrawnPhoto.y > targetPhoto.y),
    "the later section must follow the receiving photo");

    const pageHeight = 612;
    const photoBottom = targetPhoto.y + targetPhoto.heightPoints;
    const captionRuns = pdf.textRuns
      .filter(run => run.page === targetPhoto.page
        && run.fontSize === 5.5
        && run.x >= targetPhoto.x - 1
        && run.x < targetPhoto.x + targetPhoto.widthPoints
        && run.y >= photoBottom - 1
        && run.y < pageHeight - 36)
      .sort((a, b) => a.y - b.y);
    assert.ok(captionRuns.length >= 2, "the long receiving filename must wrap onto multiple lines");
    const normalizedCaption = captionRuns.map(run => run.text).join(" ")
      .replace(/-\s+/g, "-").replace(/\s+/g, " ").trim();
    assert.ok(normalizedCaption.includes(filename),
      "all filename words must remain in the receiving caption");
    assert.ok(normalizedCaption.includes("3 reels"), "the caption must retain its reel count");
    assert.ok(normalizedCaption.includes("2024"), "the caption must retain its photo date");

    const lineY = [...new Set(captionRuns.map(run => Math.round(run.y * 10) / 10))];
    assert.ok(lineY.length >= 2, "wrapped caption lines must have distinct baselines");
    for (let i = 1; i < lineY.length; i++) {
      assert.ok(lineY[i] - lineY[i - 1] >= 5, "caption baselines must not collide");
    }

    const geometryDoc = new PDFDocument({ autoFirstPage: false });
    const widthOf = (run: typeof captionRuns[number]) => {
      geometryDoc.font("Helvetica").fontSize(run.fontSize);
      return geometryDoc.widthOfString(run.text);
    };
    const captionBoxes = captionRuns.map(run => ({
      left: run.x, right: run.x + widthOf(run),
      top: run.y - run.fontSize + 1, bottom: run.y + 1,
    }));
    const receivingReelDetails = pdf.textRuns.filter(run => run.page === targetPhoto.page
      && /RECEIVING REEL DETAILS|Reels: 3|Footage: 450|Receiving Vendor/.test(run.text));
    assert.ok(receivingReelDetails.some(run => run.text.includes("RECEIVING REEL DETAILS")),
      "the receiving reel details must render beside the photo");
    assert.ok(receivingReelDetails.some(run => run.text.includes("Reels: 3")),
      "the reel count must render beside the photo");
    const laterSectionHeader = pdf.textRuns.find(run => run.page >= targetPhoto.page && run.text.includes("Aisle Z-later"));
    assert.ok(laterSectionHeader,
      "the later section must render after the receiving content");
    assert.ok(laterSectionHeader.page > targetPhoto.page
      || laterSectionHeader.y - laterSectionHeader.fontSize >= Math.max(...captionBoxes.map(box => box.bottom)),
    "later section text must begin after the receiving caption");

    for (const box of captionBoxes) {
      assert.ok(box.left >= targetPhoto.x - 1, "caption must stay within its photo column on the left");
      assert.ok(box.right <= targetPhoto.x + targetPhoto.widthPoints + 1,
        "caption must stay within its photo column on the right");
      assert.ok(box.top >= photoBottom - 2, "caption must stay below the receiving image");

      for (const photo of pdf.drawn.filter(image => image.page === targetPhoto.page)) {
        const photoRight = photo.x + photo.widthPoints;
        const photoImageBottom = photo.y + photo.heightPoints;
        assert.ok(box.right <= photo.x || box.left >= photoRight
          || box.bottom <= photo.y || box.top >= photoImageBottom,
        "caption text must not intersect a photo");
      }
      for (const run of pdf.textRuns.filter(run => run.page === targetPhoto.page && !captionRuns.includes(run))) {
        const otherRight = run.x + widthOf(run);
        const otherTop = run.y - run.fontSize;
        const otherBottom = run.y + 1;
        assert.ok(box.right <= run.x || box.left >= otherRight || box.bottom <= otherTop || box.top >= otherBottom,
          `caption text must not overlap reel details or later report text: ${run.text}`);
      }
    }
  });

  test("PDF photos: unbroken flagged filenames stay within page and details bounds", async t => {
    const f = await fixture(t);
    const filename = `flaggedphotofilename${"x".repeat(220)}.jpg`;
    const targetImage = await sharp({
      create: { width: 61, height: 31, channels: 3, background: "gold" },
    }).jpeg().toBuffer();
    f.images.set(path.basename(f.flagged.objectStorageKey), targetImage);
    await db.update(photos).set({
      aisle: "3", section: "3", originalFilename: filename,
      createdAt: new Date("2024-01-04T00:00:00.000Z"),
    }).where(eq(photos.id, f.flagged.id));
    t.mock.method(pdfCloudPhotos, "open", async (_bucket: string, key: string) => {
      const image = f.images.get(path.basename(key));
      assert.ok(image, "only fixture photos should be read");
      return Readable.from([image]);
    });

    const response = await fetchPdf(`${f.baseUrl}/api/sessions/${f.sessionId}/export/pdf?quality=standard`);
    assert.equal(response.status, 200, await response.clone().text());
    const pdf = drawnImages(Buffer.from(await response.arrayBuffer()));
    const expectedTarget = await sharp(targetImage).resize(1600, 1200, {
      fit: "inside", withoutEnlargement: true,
    }).jpeg({ quality: 82 }).toBuffer();
    const targetImages = pdf.drawn.filter(image => image.hash === digest(expectedTarget));
    assert.ok(targetImages.length >= 2, "the flagged photo must appear in its section and flagged reels");
    const targetPhoto = targetImages.sort((a, b) => b.page - a.page)[0];

    const infoColumnX = targetPhoto.x + 280 + 14;
    const captionRuns = pdf.textRuns
      .filter(run => run.page === targetPhoto.page
        && run.fontSize === 5.5
        && run.x >= targetPhoto.x - 1
        && run.x < infoColumnX
        && run.y >= targetPhoto.y + targetPhoto.heightPoints - 1
        && run.y < 612)
      .sort((a, b) => a.y - b.y);
    assert.ok(captionRuns.length > 0, "the flagged filename must render below its photo");
    assert.ok(captionRuns.length >= 2, "the unbroken filename must wrap into measured lines");
    assert.ok(captionRuns.map(run => run.text).join("").includes(filename),
      "the complete unbroken filename must remain in the rendered caption");

    const pageHeight = 612;
    const pageWidth = 792;
    const margin = 36;
    const geometryDoc = new PDFDocument({ autoFirstPage: false });
    const widthOf = (run: typeof captionRuns[number]) => {
      geometryDoc.font("Helvetica").fontSize(run.fontSize);
      return geometryDoc.widthOfString(run.text);
    };
    geometryDoc.font("Helvetica").fontSize(5.5);
    assert.ok(geometryDoc.widthOfString(filename) > infoColumnX - targetPhoto.x,
      "the filename must exceed the available caption width");
    const captionBoxes = captionRuns.map(run => ({
      left: run.x, right: run.x + widthOf(run),
      top: run.y - run.fontSize, bottom: run.y + 1,
    }));
    for (const box of captionBoxes) {
      assert.ok(box.left >= 0 && box.right <= pageWidth, "caption text must stay within page width");
      assert.ok(box.top >= 0 && box.bottom <= pageHeight - margin,
        "caption text must stay within the page's bottom margin");
      assert.ok(box.right <= infoColumnX, "caption text must not enter the flagged information column");
      for (const photo of pdf.drawn.filter(image => image.page === targetPhoto.page)) {
        const photoRight = photo.x + photo.widthPoints;
        const photoBottom = photo.y + photo.heightPoints;
        if (photo === targetPhoto) {
          assert.ok(box.top >= photoBottom - 2, "flagged caption must begin below its photo");
          continue;
        }
        assert.ok(box.right <= photo.x || box.left >= photoRight || box.bottom <= photo.y || box.top >= photoBottom,
          "flagged caption text must not intersect another photo");
      }
      for (const run of pdf.textRuns.filter(run => run.page === targetPhoto.page && !captionRuns.includes(run))) {
        const otherRight = run.x + widthOf(run);
        const otherTop = run.y - run.fontSize;
        const otherBottom = run.y + 1;
        assert.ok(box.right <= run.x || box.left >= otherRight || box.bottom <= otherTop || box.top >= otherBottom,
          `flagged caption text must not overlap report details: ${run.text}`);
      }
    }
  });

  test("PDF photos: long flagged reasons keep details and following items within page bounds", async t => {
    const f = await fixture(t);
    const reason = Array.from({ length: 240 }, (_, index) => `reviewsegment${index + 1}`).join(" ");
    const [targetPin] = await db.select().from(pins).where(eq(pins.photoId, f.flagged.id));
    await db.update(photos).set({
      aisle: "2", section: "2", originalFilename: "Long-reason-target",
    }).where(eq(photos.id, f.flagged.id));
    await db.update(pins).set({
      flagReason: reason, wireDetails: "Long reason catalog", vendorCode: "Long reason vendor",
      reelCount: 2, footage: 160,
    }).where(eq(pins.id, targetPin.id));

    const fillerSpecs = [
      { aisle: "1", section: "1", label: "1", filename: "Before-long-reason", color: "green" },
      { aisle: "3", section: "3", label: "3", filename: "After-long-reason", color: "orange" },
    ] as const;
    const fillerImages: Buffer[] = [];
    for (const [index, filler] of fillerSpecs.entries()) {
      const objectStorageKey = `/uploads/${f.userId}-reason-layout-${index}.jpg`;
      const [photo] = await db.insert(photos).values({
        sessionId: f.sessionId, userId: f.userId, objectStorageKey,
        aisle: filler.aisle, section: filler.section, originalFilename: filler.filename,
      }).returning();
      const image = await sharp({
        create: { width: 61, height: 31, channels: 3, background: filler.color },
      }).jpeg().toBuffer();
      fillerImages.push(image);
      f.images.set(path.basename(objectStorageKey), image);
      await db.insert(pins).values({
        photoId: photo.id, xPercent: 50, yPercent: 50, label: filler.label,
        flagged: true, flagReason: "Short fixture reason", wireDetails: filler.filename,
        vendorCode: "Fixture vendor", reelCount: 1, footage: 10,
      });
    }

    t.mock.method(pdfCloudPhotos, "open", async (_bucket: string, key: string) => {
      const image = f.images.get(path.basename(key));
      assert.ok(image, "only the flagged reason layout photos should be read");
      return Readable.from([image]);
    });
    const response = await fetchPdf(`${f.baseUrl}/api/sessions/${f.sessionId}/export/pdf?quality=standard`);
    assert.equal(response.status, 200, await response.clone().text());
    const pdf = drawnImages(Buffer.from(await response.arrayBuffer()));
    const expectedTarget = await sharp(f.images.get(path.basename(f.flagged.objectStorageKey))!)
      .resize(1600, 1200, { fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 82 }).toBuffer();
    const targetPhoto = pdf.drawn
      .filter(image => image.hash === digest(expectedTarget))
      .sort((a, b) => b.page - a.page)[0];
    assert.ok(targetPhoto, "the long-reason flagged photo must be drawn");
    const pageHeight = 612;
    const margin = 36;
    const infoX = targetPhoto.x + 280 + 14;
    const infoColumnRuns = pdf.textRuns.filter(run => run.page === targetPhoto.page
      && run.x >= infoX - 1
      && run.x < 792 - margin
      && run.y >= targetPhoto.y);
    const infoRuns = infoColumnRuns.filter(run => Math.abs(run.x - infoX) < 1 && run.fontSize === 7);
    const catalogRun = infoRuns.find(run => run.text === "Catalog:");
    assert.ok(catalogRun, "entry details must be rendered after the reason");
    const reasonRuns = infoRuns.filter(run => run.y < catalogRun.y);
    assert.ok(reasonRuns.length >= 10, "the flag reason must wrap into multiple lines");
    assert.ok(reasonRuns.map(run => run.text).join(" ").replace(/\s+/g, " ").includes(reason),
      "the complete long reason must remain in the report");
    assert.ok(reasonRuns.every(run => run.y + 1 <= pageHeight - margin),
      "reason lines must remain within the page's bottom margin");
    assert.ok(reasonRuns.every(run => run.y - run.fontSize >= margin),
      "reason lines must remain within the page's top margin");
    const geometryDoc = new PDFDocument({ autoFirstPage: false });
    for (const run of [...reasonRuns, ...infoColumnRuns.filter(candidate => candidate.y >= catalogRun.y)]) {
      geometryDoc.font("Helvetica").fontSize(run.fontSize);
      const right = run.x + geometryDoc.widthOfString(run.text);
      assert.ok(run.x >= margin && right <= 792 - margin,
        "reason and entry detail text must remain within the page's horizontal bounds");
      assert.ok(run.y - run.fontSize >= margin && run.y + 1 <= pageHeight - margin,
        "reason and entry detail text must remain within the page's vertical bounds");
    }
    for (const label of ["Catalog:", "Vendor:", "Reels:", "Footage:", "Notes:"]) {
      const run = infoRuns.find(candidate => candidate.text === label);
      assert.ok(run, `${label} details must be present`);
      assert.ok(run.y > reasonRuns[reasonRuns.length - 1].y, `${label} must appear below the full reason`);
      assert.ok(run.y - run.fontSize >= margin && run.y + 1 <= pageHeight - margin,
        `${label} must remain within the page bounds`);
    }
    const detailBottom = Math.max(...infoRuns.map(run => run.y + 1));
    const nextItem = pdf.textRuns.find(run => run.page >= targetPhoto.page
      && run.text.includes("Aisle 3 / Section 3"));
    assert.ok(nextItem, "the flagged item after the long reason must be rendered");
    assert.ok(nextItem.page > targetPhoto.page || nextItem.y - 9 >= detailBottom,
      "the following item must start after the complete long-reason details");
    assert.ok(nextItem.y - 9 >= margin && nextItem.y + 1 <= pageHeight - margin,
      "the following item header must remain within page bounds");

    const expectedFollowing = await sharp(fillerImages[1]).resize(1600, 1200, {
      fit: "inside", withoutEnlargement: true,
    }).jpeg({ quality: 82 }).toBuffer();
    const followingPhoto = pdf.drawn.find(image => image.hash === digest(expectedFollowing)
      && image.page >= targetPhoto.page);
    assert.ok(followingPhoto, "the following flagged photo must appear after the long-reason item");
    assert.ok(followingPhoto.y >= margin && followingPhoto.y + followingPhoto.heightPoints <= pageHeight - margin,
      "the following flagged photo must remain within page bounds");
    assert.ok(followingPhoto.page > targetPhoto.page || followingPhoto.y >= detailBottom,
      "the following flagged photo must not overlap the long-reason details");
  });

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
    test(`PDF photos: mixed readable/${failure} photos fail direct and background exports explicitly`, { timeout: 45_000 }, async t => {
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
      const directFailure = (await direct.json()).failure;
      assert.equal(directFailure.code, "PHOTO_UNAVAILABLE");
      assert.equal(directFailure.photoId, f.detail.id);
      const message = directFailure.message;
      assert.match(message, new RegExp(`report photo ${f.detail.id}`));
      assert.match(message, /Retry.*replace or remove/);
      assert.doesNotMatch(message, /private storage|uploads/);
      const assertSafePhotoError = (error: string) => {
        assert.match(error, new RegExp(`report photo ${f.detail.id}`));
        assert.match(error, /Retry.*replace or remove/);
        assert.doesNotMatch(error, /private storage|uploads|objects/i);
        assert.ok(!error.includes(f.detail.objectStorageKey), "private storage key must not be returned");
      };
      assertSafePhotoError(message);
      for (const quality of ["standard", "full"] as const) {
        const start = await fetchPdf(`${url}/start`, { method: "POST" });
        assert.equal(start.status, 200);
        const { jobId } = await start.json();
        assert.equal((await fetchPdf(`${url}?jobId=${jobId}&quality=${quality}`)).status, 200);
        let progress: any;
        const deadline = Date.now() + 15_000;
        do {
          progress = await (await fetchPdf(`${url}/progress/${jobId}`)).json();
          if (!progress.complete) await new Promise(resolve => setTimeout(resolve, 20));
        } while (!progress.complete && Date.now() < deadline);
        assert.equal(progress.complete, true);
        assert.deepEqual(progress.failure, directFailure);
        assertSafePhotoError(progress.failure.message);
        const download = await fetchPdf(`${url}/download/${jobId}`);
        assert.equal(download.status, 500);
        const downloadFailure = (await download.json()).failure;
        assert.deepEqual(downloadFailure, progress.failure, `${quality} progress and download failures must agree`);
        assertSafePhotoError(downloadFailure.message);
      }
      assert.ok(Date.now() - started < 3 * PDF_PHOTO_READ_TIMEOUT_MS + 6_000);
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
