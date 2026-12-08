export const UNREADABLE_SENTINEL = "[unreadable]";

export type EditEntryFocusField =
  | "aisle"
  | "section"
  | "reelTag"
  | "manufacturer"
  | "reelCount"
  | "footage"
  | "notes";

export interface EditEntryFocusInput {
  aisle?: string | null;
  section?: string | null;
  reelTag?: string | null;
  manufacturer?: string | null;
  reelCount?: number | null;
  footage?: number | null;
  notes?: string | null;
}

function isReceivingAisle(aisle: string | null | undefined): boolean {
  return aisle?.trim().toLowerCase() === "receiving";
}

function isMissingText(value: string | null | undefined): boolean {
  if (value == null) return true;
  const trimmed = value.trim();
  return trimmed.length === 0 || trimmed === UNREADABLE_SENTINEL;
}

/**
 * Resolve which editable field in the Edit Entry dialog should receive initial
 * keyboard focus. Walks core fields in top-to-bottom form order, skipping
 * Section when the aisle is Receiving, treating `0` footage as populated, and
 * treating unreadable-data sentinels as missing (including unreadable Notes).
 * Falls back to Aisle when all core fields are populated and Notes is readable.
 */
export function getEditEntryInitialFocusField(entry: EditEntryFocusInput): EditEntryFocusField {
  if (isMissingText(entry.aisle)) return "aisle";
  if (!isReceivingAisle(entry.aisle) && isMissingText(entry.section)) return "section";
  if (isMissingText(entry.reelTag)) return "reelTag";
  if (isMissingText(entry.manufacturer)) return "manufacturer";
  if (entry.reelCount == null || !Number.isFinite(entry.reelCount) || entry.reelCount < 1) {
    return "reelCount";
  }
  if (entry.footage == null || !Number.isFinite(entry.footage)) return "footage";
  if (entry.notes?.trim() === UNREADABLE_SENTINEL) return "notes";
  return "aisle";
}
