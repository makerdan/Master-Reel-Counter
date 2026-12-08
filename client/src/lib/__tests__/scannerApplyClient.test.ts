import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  buildScannerApplyPayload,
  pruneAppliedPinIdsFromLocalResults,
  reconcileScannerApplyCards,
  shouldAcceptScannerApplyJobUpdate,
} from "../scannerApplyClient";
import type { ScannerApplyJobSummary } from "@shared/scannerApply";

function makeJob(overrides: Partial<ScannerApplyJobSummary> = {}): ScannerApplyJobSummary {
  return {
    id: "job-1",
    sessionId: 10,
    userId: "user-1",
    status: "running",
    totalItems: 4,
    processedItems: 1,
    successCount: 1,
    succeededPinIds: [101],
    photoIds: [5],
    failures: [],
    blocked: [],
    errorMessage: null,
    createdAt: "2026-12-08T10:00:00.000Z",
    startedAt: "2026-12-08T10:00:01.000Z",
    completedAt: null,
    updatedAt: "2026-12-08T10:00:02.000Z",
    expiresAt: "2026-12-08T10:30:00.000Z",
    ...overrides,
  };
}

describe("scannerApplyClient helpers", () => {
  test("normalizes selected cards into items and separates incomplete cards into blocked", () => {
    const cards = [
      {
        pin: { id: 1, photoId: 10, xPercent: 12, yPercent: 34, label: "1", reelCount: 2, draftClientId: "d1", flagged: false },
        included: true,
        isDraft: true,
        result: { rawText: "THHN 12 BK" },
        matchResult: { match: { wireType: "THHN", wireSize: "12", color: "BK", conductors: "1" } },
        editCatalog: "thhn12bk500",
        editVendor: "sw",
        editFootage: "100",
      },
      {
        pin: { id: 2, photoId: 10, xPercent: 50, yPercent: 50, label: "2" },
        included: true,
        isDraft: true,
        result: { rawText: "partial" },
        matchResult: { match: { wireType: "THHN", wireSize: "", color: "BK" } },
        editCatalog: "THHN",
        editVendor: "",
        editFootage: "",
      },
      {
        pin: { id: 3, photoId: 10, xPercent: 80, yPercent: 80, label: "3" },
        included: false,
        isDraft: true,
        result: { rawText: "ignored" },
        editCatalog: "THHN10WH",
        editVendor: "SW",
        editFootage: "200",
      },
    ];

    const payload = buildScannerApplyPayload(
      cards,
      "feet",
      (card) => !card.matchResult?.match?.wireSize,
    );

    assert.equal(payload.items.length, 1);
    assert.equal(payload.items[0].pinId, 1);
    assert.equal(payload.items[0].wireDetails, "THHN12BK500");
    assert.equal(payload.items[0].vendorCode, "SW");
    assert.equal(payload.items[0].footage, 100);
    assert.equal(payload.items[0].reelCount, 2);
    assert.deepEqual(payload.blocked, ["2"]);
  });

  test("rejects stale or out-of-order progress updates for the same job and accepts newer jobs", () => {
    const current = makeJob({ status: "running", processedItems: 2, updatedAt: "2026-12-08T10:00:05.000Z" });

    assert.equal(
      shouldAcceptScannerApplyJobUpdate(current, makeJob({ status: "queued", processedItems: 0 })),
      false,
    );
    assert.equal(
      shouldAcceptScannerApplyJobUpdate(current, makeJob({ status: "running", processedItems: 1 })),
      false,
    );
    assert.equal(
      shouldAcceptScannerApplyJobUpdate(current, makeJob({ status: "running", processedItems: 3 })),
      true,
    );
    assert.equal(
      shouldAcceptScannerApplyJobUpdate(current, makeJob({ status: "completed", processedItems: 4 })),
      true,
    );
    assert.equal(
      shouldAcceptScannerApplyJobUpdate(
        current,
        makeJob({ id: "job-2", status: "queued", processedItems: 0, createdAt: "2026-12-08T10:05:00.000Z" }),
      ),
      true,
    );
  });

  test("reconciles cards and prunes succeeded pin IDs from persisted local results", () => {
    const cards = [
      { pin: { id: 11 }, included: true },
      { pin: { id: 12 }, included: true },
      { pin: { id: 13 }, included: true },
    ];
    const { remaining, clearedAll } = reconcileScannerApplyCards(cards, [11, 13]);
    assert.equal(clearedAll, false);
    assert.deepEqual(remaining, [{ pin: { id: 12 }, included: false }]);

    const allCleared = reconcileScannerApplyCards(remaining, [12]);
    assert.equal(allCleared.clearedAll, true);
    assert.deepEqual(allCleared.remaining, []);

    const pruned = pruneAppliedPinIdsFromLocalResults(
      [{ pinId: 11, rawText: "A" }, { pinId: 12, rawText: "B" }],
      [11],
    );
    assert.deepEqual(pruned, [{ pinId: 12, rawText: "B" }]);
  });
});
