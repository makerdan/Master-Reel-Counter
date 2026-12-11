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
import { db } from "../db";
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
import { loadSessionInventoryComparison } from "../lib/inventoryComparisonExport";
import type { SessionInventoryFileInfo } from "../lib/sessionInventoryFiles";

const E2E_HEADERS = { "x-replit-e2e": "1" };

function extractPdfText(pdf: Buffer): { fullText: string; pageTexts: string[] } {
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

  const pageTexts: string[] = [];
  for (const [, page] of pages) {
    const contents = /\/Contents\s+(\[[^\]]+\]|\d+ 0 R)/.exec(page)?.[1];
    if (!contents) {
      pageTexts.push("");
      continue;
    }
    const ops = [...contents.matchAll(/(\d+) 0 R/g)]
      .map((ref) => {
        const content = objects.get(Number(ref[1]))!;
        return (/\/FlateDecode/.test(content) ? inflateSync(stream(content)) : stream(content)).toString("latin1");
      })
      .join("\n");
    const text = [...ops.matchAll(/<([0-9a-f]+)>/gi)]
      .map((m) => Buffer.from(m[1], "hex").toString("latin1"))
      .join("");
    pageTexts.push(text);
  }
  return { fullText: pageTexts.join("\n"), pageTexts };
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

  // 1. Standard PDF
  const pdfRes = await fetch(`${fixture.baseUrl}/api/sessions/${fixture.sessionId}/export/pdf`, {
    headers: E2E_HEADERS,
  });
  assert.equal(pdfRes.status, 200);
  const standardPdf = extractPdfText(Buffer.from(await pdfRes.arrayBuffer()));
  const summaryIdx = standardPdf.fullText.indexOf("Summary Totals");
  const compIdx = standardPdf.fullText.indexOf("Inventory Comparison");
  const auditIdx = standardPdf.fullText.indexOf("Audit Trail:");
  assert.ok(summaryIdx >= 0, "standard PDF has Summary Totals");
  assert.ok(compIdx > summaryIdx, "Inventory Comparison appears after Summary Totals");
  assert.ok(auditIdx > compIdx, "Inventory Comparison appears before Audit Trail");
  assert.ok(standardPdf.fullText.includes("Source File: warehouse-master.csv"));
  assert.ok(standardPdf.fullText.includes("1 Matched"));
  assert.ok(standardPdf.fullText.includes("1 Discrepancies"));
  assert.ok(standardPdf.fullText.includes("2 Unmatched"));
  assert.ok(standardPdf.fullText.includes("Inv. Reels"));
  assert.ok(standardPdf.fullText.includes("Match"));
  assert.ok(standardPdf.fullText.includes("Discrepancy"));
  assert.ok(standardPdf.fullText.includes("Unmatched"));
  assert.ok(standardPdf.fullText.includes("750 ft"));

  // 2. Exploded PDF
  const explodedBuf = await fetchExplodedPdf(fixture.baseUrl, fixture.sessionId);
  const explodedPdf = extractPdfText(explodedBuf);
  const expSummaryIdx = explodedPdf.fullText.indexOf("Summary Totals");
  const expCompIdx = explodedPdf.fullText.indexOf("Inventory Comparison");
  const expAuditIdx = explodedPdf.fullText.indexOf("Audit Trail:");
  assert.ok(expCompIdx > expSummaryIdx && expAuditIdx > expCompIdx, "exploded PDF places Inventory Comparison between Catalog Summary and Audit Trail");
  assert.ok(explodedPdf.fullText.includes("Source File: warehouse-master.csv"));
  assert.ok(explodedPdf.fullText.includes("Inv. Reels"));

  // 3. Excel export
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
  assert.ok(pdf.fullText.includes("Inventory Comparison"));
  assert.ok(pdf.fullText.includes("Source File: stock-only.xlsx"));
  assert.ok(!pdf.fullText.includes("Inv. Reels"), "Inv. Reels column must be omitted when spreadsheet has no reel-count column");
  assert.ok(pdf.fullText.includes("Session Footage (m)"));
  assert.ok(pdf.fullText.includes("Inv. Footage (m)"));
  assert.ok(pdf.fullText.includes("1 Matched"));
  assert.ok(pdf.fullText.includes("1 Discrepancies"));
  assert.ok(pdf.fullText.includes("2 Unmatched"));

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
    assert.ok(pdf.fullText.includes(`Session Footage (${unitLabel})`));
    assert.ok(pdf.fullText.includes(`Inv. Footage (${unitLabel})`));
    assert.ok(pdf.fullText.includes("1 Matched"));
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
  assert.ok(!pdfNoFile.fullText.includes("Inventory Comparison"));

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
  assert.ok(!pdfMissing.fullText.includes("Inventory Comparison"));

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
  assert.ok(!pdfCorrupt.fullText.includes("Inventory Comparison"));

  const xlCorruptRes = await fetch(`${fixture.baseUrl}/api/sessions/${fixture.sessionId}/export/excel`, {
    headers: E2E_HEADERS,
  });
  assert.equal(xlCorruptRes.status, 200);
  const wbCorrupt = new ExcelJS.Workbook();
  await wbCorrupt.xlsx.load(await xlCorruptRes.arrayBuffer());
  assert.equal(wbCorrupt.getWorksheet("Inventory Comparison"), undefined);
});

test("PDF Inventory Comparison paginates cleanly with repeated column headers across pages", { timeout: 30_000 }, async (t) => {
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
    (pageText) => pageText.includes("Session Reels") && pageText.includes("Inv. Reels"),
  );
  assert.ok(compPages.length >= 2, `expected multi-page Inventory Comparison with repeated headers, got ${compPages.length}`);
  assert.ok(pdf.fullText.includes("BULK-CAT-001"));
  assert.ok(pdf.fullText.includes("BULK-CAT-055"));
  assert.ok(pdf.fullText.indexOf("BULK-CAT-055") < pdf.fullText.indexOf("Audit Trail:"));
});
