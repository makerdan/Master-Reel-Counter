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

export function reserveAutoSectionRange(
  storedNextSection: number | undefined,
  minimumNextSection: number,
  count: number,
  step = 1,
): { sections: string[]; nextSection: number } {
  if (!Number.isInteger(minimumNextSection) || minimumNextSection < 1) {
    throw new Error("The minimum automatic section must be a positive integer");
  }
  if (!Number.isInteger(count) || count < 0) {
    throw new Error("The automatic section reservation count must be a non-negative integer");
  }
  if (!Number.isInteger(step) || step < 1) {
    throw new Error("The automatic section advance step must be a positive integer");
  }
  if (storedNextSection !== undefined && (!Number.isInteger(storedNextSection) || storedNextSection < 1)) {
    throw new Error("The stored automatic section must be a positive integer");
  }

  const firstSection = Math.max(storedNextSection ?? 1, minimumNextSection);
  const sections = Array.from({ length: count }, (_, index) =>
    String(firstSection + index * step).padStart(3, "0"),
  );
  return { sections, nextSection: firstSection + count * step };
}
