export type EntryPhotoStatus = "pinned" | "no-pin" | "no-photo";

export function classifyEntryPhotoStatus(
  entry: { id: number; photoId: number | null },
  pinnedEntryIds: ReadonlySet<number>,
  sessionPhotoIds: ReadonlySet<number>,
): EntryPhotoStatus {
  if (pinnedEntryIds.has(entry.id)) return "pinned";
  if (entry.photoId != null && sessionPhotoIds.has(entry.photoId)) return "no-pin";
  return "no-photo";
}
