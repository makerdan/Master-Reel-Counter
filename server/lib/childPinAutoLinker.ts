import type { Pin, ScanResult } from "@shared/schema";
import { matchLabelText, type MatchConfidence } from "../../client/src/lib/labelMatcher";
import {
  userWireCatalogToParsedEntry,
  type ParsedCatalogEntry,
} from "../../client/src/lib/wireReference";
import { storage } from "../storage";
import { broadcastToSession } from "../routes/realtime";
import { logActivity } from "../routes/context";

export const AUTO_LINK_CONFIDENCE_THRESHOLD = 0.80;
export const AUTO_LINK_MIN_MARGIN = 0.15;

export type AutoLinkSkipReason =
  | "already_linked"
  | "no_parent_pins"
  | "no_signal"
  | "low_confidence"
  | "ambiguous"
  | "conflicting_entries"
  | "link_rejected";

export interface PinMatchProfile {
  catalogCode: string | null;
  catalogConfidence: MatchConfidence;
  vendorCode: string | null;
  footage: number | null;
  rawTextNormalized: string | null;
  tokens: Set<string>;
}

export interface PinCandidateInput {
  pin: Pick<
    Pin,
    "id" | "photoId" | "entryId" | "parentPinId" | "label" | "wireDetails" | "vendorCode" | "footage" | "reelCount"
  >;
  scanResult?: Pick<ScanResult, "rawText" | "readable"> | null;
}

export interface VisionConfirmInput {
  childPin: PinCandidateInput["pin"];
  parentPin: PinCandidateInput["pin"];
  childRawText: string | null;
  parentRawText: string | null;
  baseScore: number;
}

export type VisionConfirmFn = (input: VisionConfirmInput) => Promise<number | null>;

export interface EvaluateChildPinMatchOptions {
  supplementalCatalog?: ParsedCatalogEntry[];
  linkedPinLabel?: string | null;
  threshold?: number;
  minMargin?: number;
  visionConfirm?: VisionConfirmFn;
}

export type ChildPinMatchDecision =
  | {
      status: "matched";
      parentPinId: number;
      parentPinLabel: string | null;
      score: number;
      runnerUpScore: number | null;
      matchedBy: "catalog" | "raw_text";
    }
  | {
      status: "skipped";
      reason: AutoLinkSkipReason;
      topScore: number | null;
      runnerUpScore: number | null;
    };

export interface AutoLinkLinkedItem {
  childPinId: number;
  childPinLabel: string | null;
  parentPinId: number;
  parentPinLabel: string | null;
  confidence: number;
  matchedBy: "catalog" | "raw_text";
}

export interface AutoLinkSkippedItem {
  childPinId: number;
  childPinLabel: string | null;
  reason: AutoLinkSkipReason;
  topScore: number | null;
  runnerUpScore: number | null;
}

export interface AutoLinkSummary {
  enabled: boolean;
  photoId?: number;
  linkedCount: number;
  skippedCount: number;
  linked: AutoLinkLinkedItem[];
  skipped: AutoLinkSkippedItem[];
}

function normalizeAlnum(text: string | null | undefined): string {
  if (!text) return "";
  return text.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function normalizeLabelNumber(label: string | null | undefined): string {
  if (!label) return "";
  const trimmed = label.trim().toUpperCase();
  if (/^\d+$/.test(trimmed)) {
    return String(Number.parseInt(trimmed, 10));
  }
  return trimmed;
}

function extractMatchTokens(text: string | null | undefined): Set<string> {
  if (!text) return new Set();
  const raw = text
    .toUpperCase()
    .replace(/[^A-Z0-9\s/-]/g, " ")
    .split(/[\s/-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  return new Set(raw);
}

function computeTokenJaccard(a: Set<string>, b: Set<string>): { jaccard: number; shared: number } {
  if (a.size === 0 || b.size === 0) return { jaccard: 0, shared: 0 };
  let shared = 0;
  for (const token of a) {
    if (b.has(token)) shared++;
  }
  const union = a.size + b.size - shared;
  return { jaccard: union > 0 ? shared / union : 0, shared };
}

export function buildPinMatchProfile(
  input: PinCandidateInput,
  supplementalCatalog: ParsedCatalogEntry[] = [],
): PinMatchProfile {
  const wireDetails = input.pin.wireDetails?.trim() || "";
  const readableScanText =
    input.scanResult && input.scanResult.readable !== false && input.scanResult.rawText?.trim()
      ? input.scanResult.rawText.trim()
      : "";

  let catalogCode: string | null = null;
  let catalogConfidence: MatchConfidence = "none";
  let matchedVendor: string | null = null;
  let matchedFootage: number | null = null;

  if (wireDetails) {
    const wireMatch = matchLabelText(wireDetails, supplementalCatalog);
    if (wireMatch.match && wireMatch.confidence !== "none") {
      catalogCode = normalizeAlnum(wireMatch.match.catalog);
      catalogConfidence = wireMatch.confidence;
      matchedVendor = wireMatch.match.vendor?.trim().toUpperCase() || null;
      matchedFootage = wireMatch.match.footage ?? null;
    } else {
      const normalizedWire = normalizeAlnum(wireDetails);
      if (normalizedWire.length >= 4) {
        catalogCode = normalizedWire;
        catalogConfidence = "high";
      }
    }
  }

  if (!catalogCode && readableScanText) {
    const scanMatch = matchLabelText(readableScanText, supplementalCatalog);
    if (scanMatch.match && scanMatch.confidence !== "none") {
      catalogCode = normalizeAlnum(scanMatch.match.catalog);
      catalogConfidence = scanMatch.confidence;
      matchedVendor = scanMatch.match.vendor?.trim().toUpperCase() || null;
      matchedFootage = scanMatch.match.footage ?? null;
    }
  }

  const pinVendor = input.pin.vendorCode?.trim().toUpperCase() || null;
  const pinFootage =
    typeof input.pin.footage === "number" && Number.isFinite(input.pin.footage) && input.pin.footage > 0
      ? input.pin.footage
      : null;

  const combinedText = [wireDetails, readableScanText].filter(Boolean).join(" ");
  const rawTextNormalized = normalizeAlnum(readableScanText || wireDetails);

  return {
    catalogCode: catalogCode || null,
    catalogConfidence,
    vendorCode: pinVendor ?? matchedVendor,
    footage: pinFootage ?? matchedFootage,
    rawTextNormalized: rawTextNormalized.length >= 4 ? rawTextNormalized : null,
    tokens: extractMatchTokens(combinedText),
  };
}

function applyCorroboratingAdjustments(
  baseScore: number,
  child: PinMatchProfile,
  parent: PinMatchProfile,
  linkedPinLabelMatch: boolean,
): number {
  let score = baseScore;
  if (child.vendorCode && parent.vendorCode) {
    score += child.vendorCode === parent.vendorCode ? 0.04 : -0.12;
  }
  if (child.footage != null && parent.footage != null) {
    score += Math.abs(child.footage - parent.footage) < 0.01 ? 0.04 : -0.12;
  }
  if (
    child.rawTextNormalized &&
    parent.rawTextNormalized &&
    child.rawTextNormalized.length >= 6 &&
    child.rawTextNormalized === parent.rawTextNormalized
  ) {
    score += 0.04;
  }
  if (linkedPinLabelMatch) {
    score += 0.05;
  }
  return Math.max(0, Math.min(1, Number(score.toFixed(4))));
}

export function scoreChildAgainstParent(
  child: PinMatchProfile,
  parent: PinMatchProfile,
  options?: { linkedPinLabelMatch?: boolean },
): { score: number; matchedBy: "catalog" | "raw_text" | "none" } {
  const linkedPinLabelMatch = Boolean(options?.linkedPinLabelMatch);

  if (child.catalogCode && parent.catalogCode) {
    if (child.catalogCode !== parent.catalogCode) {
      return { score: 0, matchedBy: "none" };
    }
    let base = 0.60;
    if (child.catalogConfidence === "high" && parent.catalogConfidence === "high") {
      base = 0.90;
    } else if (
      (child.catalogConfidence === "high" && parent.catalogConfidence === "medium") ||
      (child.catalogConfidence === "medium" && parent.catalogConfidence === "high")
    ) {
      base = 0.84;
    } else if (child.catalogConfidence === "medium" && parent.catalogConfidence === "medium") {
      base = 0.80;
    }
    return {
      score: applyCorroboratingAdjustments(base, child, parent, linkedPinLabelMatch),
      matchedBy: "catalog",
    };
  }

  // One side resolved a catalog code and the other has raw text containing it
  if (child.catalogCode && child.catalogCode.length >= 6 && parent.rawTextNormalized?.includes(child.catalogCode)) {
    return {
      score: applyCorroboratingAdjustments(0.78, child, parent, linkedPinLabelMatch),
      matchedBy: "catalog",
    };
  }
  if (parent.catalogCode && parent.catalogCode.length >= 6 && child.rawTextNormalized?.includes(parent.catalogCode)) {
    return {
      score: applyCorroboratingAdjustments(0.78, child, parent, linkedPinLabelMatch),
      matchedBy: "catalog",
    };
  }

  // Non-catalog raw text comparison
  if (child.rawTextNormalized && parent.rawTextNormalized) {
    if (child.rawTextNormalized.length >= 6 && child.rawTextNormalized === parent.rawTextNormalized) {
      return {
        score: applyCorroboratingAdjustments(0.86, child, parent, linkedPinLabelMatch),
        matchedBy: "raw_text",
      };
    }
    const { jaccard, shared } = computeTokenJaccard(child.tokens, parent.tokens);
    if (shared >= 3 && jaccard >= 0.80) {
      return {
        score: applyCorroboratingAdjustments(0.76, child, parent, linkedPinLabelMatch),
        matchedBy: "raw_text",
      };
    }
    if (shared >= 2 && jaccard > 0) {
      return {
        score: Math.min(0.60, Number((jaccard * 0.65).toFixed(4))),
        matchedBy: "raw_text",
      };
    }
  }

  return { score: 0, matchedBy: "none" };
}

export async function evaluateChildPinMatch(
  child: PinCandidateInput,
  parentCandidates: PinCandidateInput[],
  options: EvaluateChildPinMatchOptions = {},
): Promise<ChildPinMatchDecision> {
  if (child.pin.parentPinId != null) {
    return { status: "skipped", reason: "already_linked", topScore: null, runnerUpScore: null };
  }

  const eligibleParents = parentCandidates.filter((candidate) => candidate.pin.parentPinId == null);
  if (eligibleParents.length === 0) {
    return { status: "skipped", reason: "no_parent_pins", topScore: null, runnerUpScore: null };
  }

  const supplemental = options.supplementalCatalog ?? [];
  const childProfile = buildPinMatchProfile(child, supplemental);
  if (!childProfile.catalogCode && !childProfile.rawTextNormalized) {
    return { status: "skipped", reason: "no_signal", topScore: null, runnerUpScore: null };
  }

  const threshold = options.threshold ?? AUTO_LINK_CONFIDENCE_THRESHOLD;
  const minMargin = options.minMargin ?? AUTO_LINK_MIN_MARGIN;
  const normalizedPhotoLinkedLabel = normalizeLabelNumber(options.linkedPinLabel);

  const scored = eligibleParents.map((parent) => {
    const parentProfile = buildPinMatchProfile(parent, supplemental);
    const linkedPinLabelMatch =
      normalizedPhotoLinkedLabel.length > 0 &&
      normalizeLabelNumber(parent.pin.label) === normalizedPhotoLinkedLabel;
    const { score, matchedBy } = scoreChildAgainstParent(childProfile, parentProfile, {
      linkedPinLabelMatch,
    });
    return { parent, score, matchedBy };
  });

  scored.sort((a, b) => b.score - a.score || a.parent.pin.id - b.parent.pin.id);

  // Optional vision confirmation for borderline or 2-way close candidates
  if (options.visionConfirm && scored.length > 0) {
    const top = scored[0];
    const runnerUp = scored[1];
    const third = scored[2];
    const isBorderline = top.score >= 0.60 && top.score < threshold;
    const isCloseRace =
      runnerUp != null && top.score >= 0.60 && top.score - runnerUp.score < minMargin;
    // Never let an unconfirmed 3rd+ contender win by downgrading the top two.
    const hasUnconfirmedThirdContender =
      third != null && (top.score - third.score < minMargin || third.score >= threshold);

    if ((isBorderline || isCloseRace) && !hasUnconfirmedThirdContender) {
      const toConfirm = isCloseRace ? scored.slice(0, 2) : scored.slice(0, 1);
      const confirmedScores: number[] = [];
      for (const candidate of toConfirm) {
        try {
          const visionScore = await options.visionConfirm({
            childPin: child.pin,
            parentPin: candidate.parent.pin,
            childRawText: child.scanResult?.rawText ?? child.pin.wireDetails ?? null,
            parentRawText: candidate.parent.scanResult?.rawText ?? candidate.parent.pin.wireDetails ?? null,
            baseScore: candidate.score,
          });
          if (typeof visionScore !== "number" || !Number.isFinite(visionScore) || visionScore < 0 || visionScore > 1) break;
          confirmedScores.push(Number((candidate.score * 0.65 + visionScore * 0.35).toFixed(4)));
        } catch {
          // Optional vision confirmation must never fail the deterministic matcher.
          break;
        }
      }
      // A partially evaluated race must never eliminate one rival and let an
      // unconfirmed candidate win. Apply the comparison set atomically.
      if (confirmedScores.length === toConfirm.length) {
        toConfirm.forEach((candidate, index) => { candidate.score = confirmedScores[index]; });
      }
      scored.sort((a, b) => b.score - a.score || a.parent.pin.id - b.parent.pin.id);
    }
  }

  const top = scored[0];
  const runnerUp = scored[1] ?? null;

  if (!top || top.matchedBy === "none" || top.score < threshold) {
    return {
      status: "skipped",
      reason: "low_confidence",
      topScore: top ? top.score : null,
      runnerUpScore: runnerUp ? runnerUp.score : null,
    };
  }

  if (runnerUp && top.score - runnerUp.score < minMargin) {
    return {
      status: "skipped",
      reason: "ambiguous",
      topScore: top.score,
      runnerUpScore: runnerUp.score,
    };
  }

  if (
    child.pin.entryId != null &&
    top.parent.pin.entryId != null &&
    child.pin.entryId !== top.parent.pin.entryId
  ) {
    return {
      status: "skipped",
      reason: "conflicting_entries",
      topScore: top.score,
      runnerUpScore: runnerUp ? runnerUp.score : null,
    };
  }

  return {
    status: "matched",
    parentPinId: top.parent.pin.id,
    parentPinLabel: top.parent.pin.label ?? null,
    score: top.score,
    runnerUpScore: runnerUp ? runnerUp.score : null,
    matchedBy: top.matchedBy,
  };
}

export async function autoLinkChildPinsForPhoto(params: {
  sessionId: number;
  childPhotoId: number;
  actor: { userId: string; username: string };
  targetChildPinIds?: number[];
  requireSettingEnabled?: boolean;
  visionConfirm?: VisionConfirmFn;
}): Promise<AutoLinkSummary> {
  const { sessionId, childPhotoId, actor, targetChildPinIds, requireSettingEnabled = true, visionConfirm } = params;

  if (requireSettingEnabled) {
    const userSettings = await storage.getUserSettings(actor.userId);
    if (!userSettings?.autoLinkChildPins) {
      return {
        enabled: false,
        photoId: childPhotoId,
        linkedCount: 0,
        skippedCount: 0,
        linked: [],
        skipped: [],
      };
    }
  }

  const childPhoto = await storage.getPhoto(childPhotoId);
  if (!childPhoto || childPhoto.sessionId !== sessionId || !childPhoto.isDetailShot || childPhoto.parentPhotoId == null) {
    return {
      enabled: true,
      photoId: childPhotoId,
      linkedCount: 0,
      skippedCount: 0,
      linked: [],
      skipped: [],
    };
  }

  const parentPhoto = await storage.getPhoto(childPhoto.parentPhotoId);
  if (!parentPhoto || parentPhoto.sessionId !== sessionId || parentPhoto.isDetailShot || parentPhoto.parentPhotoId != null) {
    return {
      enabled: true,
      photoId: childPhotoId,
      linkedCount: 0,
      skippedCount: 0,
      linked: [],
      skipped: [],
    };
  }

  const [childPins, parentPins, childScans, parentScans, userCatalogs, sharedCatalogs] = await Promise.all([
    storage.getPhotoPins(childPhoto.id),
    storage.getPhotoPins(parentPhoto.id),
    storage.getPhotoScanResults(childPhoto.id),
    storage.getPhotoScanResults(parentPhoto.id),
    storage.getUserWireCatalogs(actor.userId),
    storage.getSharedWireCatalogs(),
  ]);

  const supplementalCatalog: ParsedCatalogEntry[] = [
    ...userCatalogs.map(userWireCatalogToParsedEntry),
    ...sharedCatalogs.map(userWireCatalogToParsedEntry),
  ];

  const childScanByPinId = new Map(childScans.map((s) => [s.pinId, s]));
  const parentScanByPinId = new Map(parentScans.map((s) => [s.pinId, s]));

  const parentCandidates: PinCandidateInput[] = parentPins.map((pin) => ({
    pin,
    scanResult: parentScanByPinId.get(pin.id) ?? null,
  }));

  const targetIdSet = targetChildPinIds ? new Set(targetChildPinIds) : null;
  const targetChildPins = targetIdSet
    ? childPins.filter((pin) => targetIdSet.has(pin.id))
    : childPins;

  const linked: AutoLinkLinkedItem[] = [];
  const skipped: AutoLinkSkippedItem[] = [];
  let anyEntriesChanged = false;

  for (const childPin of targetChildPins) {
    const decision = await evaluateChildPinMatch(
      {
        pin: childPin,
        scanResult: childScanByPinId.get(childPin.id) ?? null,
      },
      parentCandidates,
      {
        supplementalCatalog,
        linkedPinLabel: childPhoto.linkedPinLabel,
        visionConfirm,
      },
    );

    if (decision.status === "skipped") {
      skipped.push({
        childPinId: childPin.id,
        childPinLabel: childPin.label ?? null,
        reason: decision.reason,
        topScore: decision.topScore,
        runnerUpScore: decision.runnerUpScore,
      });
      continue;
    }

    // Never pass keepEntry: conflicting committed entries must fail safely and remain unlinked.
    const outcome = await storage.linkChildPinToParentPin(
      sessionId,
      childPin.id,
      decision.parentPinId,
    );

    if (outcome.kind === "linked") {
      linked.push({
        childPinId: childPin.id,
        childPinLabel: childPin.label ?? null,
        parentPinId: outcome.parentPin.id,
        parentPinLabel: outcome.parentPin.label ?? null,
        confidence: decision.score,
        matchedBy: decision.matchedBy,
      });
      if (outcome.entriesChanged) anyEntriesChanged = true;
      logActivity(
        sessionId,
        actor.userId,
        actor.username,
        "pin_linked",
        "pin",
        outcome.childPin.id,
        `parent:${outcome.parentPin.id}:auto`,
      );
    } else if (outcome.kind === "duplicate_entry_choice_required") {
      skipped.push({
        childPinId: childPin.id,
        childPinLabel: childPin.label ?? null,
        reason: "conflicting_entries",
        topScore: decision.score,
        runnerUpScore: decision.runnerUpScore,
      });
    } else {
      skipped.push({
        childPinId: childPin.id,
        childPinLabel: childPin.label ?? null,
        reason: "link_rejected",
        topScore: decision.score,
        runnerUpScore: decision.runnerUpScore,
      });
    }
  }

  if (linked.length > 0) {
    broadcastToSession(sessionId, { type: "sync", entity: "pins", sessionId });
    if (anyEntriesChanged) {
      broadcastToSession(sessionId, { type: "sync", entity: "entries", sessionId });
    }
  }

  return {
    enabled: true,
    photoId: childPhotoId,
    linkedCount: linked.length,
    skippedCount: skipped.length,
    linked,
    skipped,
  };
}
