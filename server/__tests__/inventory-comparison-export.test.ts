import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Writable } from "node:stream";
import { describe, it, test, type TestContext } from "node:test";
import { inflateSync } from "node:zlib";
import express from "express";
import ExcelJS from "exceljs";
import { eq } from "drizzle-orm";
import { db, pool } from "../db";
import { storage } from "../storage";
import { registerRoutes } from "../routes";
import { authStorage } from "../replit_integrations/auth";
import { pdfOutputStorage } from "../lib/pdfOutput";
import { objectStorageClient } from "../replit_integrations/object_storage";
import {
  countingSessions,
  entries,
  sessionInventoryFiles,
  userSettings,
} from "../../shared/schema";
import { users } from "../../shared/models/auth";
import {
  loadSessionInventoryComparison,
  sortPdfTallyLocations,
} from "../lib/inventoryComparisonExport";
import type { SessionInventoryFileInfo } from "../lib/sessionInventoryFiles";

const E2E_HEADERS = { "x-replit-e2e": "1" };

function extractPdfText(pdf: Buffer): { fullText: string; pageTexts: string[] } {
  const pages = extractPdfPageGeometry(pdf);
  const pageTexts = pages.map((p) => p.text);
  return { fullText: pageTexts.join("\n"), pageTexts };
}

interface PdfLinkRect {
  destination: string;
  rect: [number, number, number, number];
}

interface PdfUnderlineStroke {
  x1: number;
  x2: number;
  y: number;
  lineWidth: number;
}

interface PdfTextRun {
  text: string;
  x: number;
  y: number;
}

interface PdfPageGeometry {
  pageId: number;
  pageHeight: number;
  text: string;
  textRuns: PdfTextRun[];
  links: PdfLinkRect[];
  underlines: PdfUnderlineStroke[];
}

function extractPdfPageGeometry(pdf: Buffer): PdfPageGeometry[] {
  const objects = new Map<number, string>();
  for (const match of pdf.toString("latin1").matchAll(/(?:^|\n)(\d+) 0 obj\r?\n([\s\S]*?)\r?\nendobj/g)) {
    objects.set(Number(match[1]), match[2]);
  }
  const stream = (object: string) => {
    const start = /stream\r?\n/.exec(object)!;
    const size = Number(/\/Length\s+(\d+)/.exec(object)![1]);
    return Buffer.from(object.slice(start.index + start[0].length, start.index + start[0].length + size), "latin1");
  };
  const pages = [...objects.entries()]
    .filter(([, page]) => /\/Type\s*\/Page\b/.test(page))
    .sort(([a], [b]) => a - b);

  const result: PdfPageGeometry[] = [];
  for (const [pageId, page] of pages) {
    const mediaBox = page.match(/\/MediaBox\s*\[\s*[0-9.-]+\s+[0-9.-]+\s+[0-9.-]+\s+([0-9.-]+)\s*\]/);
    const pageHeight = mediaBox ? Number(mediaBox[1]) : 612;
    const contents = /\/Contents\s+(\[[^\]]+\]|\d+ 0 R)/.exec(page)?.[1];
    let text = "";
    const textRuns: PdfTextRun[] = [];
    const underlines: PdfUnderlineStroke[] = [];
    if (contents) {
      const ops = [...contents.matchAll(/(\d+) 0 R/g)]
        .map((ref) => {
          const content = objects.get(Number(ref[1]))!;
          return (/\/FlateDecode/.test(content) ? inflateSync(stream(content)) : stream(content)).toString("latin1");
        })
        .join("\n");
      text = [...ops.matchAll(/<([0-9a-f]+)>/gi)]
        .map((m) => Buffer.from(m[1], "hex").toString("latin1"))
        .join("");

      for (const block of ops.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) {
        const body = block[1];
        const textValue = [...body.matchAll(/<([0-9a-f]+)>/gi)]
          .map((match) => Buffer.from(match[1], "hex").toString("latin1"))
          .join("");
        const matrix = [...body.matchAll(
          /([-+0-9.]+)\s+([-+0-9.]+)\s+([-+0-9.]+)\s+([-+0-9.]+)\s+([-+0-9.]+)\s+([-+0-9.]+)\s+Tm/g,
        )].at(-1);
        if (!textValue || !matrix) continue;
        textRuns.push({
          text: textValue,
          x: Number(matrix[5]),
          y: Number(matrix[6]),
        });
      }

      // Parse horizontal strokes emitted as: q ... x1 y1 m x2 y2 l ... <w> w ... S Q
      const strokePattern = /([0-9.-]+)\s+([0-9.-]+)\s+m\s+([0-9.-]+)\s+([0-9.-]+)\s+l\s+([0-9.-]+)\s+w[\s\S]*?\bS\b/g;
      for (const m of ops.matchAll(strokePattern)) {
        const x1 = Number(m[1]);
        const y1 = Number(m[2]);
        const x2 = Number(m[3]);
        const y2 = Number(m[4]);
        const lineWidth = Number(m[5]);
        if (Math.abs(y1 - y2) < 0.01 && Math.abs(lineWidth - 0.35) < 0.01 && x2 > x1) {
          underlines.push({ x1, x2, y: y1, lineWidth });
        }
      }
    }

    const links: PdfLinkRect[] = [];
    const annots = page.match(/\/Annots\s*\[([\s\S]*?)\]/)?.[1] || "";
    for (const annotMatch of annots.matchAll(/(\d+)\s+0\s+R/g)) {
      const annotation = objects.get(Number(annotMatch[1])) || "";
      if (!/\/Subtype\s*\/Link\b/.test(annotation)) continue;
      const actionId = Number(annotation.match(/\/A\s+(\d+)\s+0\s+R/)?.[1]);
      const action = objects.get(actionId) || "";
      const destination = action.match(/\/D\s*\(([^)]*)\)/)?.[1];
      if (!destination) continue;
      const rectParts = (annotation.match(/\/Rect\s*\[([^\]]+)\]/)?.[1] || "")
        .trim()
        .split(/\s+/)
        .map(Number);
      if (rectParts.length === 4 && rectParts.every(Number.isFinite)) {
        links.push({
          destination,
          rect: [rectParts[0], rectParts[1], rectParts[2], rectParts[3]],
        });
      }
    }

    result.push({ pageId, pageHeight, text, textRuns, links, underlines });
  }
  return result;
}

describe("loadSessionInventoryComparison unit behavior", () => {
  const tally = [
    { catalog: "THHN-12", vendorCode: "SW", totalReels: 2, totalFootage: 1000 },
    { catalog: "THHN-10", vendorCode: "ENC", totalReels: 3, totalFootage: 1500 },
    { catalog: "ONLY-SESSION", vendorCode: "SW", totalReels: 1, totalFootage: 250 },
  ];

  it("returns null when no inventory file is saved", async () => {
    const result = await loadSessionInventoryComparison(1, tally, {
      getFile: async () => undefined,
      readBytes: async () => null,
    });
    assert.equal(result, null);
  });

  it("returns null gracefully when storage object is missing, size mismatches, or file is corrupt", async () => {
    const baseMeta: SessionInventoryFileInfo = {
      sessionId: 1,
      objectPath: "/inventory-comparison/missing",
      originalFilename: "stock.csv",
      fileSize: 42,
      updatedByUserId: "user-1",
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const missing = await loadSessionInventoryComparison(1, tally, {
      getFile: async () => baseMeta,
      readBytes: async () => null,
      logError: () => {},
    });
    assert.equal(missing, null);

    const wrongSize = await loadSessionInventoryComparison(1, tally, {
      getFile: async () => baseMeta,
      readBytes: async () => Buffer.from("Catalog,Stock\nTHHN-12,1000\n"),
      logError: () => {},
    });
    assert.equal(wrongSize, null);

    const corruptBytes = Buffer.from("not a valid zip archive");
    const corrupt = await loadSessionInventoryComparison(1, tally, {
      getFile: async () => ({
        ...baseMeta,
        originalFilename: "broken.xlsx",
        fileSize: corruptBytes.length,
      }),
      readBytes: async () => corruptBytes,
      logError: () => {},
    });
    assert.equal(corrupt, null);

    const headerOnlyBytes = Buffer.from("Catalog,Vendor,Stock\n");
    const headerOnly = await loadSessionInventoryComparison(1, tally, {
      getFile: async () => ({
        ...baseMeta,
        originalFilename: "empty-rows.csv",
        fileSize: headerOnlyBytes.length,
      }),
      readBytes: async () => headerOnlyBytes,
      logError: () => {},
    });
    assert.equal(headerOnly, null);
  });

  it("propagates abort cancellation instead of swallowing it", async () => {
    const controller = new AbortController();
    controller.abort(new Error("cancelled"));
    await assert.rejects(
      () =>
        loadSessionInventoryComparison(1, tally, {
          getFile: async () => undefined,
          readBytes: async () => null,
          signal: controller.signal,
        }),
      /cancelled/,
    );
  });

  it("computes accurate matches, discrepancies, and unmatched rows with and without a reel-count column", async () => {
    const withReelsCsv = Buffer.from(
      [
        "Catalog,Vendor Code,Reel Count,Footage",
        "THHN-12,SW,2,1000",
        "THHN-10,ENC,4,1500",
        "ONLY-INV,SW,1,600",
      ].join("\n"),
    );
    const withReels = await loadSessionInventoryComparison(1, tally, {
      getFile: async () => ({
        sessionId: 1,
        objectPath: "/inventory-comparison/with-reels",
        originalFilename: "master-reels.csv",
        fileSize: withReelsCsv.length,
        updatedByUserId: "user-1",
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      readBytes: async () => withReelsCsv,
    });
    assert.ok(withReels);
    assert.equal(withReels.filename, "master-reels.csv");
    assert.equal(withReels.hasReelCountColumn, true);
    assert.equal(withReels.uploadedRowCount, 3);
    assert.deepEqual(withReels.summary, { matched: 1, discrepancies: 1, unmatched: 2 });
    assert.equal(withReels.rows.length, 4);
    assert.equal(withReels.rows[0].status, "match");
    assert.equal(withReels.rows[1].status, "discrepancy");
    assert.equal(withReels.rows[1].invReelCount, 4);
    assert.equal(withReels.rows[2].status, "unmatched");
    assert.equal(withReels.rows[3].catalog, "ONLY-INV");
    assert.equal(withReels.rows[3].status, "unmatched");
    assert.equal(withReels.rows[3].invFootage, 600);

    const noReelsCsv = Buffer.from(
      [
        "Catalog,Vendor,Stock",
        "THHN-12,SW,1000",
        "THHN-10,ENC,1200",
        "ONLY-INV,SW,600",
      ].join("\n"),
    );
    const noReels = await loadSessionInventoryComparison(1, tally, {
      getFile: async () => ({
        sessionId: 1,
        objectPath: "/inventory-comparison/no-reels",
        originalFilename: "stock-only.csv",
        fileSize: noReelsCsv.length,
        updatedByUserId: "user-1",
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
      readBytes: async () => noReelsCsv,
    });
    assert.ok(noReels);
    assert.equal(noReels.hasReelCountColumn, false);
    assert.deepEqual(noReels.summary, { matched: 1, discrepancies: 1, unmatched: 2 });
    assert.equal(noReels.rows[0].invReelCount, undefined);
  });

  it("reconciles unambiguous 0/O and case-insensitive catalog mismatches in exported rows and summary counts", async () => {
    const csv = Buffer.from(
      [
        "Catalog,Vendor,Stock",
        "THHN3500R2500,COP,2500",
        "se00w124bk1000,cop,1000",
      ].join("\n"),
    );
    const comparison = await loadSessionInventoryComparison(
      1,
      [
        { catalog: "THHN350OR2500", vendorCode: "COP", totalReels: 1, totalFootage: 2500 },
        { catalog: "SEOOW124BK1000", vendorCode: "COP", totalReels: 1, totalFootage: 800 },
      ],
      {
        getFile: async () => ({
          sessionId: 1,
          objectPath: "/inventory-comparison/zero-o-fallback",
          originalFilename: "erp-stock.csv",
          fileSize: csv.length,
          updatedByUserId: "user-1",
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
        readBytes: async () => csv,
      },
    );

    assert.ok(comparison);
    assert.equal(comparison.rows.length, 2);
    assert.equal(comparison.rows[0].catalog, "THHN350OR2500");
    assert.equal(comparison.rows[0].vendorCode, "COP");
    assert.equal(comparison.rows[0].status, "match");
    assert.equal(comparison.rows[0].invFootage, 2500);
    assert.equal(comparison.rows[1].catalog, "SEOOW124BK1000");
    assert.equal(comparison.rows[1].status, "discrepancy");
    assert.equal(comparison.rows[1].invFootage, 1000);
    assert.deepEqual(comparison.summary, { matched: 1, discrepancies: 1, unmatched: 0 });
  });

  it("filters out all-zero rows and sorts flat alphabetically when PDF options are enabled", async () => {
    const csv = Buffer.from(
      [
        "Catalog,Vendor Code,Reel Count,Footage",
        "ZETA-500,SW,1,500",
        "ZERO-ONLY,SW,0,0",
        "ALPHA-100,ENC,2,1000",
        "THHN-12,SW,2,1000",
        "THHN-10,ENC,1,1000",
      ].join("\n"),
    );
    const comparison = await loadSessionInventoryComparison(
      1,
      tally,
      {
        getFile: async () => ({
          sessionId: 1,
          objectPath: "/inventory-comparison/pdf-options",
          originalFilename: "zero-filter.csv",
          fileSize: csv.length,
          updatedByUserId: "user-1",
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
        readBytes: async () => csv,
      },
      { filterZeroRows: true, sortAlphabetically: true },
    );

    assert.ok(comparison);
    assert.equal(comparison.uploadedRowCount, 5);
    assert.ok(!comparison.rows.some((r) => r.catalog === "ZERO-ONLY"), "all-zero inventory row is omitted");
    assert.deepEqual(
      comparison.rows.map((r) => r.catalog),
      ["ALPHA-100", "ONLY-SESSION", "THHN-10", "THHN-12", "ZETA-500"],
    );
    assert.deepEqual(comparison.summary, { matched: 1, discrepancies: 1, unmatched: 3 });
    assert.deepEqual(comparison.varianceSummary, {
      positiveVariances: 1,
      negativeVariances: 0,
      matched: 1,
    });
  });

  it("sorts PDF tally locations numerically-aware by aisle and section", () => {
    const sorted = sortPdfTallyLocations([
      { text: "10-2", aisle: "10", section: "2", destination: "d1" },
      { text: "2-10", aisle: "2", section: "10", destination: "d2" },
      { text: "2-2", aisle: "2", section: "2", destination: "d3" },
      { text: "A-10", aisle: "A", section: "10", destination: "d4" },
      { text: "A-2", aisle: "A", section: "2", destination: "d5" },
    ]);
    assert.deepEqual(
      sorted.map((l) => l.text),
      ["2-2", "2-10", "10-2", "A-2", "A-10"],
    );
  });
});

async function buildExportFixture(t: TestContext, options?: { unit?: "feet" | "meters" }) {
  const userId = `inv-export-user-${randomUUID()}`;
  const storedObjects = new Map<string, Buffer>();
  const pdfFixtureObjects = new Map<string, Buffer>();
  const pdfFixtureNames = new Map<string, string>();
  let pdfFixtureBase = "";

  const originalPrivateDir = process.env.PRIVATE_OBJECT_DIR;
  process.env.PRIVATE_OBJECT_DIR = "/test-bucket/private";

  const originalBucket = objectStorageClient.bucket.bind(objectStorageClient);
  (objectStorageClient as any).bucket = (_bucketName: string) => ({
    file(objectName: string) {
      return {
        async exists() {
          return [storedObjects.has(objectName)];
        },
        async download() {
          const buf = storedObjects.get(objectName);
          if (!buf) throw new Error("ENOENT");
          return [buf];
        },
        async save(bytes: Buffer) {
          storedObjects.set(objectName, Buffer.from(bytes));
        },
        async delete() {
          storedObjects.delete(objectName);
        },
      };
    },
  });

  const originalPdfOutputStorage = { ...pdfOutputStorage };
  Object.assign(pdfOutputStorage, {
    key: () => `/test-bucket/private/pdf-exports/${randomUUID()}.pdf`,
    open(key: string, filename: string) {
      const chunks: Buffer[] = [];
      return new Writable({
        write(chunk, _enc, callback) {
          chunks.push(Buffer.from(chunk));
          callback();
        },
        final(callback) {
          pdfFixtureObjects.set(key, Buffer.concat(chunks));
          pdfFixtureNames.set(key, filename);
          callback();
        },
      });
    },
    async verify(key: string, bytes: number) {
      assert.equal(pdfFixtureObjects.get(key)?.length, bytes);
    },
    async remove(key: string) {
      pdfFixtureObjects.delete(key);
      pdfFixtureNames.delete(key);
    },
    async grant(key: string) {
      return `${pdfFixtureBase}/__fixture-pdf/${encodeURIComponent(key)}`;
    },
  });

  const testUser = {
    id: userId,
    clerkIdentityId: userId,
    email: `${userId}@example.com`,
    firstName: "Export",
    lastName: "Tester",
    approved: true,
    rejected: false,
    role: "Admin" as const,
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
  authStorage.getUserByClerkUserId = async (clerkUserId: string) =>
    clerkUserId === userId ? (testUser as any) : originalGetUserByClerkId.call(authStorage, clerkUserId);
  authStorage.getUser = async (lookupUserId: string) =>
    lookupUserId === userId ? (testUser as any) : originalGetUser.call(authStorage, lookupUserId);

  await db.insert(users).values({
    id: userId,
    clerkIdentityId: userId,
    email: `${userId}@example.com`,
    firstName: "Export",
    lastName: "Tester",
    approved: true,
    role: "Admin",
  });

  if (options?.unit) {
    await db.insert(userSettings).values({
      userId,
      defaultUnit: options.unit,
    });
  }

  const [session] = await db
    .insert(countingSessions)
    .values({
      userId,
      name: "Inventory Export Session",
      location: "Warehouse A",
      status: "active",
    })
    .returning();

  await db.insert(entries).values([
    {
      sessionId: session.id,
      userId,
      aisle: "1",
      section: "A",
      reelTag: "THHN12",
      manufacturer: "SW",
      reelCount: 2,
      footage: 1000,
    },
    {
      sessionId: session.id,
      userId,
      aisle: "1",
      section: "B",
      reelTag: "THHN10",
      manufacturer: "ENC",
      reelCount: 3,
      footage: 1500,
    },
    {
      sessionId: session.id,
      userId,
      aisle: "2",
      section: "A",
      reelTag: "ONLY-SESSION",
      manufacturer: "SW",
      reelCount: 1,
      footage: 500,
    },
  ]);

  const app = express();
  app.get("/__fixture-pdf/:key", (req, res) => {
    const bytes = pdfFixtureObjects.get(req.params.key);
    if (!bytes) return res.status(404).end();
    res.attachment(pdfFixtureNames.get(req.params.key) ?? "fixture.pdf").type("application/pdf").send(bytes);
  });
  app.use((req, _res, next) => {
    (req as any).auth = Object.assign(
      () => ({
        userId,
        sessionClaims: { sub: userId },
        tokenType: "session_token",
      }),
      { [Symbol.for("@clerk/express.auth")]: true },
    );
    next();
  });
  const server = http.createServer(app);
  await registerRoutes(server, app);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  pdfFixtureBase = baseUrl;

  const saveInventory = async (filename: string, bytes: Buffer | null, overrideFileSize?: number) => {
    const objectPath = `/inventory-comparison/${randomUUID()}`;
    const objectName = `private/${objectPath.replace(/^\/+/, "")}`;
    if (bytes !== null) {
      storedObjects.set(objectName, Buffer.from(bytes));
    }
    await storage.replaceSessionInventoryFile(session.id, {
      objectPath,
      originalFilename: filename,
      fileSize: overrideFileSize ?? bytes?.length ?? 128,
      updatedByUserId: userId,
    });
    return { objectPath, objectName };
  };

  t.after(async () => {
    authStorage.getUserByClerkUserId = originalGetUserByClerkId;
    authStorage.getUser = originalGetUser;
    Object.assign(pdfOutputStorage, originalPdfOutputStorage);
    (objectStorageClient as any).bucket = originalBucket;
    if (originalPrivateDir === undefined) {
      delete process.env.PRIVATE_OBJECT_DIR;
    } else {
      process.env.PRIVATE_OBJECT_DIR = originalPrivateDir;
    }
    if (server.listening) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    await pool.query("DELETE FROM pdf_export_jobs WHERE user_id = $1", [userId]);
    await db.delete(sessionInventoryFiles).where(eq(sessionInventoryFiles.sessionId, session.id));
    await db.delete(countingSessions).where(eq(countingSessions.id, session.id));
    await db.delete(userSettings).where(eq(userSettings.userId, userId));
    await db.delete(users).where(eq(users.id, userId));
  });

  return { baseUrl, sessionId: session.id, userId, storedObjects, saveInventory };
}

async function fetchExplodedPdf(baseUrl: string, sessionId: number): Promise<Buffer> {
  const base = `${baseUrl}/api/sessions/${sessionId}/export/pdf`;
  const startRes = await fetch(`${base}/exploded/start?quality=standard`, {
    method: "POST",
    headers: E2E_HEADERS,
  });
  assert.equal(startRes.status, 200, await startRes.clone().text());
  const { jobId } = (await startRes.json()) as { jobId: string };
  const triggerRes = await fetch(`${base}/exploded?jobId=${jobId}`, { headers: E2E_HEADERS });
  assert.equal(triggerRes.status, 200);

  const deadline = Date.now() + 20_000;
  let progress: any;
  while (Date.now() < deadline) {
    progress = await (await fetch(`${base}/progress/${jobId}`, { headers: E2E_HEADERS })).json();
    if (progress.complete) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(progress?.complete, true, "exploded PDF job must complete");
  assert.equal(progress?.failure, null, JSON.stringify(progress));

  const downloadRes = await fetch(`${base}/download/${jobId}`, { headers: E2E_HEADERS });
  assert.equal(downloadRes.status, 200);
  return Buffer.from(await downloadRes.arrayBuffer());
}

test("PDF (standard & exploded) and Excel exports include Inventory Comparison with reel-count column", { timeout: 30_000 }, async (t) => {
  const fixture = await buildExportFixture(t);
  const csvBytes = Buffer.from(
    [
      "Catalog,Vendor Code,Reel Count,Footage",
      "THHN12,SW,2,1000",
      "THHN10,ENC,5,1500",
      "=HYPERLINK(\"bad\"),SW,1,750",
    ].join("\n"),
  );
  await fixture.saveInventory("warehouse-master.csv", csvBytes);

  // 1. Standard PDF (unified Final Results)
  const pdfRes = await fetch(`${fixture.baseUrl}/api/sessions/${fixture.sessionId}/export/pdf`, {
    headers: E2E_HEADERS,
  });
  assert.equal(pdfRes.status, 200);
  const standardPdf = extractPdfText(Buffer.from(await pdfRes.arrayBuffer()));
  const tallyIdx = standardPdf.fullText.indexOf("Final Results");
  const auditIdx = standardPdf.fullText.indexOf("Audit Trail:");
  assert.ok(tallyIdx >= 0, "standard PDF has unified Final Results section");
  assert.ok(auditIdx > tallyIdx, "Final Results appears before Audit Trail");
  assert.ok(!standardPdf.fullText.includes("Summary Totals"), "legacy Summary Totals section is replaced");
  assert.ok(!standardPdf.fullText.includes("Session Count Tally"), "legacy Session Count Tally heading is replaced");

  const tallySection = standardPdf.fullText.slice(tallyIdx, auditIdx);
  assert.ok(tallySection.includes("Total reels"));
  assert.ok(tallySection.includes("Total footage (ft)"));
  assert.ok(tallySection.includes("Catalog/vendor rows"));
  assert.ok(tallySection.includes("Positive Variances: 0"));
  assert.ok(tallySection.includes("Negative Variances: 1"));
  assert.ok(tallySection.includes("Matched: 1"));
  assert.ok(tallySection.includes("Inventory Comparison: warehouse-master.csv"));
  assert.ok(tallySection.includes("3 rows"));
  assert.ok(tallySection.includes("1 matched"));
  assert.ok(tallySection.includes("1 discrepancies"));
  assert.ok(tallySection.includes("2 unmatched"));
  assert.ok(tallySection.includes("Total Footage Found (ft)"));
  assert.ok(tallySection.includes("Inv. Reels"));
  assert.ok(tallySection.includes("Inv. Footage (ft)"));
  assert.ok(tallySection.includes("Variance"));
  assert.ok(tallySection.includes("Location"));
  assert.ok(tallySection.includes("Match"));
  assert.ok(tallySection.includes("Under"));
  assert.ok(tallySection.includes("-2 reels"));
  assert.ok(tallySection.includes("Unmatched"));
  assert.ok(tallySection.includes("750 ft"));
  assert.ok(tallySection.includes("GRAND TOTAL"));

  // 2. Exploded PDF (unified Final Results)
  const explodedBuf = await fetchExplodedPdf(fixture.baseUrl, fixture.sessionId);
  const explodedPdf = extractPdfText(explodedBuf);
  const expTallyIdx = explodedPdf.fullText.indexOf("Final Results");
  const expAuditIdx = explodedPdf.fullText.indexOf("Audit Trail:");
  assert.ok(expTallyIdx >= 0 && expAuditIdx > expTallyIdx, "exploded PDF places unified Final Results before Audit Trail");
  assert.ok(!explodedPdf.fullText.includes("Summary Totals"), "exploded PDF replaces legacy Summary Totals heading");
  assert.ok(!explodedPdf.fullText.includes("Session Count Tally"), "exploded PDF replaces legacy Session Count Tally heading");
  assert.ok(explodedPdf.fullText.includes("Inventory Comparison: warehouse-master.csv"));
  assert.ok(explodedPdf.fullText.includes("Inv. Reels"));
  assert.ok(explodedPdf.fullText.includes("Negative Variances: 1"));

  // 3. Excel export (unaffected)
  const xlRes = await fetch(`${fixture.baseUrl}/api/sessions/${fixture.sessionId}/export/excel`, {
    headers: E2E_HEADERS,
  });
  assert.equal(xlRes.status, 200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await xlRes.arrayBuffer());
  const icWs = wb.getWorksheet("Inventory Comparison");
  assert.ok(icWs, "Excel workbook includes Inventory Comparison worksheet");

  assert.equal(icWs.getRow(1).getCell(1).value, "Inventory Comparison");
  assert.match(String(icWs.getRow(3).getCell(2).value), /warehouse-master\.csv/);
  assert.equal(icWs.getRow(4).getCell(1).value, "Matched: 1");
  assert.equal(icWs.getRow(4).getCell(2).value, "Discrepancies: 1");
  assert.equal(icWs.getRow(4).getCell(3).value, "Unmatched: 2");

  const headers = [1, 2, 3, 4, 5, 6, 7].map((c) => icWs.getRow(6).getCell(c).value);
  assert.deepEqual(headers, [
    "Catalog",
    "Vendor Code",
    "Session Reels",
    "Session Footage (ft)",
    "Inv. Reels",
    "Inv. Footage (ft)",
    "Status",
  ]);

  const rows: unknown[][] = [];
  for (let r = 7; r <= icWs.rowCount; r++) {
    rows.push([1, 2, 3, 4, 5, 6, 7].map((c) => icWs.getRow(r).getCell(c).value));
  }
  assert.equal(rows.length, 4);
  assert.deepEqual(
    rows.find((r) => r[0] === "THHN12"),
    ["THHN12", "SW", 2, 1000, 2, 1000, "Match"],
  );
  assert.deepEqual(
    rows.find((r) => r[0] === "THHN10"),
    ["THHN10", "ENC", 3, 1500, 5, 1500, "Discrepancy"],
  );
  assert.deepEqual(
    rows.find((r) => r[0] === "ONLY-SESSION"),
    ["ONLY-SESSION", "SW", 1, 500, "—", "—", "Unmatched"],
  );
  // Formula-injection neutralization on inventory-only unmatched row
  assert.deepEqual(
    rows.find((r) => String(r[0]).includes("HYPERLINK")),
    ["'=HYPERLINK(\"bad\")", "SW", "—", "—", 1, 750, "Unmatched"],
  );
});

test("PDF and Excel exports omit Inv. Reels column when spreadsheet has no reel-count column and respect metric unit", { timeout: 30_000 }, async (t) => {
  const fixture = await buildExportFixture(t, { unit: "meters" });

  // Build an .xlsx inventory file without a reel-count column
  const invWb = new ExcelJS.Workbook();
  const invSheet = invWb.addWorksheet("Stock");
  invSheet.addRow(["Catalog", "Vendor", "Stock"]);
  invSheet.addRow(["THHN12", "SW", 1000]);
  invSheet.addRow(["THHN10", "ENC", 1200]);
  invSheet.addRow(["EXTRA-CAT", "SW", 500]);
  const xlsxBuf = Buffer.from(await invWb.xlsx.writeBuffer());
  await fixture.saveInventory("stock-only.xlsx", xlsxBuf);

  const pdfRes = await fetch(`${fixture.baseUrl}/api/sessions/${fixture.sessionId}/export/pdf`, {
    headers: E2E_HEADERS,
  });
  assert.equal(pdfRes.status, 200);
  const pdf = extractPdfText(Buffer.from(await pdfRes.arrayBuffer()));
  assert.ok(pdf.fullText.includes("Final Results"));
  assert.ok(pdf.fullText.includes("Inventory Comparison: stock-only.xlsx"));
  assert.ok(!pdf.fullText.includes("Inv. Reels"), "Inv. Reels column must be omitted when spreadsheet has no reel-count column");
  assert.ok(pdf.fullText.includes("Total Footage Found (m)"));
  assert.ok(pdf.fullText.includes("Inv. Footage (m)"));
  assert.ok(pdf.fullText.includes("Positive Variances: 1"));
  assert.ok(pdf.fullText.includes("Negative Variances: 0"));
  assert.ok(pdf.fullText.includes("Matched: 1"));
  assert.ok(pdf.fullText.includes("1 matched"));
  assert.ok(pdf.fullText.includes("1 discrepancies"));
  assert.ok(pdf.fullText.includes("2 unmatched"));
  assert.ok(pdf.fullText.includes("Over"));
  assert.ok(pdf.fullText.includes("+91 m"));

  const xlRes = await fetch(`${fixture.baseUrl}/api/sessions/${fixture.sessionId}/export/excel`, {
    headers: E2E_HEADERS,
  });
  assert.equal(xlRes.status, 200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(await xlRes.arrayBuffer());
  const icWs = wb.getWorksheet("Inventory Comparison");
  assert.ok(icWs);

  const headers = [1, 2, 3, 4, 5, 6].map((c) => icWs.getRow(6).getCell(c).value);
  assert.deepEqual(headers, [
    "Catalog",
    "Vendor Code",
    "Session Reels",
    "Session Footage (m)",
    "Inv. Footage (m)",
    "Status",
  ]);
  assert.equal(icWs.getRow(6).getCell(7).value, null);

  // 1000 ft * 0.3048 = 305 m
  const thhn12Row = Array.from({ length: icWs.rowCount - 6 }, (_, i) =>
    [1, 2, 3, 4, 5, 6].map((c) => icWs.getRow(7 + i).getCell(c).value),
  ).find((r) => r[0] === "THHN12");
  assert.deepEqual(thhn12Row, ["THHN12", "SW", 2, 305, 305, "Match"]);
});

for (const displayUnit of ["feet", "meters"] as const) {
  test(`PDF and Excel exports compare meter-denominated inventory in ${displayUnit}`, { timeout: 30_000 }, async (t) => {
    const fixture = await buildExportFixture(t, { unit: displayUnit });
    const inventory = Buffer.from([
      "Catalog,Vendor Code,Reel Count,Meters",
      "THHN12,SW,2,304.8",
    ].join("\n"));
    await fixture.saveInventory("meter-stock.csv", inventory);

    const displayedFootage = displayUnit === "feet" ? 1000 : 305;
    const unitLabel = displayUnit === "feet" ? "ft" : "m";

    const pdfRes = await fetch(`${fixture.baseUrl}/api/sessions/${fixture.sessionId}/export/pdf`, {
      headers: E2E_HEADERS,
    });
    assert.equal(pdfRes.status, 200);
    const pdf = extractPdfText(Buffer.from(await pdfRes.arrayBuffer()));
    assert.ok(pdf.fullText.includes(`Total Footage Found (${unitLabel})`));
    assert.ok(pdf.fullText.includes(`Inv. Footage (${unitLabel})`));
    assert.ok(pdf.fullText.includes("1 matched"));
    assert.ok(pdf.fullText.includes("THHN12"));
    assert.ok(pdf.fullText.includes(`${displayedFootage.toLocaleString()} ${unitLabel}`));
    assert.ok(pdf.fullText.includes("Match"));

    const xlRes = await fetch(`${fixture.baseUrl}/api/sessions/${fixture.sessionId}/export/excel`, {
      headers: E2E_HEADERS,
    });
    assert.equal(xlRes.status, 200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await xlRes.arrayBuffer());
    const icWs = wb.getWorksheet("Inventory Comparison");
    assert.ok(icWs);
    assert.deepEqual(
      [1, 2, 3, 4, 5, 6, 7].map((column) => icWs.getRow(6).getCell(column).value),
      [
        "Catalog",
        "Vendor Code",
        "Session Reels",
        `Session Footage (${unitLabel})`,
        "Inv. Reels",
        `Inv. Footage (${unitLabel})`,
        "Status",
      ],
    );
    assert.deepEqual(
      [1, 2, 3, 4, 5, 6, 7].map((column) => icWs.getRow(7).getCell(column).value),
      ["THHN12", "SW", 2, displayedFootage, 2, displayedFootage, "Match"],
    );
  });
}

test("PDF and Excel exports omit Inventory Comparison when no file is uploaded or when saved file is missing/unreadable", { timeout: 30_000 }, async (t) => {
  const fixture = await buildExportFixture(t);

  // Case A: No inventory file uploaded
  const pdfNoFileRes = await fetch(`${fixture.baseUrl}/api/sessions/${fixture.sessionId}/export/pdf`, {
    headers: E2E_HEADERS,
  });
  assert.equal(pdfNoFileRes.status, 200);
  const pdfNoFile = extractPdfText(Buffer.from(await pdfNoFileRes.arrayBuffer()));
  assert.ok(pdfNoFile.fullText.includes("Final Results"));
  assert.ok(pdfNoFile.fullText.includes("Total Footage Found (ft)"));
  assert.ok(pdfNoFile.fullText.includes("Location"));
  assert.ok(!pdfNoFile.fullText.includes("Inventory Comparison:"));
  assert.ok(!pdfNoFile.fullText.includes("Positive Variances:"));
  assert.ok(!pdfNoFile.fullText.includes("Inv. Footage"));
  assert.ok(!pdfNoFile.fullText.includes("Variance"));

  const xlNoFileRes = await fetch(`${fixture.baseUrl}/api/sessions/${fixture.sessionId}/export/excel`, {
    headers: E2E_HEADERS,
  });
  assert.equal(xlNoFileRes.status, 200);
  const wbNoFile = new ExcelJS.Workbook();
  await wbNoFile.xlsx.load(await xlNoFileRes.arrayBuffer());
  assert.equal(wbNoFile.getWorksheet("Inventory Comparison"), undefined);

  // Case B: Metadata points to a missing object in storage
  await fixture.saveInventory("missing.csv", null, 128);

  const pdfMissingRes = await fetch(`${fixture.baseUrl}/api/sessions/${fixture.sessionId}/export/pdf`, {
    headers: E2E_HEADERS,
  });
  assert.equal(pdfMissingRes.status, 200);
  const pdfMissing = extractPdfText(Buffer.from(await pdfMissingRes.arrayBuffer()));
  assert.ok(pdfMissing.fullText.includes("Final Results"));
  assert.ok(!pdfMissing.fullText.includes("Inventory Comparison:"));
  assert.ok(!pdfMissing.fullText.includes("Inv. Footage"));

  const xlMissingRes = await fetch(`${fixture.baseUrl}/api/sessions/${fixture.sessionId}/export/excel`, {
    headers: E2E_HEADERS,
  });
  assert.equal(xlMissingRes.status, 200);
  const wbMissing = new ExcelJS.Workbook();
  await wbMissing.xlsx.load(await xlMissingRes.arrayBuffer());
  assert.equal(wbMissing.getWorksheet("Inventory Comparison"), undefined);

  // Case C: Corrupt .xlsx file in storage
  await fixture.saveInventory("corrupt.xlsx", Buffer.from("not a zip archive"));

  const pdfCorruptRes = await fetch(`${fixture.baseUrl}/api/sessions/${fixture.sessionId}/export/pdf`, {
    headers: E2E_HEADERS,
  });
  assert.equal(pdfCorruptRes.status, 200);
  const pdfCorrupt = extractPdfText(Buffer.from(await pdfCorruptRes.arrayBuffer()));
  assert.ok(pdfCorrupt.fullText.includes("Final Results"));
  assert.ok(!pdfCorrupt.fullText.includes("Inventory Comparison:"));
  assert.ok(!pdfCorrupt.fullText.includes("Inv. Footage"));

  const xlCorruptRes = await fetch(`${fixture.baseUrl}/api/sessions/${fixture.sessionId}/export/excel`, {
    headers: E2E_HEADERS,
  });
  assert.equal(xlCorruptRes.status, 200);
  const wbCorrupt = new ExcelJS.Workbook();
  await wbCorrupt.xlsx.load(await xlCorruptRes.arrayBuffer());
  assert.equal(wbCorrupt.getWorksheet("Inventory Comparison"), undefined);
});

test("PDF Final Results sorts flat alphabetically, omits zero rows, renders (uncataloged), and separates clickable location links and underlines", { timeout: 30_000 }, async (t) => {
  const fixture = await buildExportFixture(t);
  // Add an uncataloged entry and multiple locations in reverse numeric order for THHN12
  await db.insert(entries).values([
    {
      sessionId: fixture.sessionId,
      userId: fixture.userId,
      aisle: "A",
      section: "10",
      reelTag: "THHN12",
      manufacturer: "SW",
      reelCount: 1,
      footage: 250,
    },
    {
      sessionId: fixture.sessionId,
      userId: fixture.userId,
      aisle: "A",
      section: "2",
      reelTag: "THHN12",
      manufacturer: "SW",
      reelCount: 1,
      footage: 250,
    },
    {
      sessionId: fixture.sessionId,
      userId: fixture.userId,
      aisle: "B",
      section: "1",
      reelTag: "",
      wireType: "",
      manufacturer: "SW",
      reelCount: 1,
      footage: 100,
    },
  ]);

  // Inventory has an Over row (THHN12: found 1500 vs inv 1000 -> +500 ft),
  // an Under row (THHN10: found 1500 vs inv 2000 -> -500 ft),
  // an all-zero row (ZERO-CAT: 0, 0 -> must be omitted),
  // and an alphabetical early/late catalog (AAA-FIRST, ZZZ-LAST).
  const csvBytes = Buffer.from(
    [
      "Catalog,Vendor Code,Reel Count,Footage",
      "ZZZ-LAST,SW,1,400",
      "ZERO-CAT,SW,0,0",
      "AAA-FIRST,SW,1,300",
      "THHN12,SW,4,1000",
      "THHN10,ENC,3,2000",
    ].join("\n"),
  );
  await fixture.saveInventory("full-alignment.csv", csvBytes);

  const pdfRes = await fetch(`${fixture.baseUrl}/api/sessions/${fixture.sessionId}/export/pdf`, {
    headers: E2E_HEADERS,
  });
  assert.equal(pdfRes.status, 200);
  const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
  const pdf = extractPdfText(pdfBuf);
  const tallyStart = pdf.fullText.indexOf("Final Results");
  const auditStart = pdf.fullText.indexOf("Audit Trail:");
  assert.ok(tallyStart >= 0 && auditStart > tallyStart);
  const tallySection = pdf.fullText.slice(tallyStart, auditStart);

  // Zero row is omitted from both table and counts
  assert.ok(!tallySection.includes("ZERO-CAT"), "all-zero inventory row must be omitted from PDF");
  assert.ok(tallySection.includes("Positive Variances: 1"));
  assert.ok(tallySection.includes("Negative Variances: 1"));
  assert.ok(tallySection.includes("Matched: 0"));
  assert.ok(tallySection.includes("0 matched"));
  assert.ok(tallySection.includes("2 discrepancies"));
  assert.ok(tallySection.includes("4 unmatched"));

  // Directional badges and signed deltas
  assert.ok(tallySection.includes("Over"));
  assert.ok(tallySection.includes("+500 ft"));
  assert.ok(tallySection.includes("Under"));
  assert.ok(tallySection.includes("-500 ft"));
  assert.ok(tallySection.includes("Unmatched"));

  // (uncataloged) rendered for blank catalog
  assert.ok(tallySection.includes("(uncataloged)"));

  // Flat alphabetical ordering: (uncataloged) -> AAA-FIRST -> ONLY-SESSION -> THHN10 -> THHN12 -> ZZZ-LAST
  const orderedCatalogs = ["(uncataloged)", "AAA-FIRST", "ONLY-SESSION", "THHN10", "THHN12", "ZZZ-LAST"];
  let prevIdx = -1;
  for (const cat of orderedCatalogs) {
    const idx = tallySection.indexOf(cat);
    assert.ok(idx > prevIdx, `expected ${cat} to appear alphabetically after previous row in Final Results`);
    prevIdx = idx;
  }

  // Numerically-aware location ordering for THHN12: 1-A, A-2, A-10
  const loc1A = tallySection.indexOf("1-A");
  const locA2 = tallySection.indexOf("A-2");
  const locA10 = tallySection.indexOf("A-10");
  assert.ok(loc1A >= 0 && locA2 > loc1A && locA10 > locA2, "locations sorted numerically-aware (1-A, A-2, A-10)");

  // Internal PDF link destinations exist for 1-A, A-2, and A-10 with separated link rects & per-location underlines
  const dest1A = `location-section-${encodeURIComponent(JSON.stringify(["1", "A"]))}`;
  const destA2 = `location-section-${encodeURIComponent(JSON.stringify(["A", "2"]))}`;
  const destA10 = `location-section-${encodeURIComponent(JSON.stringify(["A", "10"]))}`;
  const rawPdf = pdfBuf.toString("latin1");
  assert.ok(rawPdf.includes(dest1A));
  assert.ok(rawPdf.includes(destA2));
  assert.ok(rawPdf.includes(destA10));

  const finalResultsPage = extractPdfPageGeometry(pdfBuf).find((page) => page.text.includes("Final Results"));
  assert.ok(finalResultsPage, "expected Final Results page geometry");
  const thhn12Links = [dest1A, destA2, destA10].map((dest) => {
    const found = finalResultsPage.links.find((link) => link.destination === dest);
    assert.ok(found, `expected link annotation for ${dest} on Final Results page`);
    return found;
  });

  // All three THHN12 location links sit on the same horizontal line
  for (let i = 1; i < thhn12Links.length; i++) {
    assert.ok(
      Math.abs(thhn12Links[i].rect[1] - thhn12Links[0].rect[1]) < 0.1
        && Math.abs(thhn12Links[i].rect[3] - thhn12Links[0].rect[3]) < 0.1,
      "THHN12 location links should share the same line",
    );
    const gap = thhn12Links[i].rect[0] - thhn12Links[i - 1].rect[2];
    assert.ok(
      gap > 3,
      `expected visible horizontal gap (> 3pt) between consecutive link rectangles, got ${gap.toFixed(2)}pt`,
    );
  }

  // Each location link has its own matching 0.35pt underline stroke and no stroke bridges across adjacent links
  const expectedLineY = finalResultsPage.pageHeight - thhn12Links[0].rect[1] - 1;
  const matchingUnderlines = thhn12Links.map((link) => {
    const stroke = finalResultsPage.underlines.find(
      (u) => Math.abs(u.y - expectedLineY) < 0.2
        && Math.abs(u.x1 - link.rect[0]) < 0.2
        && Math.abs(u.x2 - link.rect[2]) < 0.2,
    );
    assert.ok(
      stroke,
      `expected per-location underline stroke matching [${link.rect[0].toFixed(2)}, ${link.rect[2].toFixed(2)}] at y=${expectedLineY.toFixed(2)} for ${link.destination}`,
    );
    return stroke;
  });

  const lineY = matchingUnderlines[0].y;
  for (let i = 1; i < matchingUnderlines.length; i++) {
    assert.ok(Math.abs(matchingUnderlines[i].y - lineY) < 0.1, "same-line location underlines should share a y coordinate");
    const underlineGap = matchingUnderlines[i].x1 - matchingUnderlines[i - 1].x2;
    assert.ok(
      underlineGap > 3,
      `expected visible gap (> 3pt) between consecutive location underlines, got ${underlineGap.toFixed(2)}pt`,
    );
  }

  const sameLineStrokes = finalResultsPage.underlines.filter((u) => Math.abs(u.y - lineY) < 0.1);
  assert.equal(sameLineStrokes.length, 3, "expected exactly 3 separate underline strokes on the THHN12 location line");
});

test("PDF Final Results wraps multi-line locations with separated link rectangles and underlines on each line", { timeout: 30_000 }, async (t) => {
  const fixture = await buildExportFixture(t);
  const wrappedLocs = Array.from({ length: 12 }, (_, idx) => ({
    aisle: `WRAP-AISLE-${String(idx + 1).padStart(2, "0")}`,
    section: String(idx + 1),
  }));
  await db.insert(entries).values(
    wrappedLocs.map((loc) => ({
      sessionId: fixture.sessionId,
      userId: fixture.userId,
      aisle: loc.aisle,
      section: loc.section,
      reelTag: "WRAPPED-LOC-CAT",
      manufacturer: "SW",
      reelCount: 1,
      footage: 100,
    })),
  );

  const pdfRes = await fetch(`${fixture.baseUrl}/api/sessions/${fixture.sessionId}/export/pdf`, {
    headers: E2E_HEADERS,
  });
  assert.equal(pdfRes.status, 200);
  const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
  const finalResultsPage = extractPdfPageGeometry(pdfBuf).find((page) => page.text.includes("Final Results"));
  assert.ok(finalResultsPage, "expected Final Results page");

  const expectedDestinations = wrappedLocs.map(
    (loc) => `location-section-${encodeURIComponent(JSON.stringify([loc.aisle, loc.section]))}`,
  );
  const wrappedLinks = expectedDestinations.map((dest) => {
    const link = finalResultsPage.links.find((l) => l.destination === dest);
    assert.ok(link, `expected link annotation for ${dest}`);
    return link;
  });

  const linksByRow = new Map<number, PdfLinkRect[]>();
  for (const link of wrappedLinks) {
    const rowKey = Math.round(link.rect[1] * 10);
    const list = linksByRow.get(rowKey) ?? [];
    list.push(link);
    linksByRow.set(rowKey, list);
  }
  assert.ok(linksByRow.size >= 2, `expected wrapped locations across at least 2 lines, got ${linksByRow.size}`);

  for (const rowLinks of linksByRow.values()) {
    const sorted = [...rowLinks].sort((a, b) => a.rect[0] - b.rect[0]);
    const expectedLineY = finalResultsPage.pageHeight - sorted[0].rect[1] - 1;
    const rowUnderlines = sorted.map((link) => {
      const stroke = finalResultsPage.underlines.find(
        (u) => Math.abs(u.y - expectedLineY) < 0.2
          && Math.abs(u.x1 - link.rect[0]) < 0.2
          && Math.abs(u.x2 - link.rect[2]) < 0.2,
      );
      assert.ok(stroke, `expected matching underline for ${link.destination}`);
      return stroke;
    });
    for (let i = 1; i < sorted.length; i++) {
      assert.ok(sorted[i].rect[0] - sorted[i - 1].rect[2] > 3, "wrapped line links must be horizontally separated");
      assert.ok(rowUnderlines[i].x1 - rowUnderlines[i - 1].x2 > 3, "wrapped line underlines must be horizontally separated");
    }
  }
});

test("PDF Final Results paginates cleanly with repeated column headers across pages", { timeout: 30_000 }, async (t) => {
  const fixture = await buildExportFixture(t);
  const lines = ["Catalog,Vendor Code,Reel Count,Footage"];
  for (let i = 1; i <= 55; i++) {
    lines.push(`BULK-CAT-${String(i).padStart(3, "0")},SW,1,${i * 100}`);
  }
  await fixture.saveInventory("large-inventory.csv", Buffer.from(lines.join("\n")));

  const pdfRes = await fetch(`${fixture.baseUrl}/api/sessions/${fixture.sessionId}/export/pdf`, {
    headers: E2E_HEADERS,
  });
  assert.equal(pdfRes.status, 200);
  const pdf = extractPdfText(Buffer.from(await pdfRes.arrayBuffer()));
  const compPages = pdf.pageTexts.filter(
    (pageText) => pageText.includes("Total Footage Found (ft)") && pageText.includes("Inv. Reels") && pageText.includes("Variance"),
  );
  assert.ok(compPages.length >= 2, `expected multi-page Final Results with repeated headers, got ${compPages.length}`);
  assert.ok(pdf.fullText.includes("BULK-CAT-001"));
  assert.ok(pdf.fullText.includes("BULK-CAT-055"));
  assert.ok(pdf.fullText.indexOf("BULK-CAT-055") < pdf.fullText.indexOf("GRAND TOTAL"));
  assert.ok(pdf.fullText.indexOf("GRAND TOTAL") < pdf.fullText.indexOf("Audit Trail:"));
});

test("PDF Final Results keeps GRAND TOTAL on one line at the page boundary in both layouts", { timeout: 60_000 }, async (t) => {
  const fixture = await buildExportFixture(t);
  const boundaryRows = Array.from({ length: 19 }, (_, index) => {
    const catalog = `ZZZ-BOUNDARY-${String(index + 1).padStart(3, "0")}`;
    return `${catalog},SW,1,100`;
  });
  await fixture.saveInventory(
    "grand-total-boundary.csv",
    Buffer.from(["Catalog,Vendor Code,Reel Count,Footage", ...boundaryRows].join("\n")),
  );

  for (const layout of ["standard", "exploded"] as const) {
    const pdfBuffer = layout === "standard"
      ? await (async () => {
          const response = await fetch(
            `${fixture.baseUrl}/api/sessions/${fixture.sessionId}/export/pdf`,
            { headers: E2E_HEADERS },
          );
          assert.equal(response.status, 200);
          return Buffer.from(await response.arrayBuffer());
        })()
      : await fetchExplodedPdf(fixture.baseUrl, fixture.sessionId);
    const pages = extractPdfPageGeometry(pdfBuffer);
    const runs = pages.flatMap((page, pageIndex) =>
      page.textRuns.map((run) => ({ ...run, pageId: page.pageId, pageIndex })),
    );
    const findRun = (predicate: (run: PdfTextRun) => boolean) =>
      runs.filter((run) => predicate(run));
    const grandTotalRuns = findRun((run) => run.text.trim() === "GRAND TOTAL");
    const reelTotalRuns = findRun((run) => /^\d[\d,]* reels$/.test(run.text.trim()));
    const footageTotalRuns = findRun((run) => /^\d[\d,]* total ft$/.test(run.text.trim()));
    const catalogTotalRuns = findRun((run) => /^\d[\d,]* total catalogs$/.test(run.text.trim()));
    assert.equal(grandTotalRuns.length, 1, `${layout}: expected one GRAND TOTAL text run`);
    assert.equal(reelTotalRuns.length, 1, `${layout}: expected one reel total text run`);
    assert.equal(footageTotalRuns.length, 1, `${layout}: expected one footage total text run`);
    assert.equal(catalogTotalRuns.length, 1, `${layout}: expected one catalog total text run`);

    const totalRuns = [
      grandTotalRuns[0],
      reelTotalRuns[0],
      footageTotalRuns[0],
      catalogTotalRuns[0],
    ];
    const totalPageId = totalRuns[0].pageId;
    assert.ok(
      totalRuns.every((run) => run.pageId === totalPageId),
      `${layout}: all GRAND TOTAL cells must share a page; got ${JSON.stringify(totalRuns)}`,
    );
    const baselineYs = totalRuns.map((run) => run.y);
    assert.ok(
      Math.max(...baselineYs) - Math.min(...baselineYs) <= 0.5,
      `${layout}: GRAND TOTAL cells must share one baseline; got ${JSON.stringify(baselineYs)}`,
    );

    const boundaryCatalog = "ZZZ-BOUNDARY-019";
    const boundaryRuns = findRun((run) => run.text.trim() === boundaryCatalog);
    assert.equal(boundaryRuns.length, 1, `${layout}: expected the final boundary row`);
    const boundaryRun = boundaryRuns[0];
    const totalPageIndex = pages.findIndex((page) => page.pageId === totalPageId);
    const boundaryPageIndex = pages.findIndex((page) => page.pageId === boundaryRun.pageId);
    assert.equal(
      totalPageIndex,
      boundaryPageIndex + 1,
      `${layout}: GRAND TOTAL should move to the page immediately after the final data row`,
    );
    const boundaryPage = pages[boundaryPageIndex];
    assert.ok(
      boundaryPage.pageHeight - boundaryRun.y > boundaryPage.pageHeight - 130,
      `${layout}: final data row should land near the bottom margin; y=${boundaryRun.y}, pageHeight=${boundaryPage.pageHeight}`,
    );

    const totalPage = pages[totalPageIndex];
    for (const header of ["Catalog", "Location"]) {
      assert.ok(
        totalPage.textRuns.some(
          (run) => run.text.trim() === header && run.y > totalRuns[0].y,
        ),
        `${layout}: repeated ${header} column header should appear above GRAND TOTAL`,
      );
    }

    const fullText = pages.map((page) => page.text).join("\n");
    assert.ok(
      fullText.indexOf("GRAND TOTAL") < fullText.indexOf("Audit Trail:"),
      `${layout}: Audit Trail should follow GRAND TOTAL`,
    );
  }
});
