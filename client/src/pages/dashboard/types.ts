import type { Session, Folder as FolderType } from "@shared/schema";

export type SessionWithStats = Session & {
  entryCount: number;
  totalFootage: number;
  sectionCount: number;
  photoCount: number;
  firstPhotoAt: string | null;
  lastPhotoAt: string | null;
  thumbnailKey: string | null;
  collaboratorUsernames: string[];
  wireTypes?: string[];
};

export type SharedSessionWithStats = SessionWithStats & {
  role: string;
  ownerUsername?: string;
};

export type DashboardFolder = FolderType;

export type SortField = "date" | "name" | "entries" | "footage";
export type SortDirection = "asc" | "desc";

export type SearchResult = {
  ownedIds: number[];
  sharedIds: number[];
  reasons: Record<number, string[]>;
  entrySnippets?: Record<number, { field: string; preview: string }[]>;
  encryptionActive?: boolean;
  wireTypeFilterDisabled?: boolean;
};
