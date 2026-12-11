export type AutoSectionRecord = {
  aisle?: string | null;
  section?: string | number | null;
};

const AUTO_NUMBERED_AISLES = new Set(["receiving", "damages"]);

export function getQuickEntryDefaultSection(
  aisle: string | null | undefined,
  defaultSection: string | undefined,
  getNextSection?: (aisle: string) => string | undefined,
): string {
  const normalizedAisle = (aisle ?? "").trim().toLowerCase();
  const nextSection = isAutoNumberedAisle(aisle) ? getNextSection?.(aisle!.trim()) : undefined;

  if (normalizedAisle === "damages" && nextSection) return nextSection;
  if (normalizedAisle === "receiving" && !defaultSection?.trim() && nextSection) return nextSection;
  return defaultSection || "";
}

export function shouldUpdateQuickEntrySection(
  currentSection: string,
  previousDefaultSection: string,
  manuallyEdited = false,
): boolean {
  return !manuallyEdited && (!currentSection || currentSection === previousDefaultSection);
}

export function isAutoNumberedAisle(aisle: string | null | undefined): boolean {
  return AUTO_NUMBERED_AISLES.has((aisle ?? "").trim().toLowerCase());
}

export function getNextAutoSection(
  aisle: string | null | undefined,
  records: readonly AutoSectionRecord[],
  step = 1,
): string {
  const sections = records
    .filter(record => (record.aisle ?? "").trim().toLowerCase() === (aisle ?? "").trim().toLowerCase())
    .map(record => Number.parseInt(String(record.section ?? "0"), 10))
    .filter(Number.isFinite);
  const maxSection = sections.length > 0 ? Math.max(...sections) : 0;
  return String(maxSection + step).padStart(3, "0");
}
