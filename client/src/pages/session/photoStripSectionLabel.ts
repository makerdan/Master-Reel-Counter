export function formatPhotoStripSectionLabel(
  aisle: string | null | undefined,
  section: string | null | undefined,
): string {
  const normalizedAisle = aisle?.trim() ?? "";
  const normalizedSection = section?.trim() ?? "";
  const sectionLabel = normalizedSection ? `Section ${normalizedSection}` : "No Section Set";
  return normalizedAisle ? `Aisle ${normalizedAisle} | ${sectionLabel}` : sectionLabel;
}
