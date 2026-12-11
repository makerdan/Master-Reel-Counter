export type AutoSectionRecord = {
  aisle?: string | null;
  section?: string | number | null;
};

const AUTO_NUMBERED_AISLES = new Set(["receiving", "damages"]);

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
