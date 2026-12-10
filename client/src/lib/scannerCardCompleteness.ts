import type { LabelMatchResult } from "./labelMatcher";
import type { ParsedCatalogEntry } from "./wireReference";

export const NON_COLOR_CODED_WIRE_TYPES = new Set([
  "SER",
  "URD",
  "TC",
  "RX",
  "UF",
  "BARE",
  "MHF",
  "TRIPLEX",
]);

export interface ScannerCardCompletenessInput {
  matchResult?: LabelMatchResult;
  result?: { stale?: boolean };
  notAnalyzedReason?: string;
}

export type ApplyBlockReason =
  | "needs-correction"
  | "stale-ocr"
  | "incomplete-wire-details";

export interface BlockedApplyCard {
  label: string;
  reason: ApplyBlockReason;
}

export function isCatalogMatchIncomplete(match: ParsedCatalogEntry): boolean {
  if (match.isCustom) return false;
  if (!match.wireType || !match.wireSize) return true;
  if (!NON_COLOR_CODED_WIRE_TYPES.has(match.wireType.toUpperCase()) && !match.color) {
    return true;
  }
  return false;
}

/**
 * Returns true only when the card's matched built-in catalog entry is missing
 * required wire details. Stale OCR and needs-correction cards have their own
 * status notices and are blocked on Apply separately.
 */
export function hasIncompleteWireDetails(card: ScannerCardCompletenessInput): boolean {
  if (card.notAnalyzedReason === "needs-correction") return false;
  if (card.result?.stale) return false;
  const match = card.matchResult?.match;
  if (!match) return false;
  return isCatalogMatchIncomplete(match);
}

/**
 * Returns the reason a card should be skipped when clicking Apply, or null if
 * the card can be applied.
 */
export function getCardApplyBlockReason(card: ScannerCardCompletenessInput): ApplyBlockReason | null {
  if (card.notAnalyzedReason === "needs-correction") return "needs-correction";
  if (card.result?.stale) return "stale-ocr";
  if (hasIncompleteWireDetails(card)) return "incomplete-wire-details";
  return null;
}

export function isCardBlockedFromApply(card: ScannerCardCompletenessInput): boolean {
  return getCardApplyBlockReason(card) !== null;
}

function describeBlockReason(reason: ApplyBlockReason): string {
  switch (reason) {
    case "needs-correction":
      return "sticker box needs correction";
    case "stale-ocr":
      return "OCR is stale — scan again";
    case "incomplete-wire-details":
      return "missing wire details";
  }
}

export function formatBlockedApplySummary(blocked: BlockedApplyCard[]): {
  title: string;
  description: string;
} {
  const count = blocked.length;
  const labels = blocked.map((b) => b.label);
  const reasons = new Set(blocked.map((b) => b.reason));

  if (reasons.size === 1) {
    const [onlyReason] = Array.from(reasons);
    if (onlyReason === "incomplete-wire-details") {
      return {
        title: `${count} reel(s) skipped — wire type, gauge, or color could not be read`,
        description: `Edit these cards before applying: ${labels.join(", ")}`,
      };
    }
    if (onlyReason === "stale-ocr") {
      return {
        title: `${count} reel(s) skipped — OCR is stale; scan again before applying`,
        description: `Rescan these cards before applying: ${labels.join(", ")}`,
      };
    }
    return {
      title: `${count} reel(s) skipped — sticker box needs correction before applying`,
      description: `Correct the sticker box and scan again: ${labels.join(", ")}`,
    };
  }

  return {
    title: `${count} reel(s) skipped before applying`,
    description: blocked
      .map((b) => `${b.label} (${describeBlockReason(b.reason)})`)
      .join(", "),
  };
}
