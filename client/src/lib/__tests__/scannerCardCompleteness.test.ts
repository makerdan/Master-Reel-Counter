import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PARSED_CATALOG,
  userWireCatalogToParsedEntry,
  type ParsedCatalogEntry,
} from "../wireReference";
import { matchLabelText, type LabelMatchResult } from "../labelMatcher";
import {
  NON_COLOR_CODED_WIRE_TYPES,
  isCatalogMatchIncomplete,
  hasIncompleteWireDetails,
  getCardApplyBlockReason,
  isCardBlockedFromApply,
  formatBlockedApplySummary,
} from "../scannerCardCompleteness";

function highConfidenceCard(match: ParsedCatalogEntry, stale = false) {
  const matchResult: LabelMatchResult = {
    match,
    confidence: "high",
    normalizedInput: match.catalog,
    matchMethod: "exact",
  };
  return {
    matchResult,
    result: { stale },
  };
}

describe("built-in catalog parsing and completeness", () => {
  it("parses hyphenated gauges accurately for TC203WG500, TC203WG1000, and BARE20ST1000", () => {
    for (const catalog of ["TC203WG500", "TC203WG1000", "BARE20ST1000"]) {
      const entry = PARSED_CATALOG.find((e) => e.catalog === catalog);
      assert.ok(entry, `expected built-in entry ${catalog} to exist`);
      assert.equal(entry.wireSize, "2/0", `${catalog} should parse wireSize as "2/0"`);
    }
    const ser30 = PARSED_CATALOG.find((e) => e.catalog === "SER30WG500");
    assert.ok(ser30, "expected SER30WG500 to exist");
    assert.equal(ser30.wireSize, "3/0");
  });

  it("flags zero built-in PARSED_CATALOG entries as incomplete or Apply-blocked", () => {
    assert.ok(PARSED_CATALOG.length > 0, "PARSED_CATALOG should be non-empty");
    const incompleteEntries = PARSED_CATALOG.filter((entry) => isCatalogMatchIncomplete(entry));
    assert.deepEqual(
      incompleteEntries.map((e) => `${e.catalog}: ${e.description}`),
      [],
      "no built-in PARSED_CATALOG entry should be flagged incomplete",
    );

    for (const entry of PARSED_CATALOG) {
      const card = highConfidenceCard(entry);
      assert.equal(hasIncompleteWireDetails(card), false, `${entry.catalog} should not show incomplete badge`);
      assert.equal(getCardApplyBlockReason(card), null, `${entry.catalog} should not be blocked on Apply`);
    }
  });

  it("allows built-in non-color-coded cable types without a single wire color", () => {
    for (const wireType of NON_COLOR_CODED_WIRE_TYPES) {
      const entry: ParsedCatalogEntry = {
        vendor: "COP",
        catalog: `${wireType}20500`,
        description: `${wireType} 2/0 500'`,
        wireType,
        wireSize: "2/0",
        color: undefined,
        footage: 500,
      };
      const card = highConfidenceCard(entry);
      assert.equal(hasIncompleteWireDetails(card), false, `${wireType} should not require color`);
      assert.equal(isCardBlockedFromApply(card), false, `${wireType} should not be blocked`);
    }
  });
});

describe("custom and shared wire catalog conversion and completeness", () => {
  it("parses wireSize and fallback metadata while preserving explicitly saved fields", () => {
    const parsedFromDesc = userWireCatalogToParsedEntry({
      vendor: "cop",
      catalog: "custom-12bk-500",
      reelLength: 500,
      description: "THHN #12 BLACK",
    });
    assert.equal(parsedFromDesc.isCustom, true);
    assert.equal(parsedFromDesc.wireType, "THHN");
    assert.equal(parsedFromDesc.wireSize, "12");
    assert.equal(parsedFromDesc.color, "BK");
    assert.equal(parsedFromDesc.footage, 500);

    const hyphenated = userWireCatalogToParsedEntry({
      vendor: "cop",
      catalog: "custom-tc-20",
      reelLength: 1000,
      description: "2/0-3WG TRAY CABLE",
    });
    assert.equal(hyphenated.wireSize, "2/0");
    assert.equal(hyphenated.isCustom, true);

    const explicitWins = userWireCatalogToParsedEntry({
      vendor: "new",
      catalog: "shared-900",
      reelLength: 900,
      description: "THHN 10 RED",
      wireType: "XHHW",
      color: "GN",
      conductors: "3",
    });
    assert.equal(explicitWins.wireType, "XHHW");
    assert.equal(explicitWins.wireSize, "10");
    assert.equal(explicitWins.color, "GN");
    assert.equal(explicitWins.conductors, "3");
    assert.equal(explicitWins.footage, 900);
    assert.equal(explicitWins.isCustom, true);
  });

  it("does not misread groundSize as wireSize when description is absent", () => {
    const entry = userWireCatalogToParsedEntry({
      vendor: "cop",
      catalog: "custom-gnd-only",
      reelLength: 500,
      groundSize: "6",
    });
    assert.equal(entry.wireSize, undefined);
    assert.equal(entry.isCustom, true);
  });

  it("does not flag custom or shared catalog matches as incomplete even when optional fields are omitted", () => {
    const minimalCustom = userWireCatalogToParsedEntry({
      vendor: "new",
      catalog: "SHARED-900",
      reelLength: 900,
    });
    const matchResult = matchLabelText("SHARED-900", [minimalCustom]);
    assert.equal(matchResult.confidence, "high");
    assert.equal(matchResult.match, minimalCustom);

    const card = { matchResult, result: { stale: false } };
    assert.equal(hasIncompleteWireDetails(card), false);
    assert.equal(getCardApplyBlockReason(card), null);
    assert.equal(isCardBlockedFromApply(card), false);
  });
});

describe("stale OCR and sticker-box correction separation", () => {
  const validThhn: ParsedCatalogEntry = {
    vendor: "COP",
    catalog: "THHN12BK500",
    description: "THHN 12 BLACK 500'",
    wireType: "THHN",
    wireSize: "12",
    color: "BK",
    footage: 500,
  };

  it("blocks stale OCR cards on Apply without showing the incomplete-wire-details badge", () => {
    const staleValidCard = highConfidenceCard(validThhn, true);
    assert.equal(hasIncompleteWireDetails(staleValidCard), false);
    assert.equal(getCardApplyBlockReason(staleValidCard), "stale-ocr");
    assert.equal(isCardBlockedFromApply(staleValidCard), true);

    const staleIncompleteCard = highConfidenceCard({ ...validThhn, color: undefined }, true);
    assert.equal(hasIncompleteWireDetails(staleIncompleteCard), false);
    assert.equal(getCardApplyBlockReason(staleIncompleteCard), "stale-ocr");
  });

  it("blocks needs-correction cards on Apply without showing the incomplete-wire-details badge", () => {
    const card = {
      matchResult: {
        match: { ...validThhn, color: undefined },
        confidence: "high" as const,
        normalizedInput: validThhn.catalog,
        matchMethod: "exact" as const,
      },
      notAnalyzedReason: "needs-correction",
    };
    assert.equal(hasIncompleteWireDetails(card), false);
    assert.equal(getCardApplyBlockReason(card), "needs-correction");
    assert.equal(isCardBlockedFromApply(card), true);
  });

  it("formats accurate blocked-apply summaries for stale, correction, incomplete, and mixed cards", () => {
    const staleSummary = formatBlockedApplySummary([
      { label: "A1", reason: "stale-ocr" },
    ]);
    assert.match(staleSummary.title, /stale/i);
    assert.doesNotMatch(staleSummary.title, /wire type, gauge, or color/i);

    const correctionSummary = formatBlockedApplySummary([
      { label: "A2", reason: "needs-correction" },
    ]);
    assert.match(correctionSummary.title, /sticker box/i);

    const incompleteSummary = formatBlockedApplySummary([
      { label: "A3", reason: "incomplete-wire-details" },
    ]);
    assert.match(incompleteSummary.title, /wire type, gauge, or color/i);

    const mixedSummary = formatBlockedApplySummary([
      { label: "A1", reason: "stale-ocr" },
      { label: "A3", reason: "incomplete-wire-details" },
    ]);
    assert.match(mixedSummary.title, /2 reel\(s\) skipped/i);
    assert.match(mixedSummary.description, /A1 \(.*stale.*\)/i);
    assert.match(mixedSummary.description, /A3 \(missing wire details\)/i);
  });
});

describe("genuinely incomplete built-in matches", () => {
  const baseThhn: ParsedCatalogEntry = {
    vendor: "COP",
    catalog: "THHN12BK500",
    description: "THHN 12 BLACK 500'",
    wireType: "THHN",
    wireSize: "12",
    color: "BK",
    footage: 500,
  };

  it("flags built-in THHN missing color as incomplete and blocks Apply", () => {
    const card = highConfidenceCard({ ...baseThhn, color: undefined });
    assert.equal(hasIncompleteWireDetails(card), true);
    assert.equal(getCardApplyBlockReason(card), "incomplete-wire-details");
    assert.equal(isCardBlockedFromApply(card), true);
  });

  it("flags built-in THHN missing wireSize as incomplete and blocks Apply", () => {
    const card = highConfidenceCard({ ...baseThhn, wireSize: undefined });
    assert.equal(hasIncompleteWireDetails(card), true);
    assert.equal(getCardApplyBlockReason(card), "incomplete-wire-details");
  });

  it("flags built-in match missing wireType as incomplete and blocks Apply", () => {
    const card = highConfidenceCard({ ...baseThhn, wireType: undefined });
    assert.equal(hasIncompleteWireDetails(card), true);
    assert.equal(getCardApplyBlockReason(card), "incomplete-wire-details");
  });

  it("still flags built-in non-color cable missing wireSize as incomplete and blocks Apply", () => {
    const card = highConfidenceCard({
      vendor: "COP",
      catalog: "SER-BROKEN",
      description: "SER CABLE 500'",
      wireType: "SER",
      wireSize: undefined,
      color: undefined,
      footage: 500,
    });
    assert.equal(hasIncompleteWireDetails(card), true);
    assert.equal(getCardApplyBlockReason(card), "incomplete-wire-details");
  });
});
