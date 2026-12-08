import type { ScannerApplyJobItem, ScannerApplyJobSummary } from "@shared/scannerApply";
import { toBaseFeet, type UnitType } from "./unit-conversion";

export interface ApplyableCardLike {
  pin: {
    id: number;
    photoId: number;
    xPercent: number;
    yPercent: number;
    label?: string | null;
    reelCount?: number | null;
    entryId?: number | null;
    draftClientId?: string | null;
    flagged?: boolean | null;
  };
  included: boolean;
  isDraft: boolean;
  result?: unknown;
  matchResult?: {
    match?: {
      wireType?: string | null;
      wireSize?: string | null;
      color?: string | null;
      conductors?: string | null;
    } | null;
  };
  editCatalog: string;
  editFootage: string;
  editVendor: string;
}

export function buildScannerApplyPayload<T extends ApplyableCardLike>(
  cardsToApply: T[],
  currentUnit: UnitType,
  isIncomplete: (card: T) => boolean,
): { items: ScannerApplyJobItem[]; blocked: string[] } {
  const items: ScannerApplyJobItem[] = [];
  const blocked: string[] = [];

  for (const card of cardsToApply) {
    if (!card.included) continue;
    const hasData = !!(card.result || card.editCatalog || card.editVendor);
    if (!hasData) continue;

    if (isIncomplete(card)) {
      blocked.push(card.pin.label || `Pin ${card.pin.id}`);
      continue;
    }

    const displayFootage = card.editFootage ? (Number.parseInt(card.editFootage, 10) || null) : null;
    const footage = displayFootage != null ? toBaseFeet(displayFootage, currentUnit) : null;

    items.push({
      pinId: card.pin.id,
      photoId: card.pin.photoId,
      isDraft: card.isDraft,
      xPercent: card.pin.xPercent,
      yPercent: card.pin.yPercent,
      label: card.pin.label ?? null,
      reelCount: card.pin.reelCount ?? 1,
      entryId: card.pin.entryId ?? null,
      draftClientId: card.pin.draftClientId ?? null,
      flagged: Boolean(card.pin.flagged),
      wireDetails: card.editCatalog ? card.editCatalog.toUpperCase() : "",
      vendorCode: card.editVendor ? card.editVendor.toUpperCase() : "",
      footage,
      wireType: card.matchResult?.match?.wireType ?? null,
      gauge: card.matchResult?.match?.wireSize ?? null,
      color: card.matchResult?.match?.color ?? null,
      conductors: card.matchResult?.match?.conductors ?? null,
    });
  }

  return { items, blocked };
}

const STATUS_RANK: Record<ScannerApplyJobSummary["status"], number> = {
  queued: 0,
  running: 1,
  completed: 2,
  failed: 2,
};

/**
 * Guard against out-of-order WebSocket / polling updates regressing progress
 * for the same job, while always accepting a newer job by createdAt.
 */
export function shouldAcceptScannerApplyJobUpdate(
  current: ScannerApplyJobSummary | null,
  incoming: ScannerApplyJobSummary,
): boolean {
  if (!current) return true;
  if (current.id !== incoming.id) {
    return new Date(incoming.createdAt).getTime() >= new Date(current.createdAt).getTime();
  }
  const currentRank = STATUS_RANK[current.status];
  const incomingRank = STATUS_RANK[incoming.status];
  if (incomingRank !== currentRank) {
    return incomingRank > currentRank;
  }
  if (incoming.processedItems !== current.processedItems) {
    return incoming.processedItems > current.processedItems;
  }
  return new Date(incoming.updatedAt).getTime() >= new Date(current.updatedAt).getTime();
}

export function reconcileScannerApplyCards<T extends { pin: { id: number }; included: boolean }>(
  cards: T[],
  succeededPinIds: number[],
): { remaining: T[]; clearedAll: boolean } {
  const successSet = new Set(succeededPinIds);
  const remaining = cards
    .filter((c) => !successSet.has(c.pin.id))
    .map((c) => ({ ...c, included: false }));
  return { remaining, clearedAll: remaining.length === 0 };
}

export function pruneAppliedPinIdsFromLocalResults<T extends { pinId: number }>(
  savedResults: T[],
  succeededPinIds: number[],
): T[] {
  if (succeededPinIds.length === 0) return savedResults;
  const successSet = new Set(succeededPinIds);
  return savedResults.filter((item) => !successSet.has(item.pinId));
}
