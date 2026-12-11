import type { Request } from "express";

export interface AuthenticatedUser {
  claims: {
    sub: string;
    email?: string;
    first_name?: string;
    last_name?: string;
    username?: string;
  };
}

/** An authenticated Express request with a caller-selected body type. */
export interface AuthenticatedRequest<TBody = Record<string, unknown>>
  extends Request<Record<string, string>> {
  user: AuthenticatedUser;
  body: TBody;
}

/** Body shape for POST /api/uploads/direct (multipart; body fields are minimal). */
export interface UploadBody {
  sessionId?: string;
}

/** Body shape for POST /api/sessions/:sessionId/photos. */
export interface PhotoCreateBody {
  registrationKey?: string;
  objectStorageKey?: string;
  originalFilename?: string;
  objectPath?: string;
  mimeType?: string;
  aisle?: string;
  section?: string;
  autoSection?: boolean;
  autoSectionStep?: number;
  notes?: string;
  isReceiving?: boolean | string;
  isOnFloor?: boolean | string;
  fileSize?: number;
  rotation?: number;
  capturedAt?: string;
  width?: number;
  height?: number;
}

/** Body shape for POST /api/sessions/:sessionId/entries. */
export interface EntryCreateBody {
  aisle?: string;
  section?: string;
  category?: string;
  footage?: number;
  manufacturer?: string;
  reelCount?: number;
  notes?: string;
  reelTag?: string;
  photoId?: number;
  position?: string;
  unitType?: string;
  pinCommit?: EntryPinCommit;
}

export interface EntryPinCommit {
  photoId: number;
  draftClientId: string;
  xPercent: number;
  yPercent: number;
  label?: string | null;
  reelCount?: number;
  wireDetails?: string | null;
  vendorCode?: string | null;
  footage?: number | null;
  flagged?: boolean;
  flagReason?: string | null;
}

/** Body shape for POST /api/photos/:photoId/pins. */
export interface PinCreateBody {
  x?: number;
  y?: number;
  label?: string;
  notes?: string;
  photoUrl?: string;
  isDraft?: boolean;
  scale?: number;
}
