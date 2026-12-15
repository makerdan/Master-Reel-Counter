import { db } from "./db";
import { randomUUID } from "node:crypto";
import { findLiveGuest } from "./guest-sessions";
import { IMAGE_UPLOAD_MAX_BYTES } from "./lib/imageUpload";
import { calculateActivityStreaks, dateKeyInTimezone, localActivityDate, localActivityTimestamp } from "./activity-statistics";
import { eq, and, desc, asc, inArray, notInArray, sql, count, sum, min, max, ilike, or, isNull, isNotNull, lt, gt, lte } from "drizzle-orm";
import { canonicalPhysicalObjectKey } from "./replit_integrations/object_storage/objectStorageClient.mjs";
import { users } from "@shared/models/auth";
import {
  countingSessions,
  photos,
  entries,
  pins,
  userSettings,
  sessionCollaborators,
  sessionInviteLinks,
  folders,
  activityLogs,
  comments,
  type InsertSession,
  type Session,
  type InsertPhoto,
  type Photo,
  type InsertEntry,
  type Entry,
  type InsertPin,
  type Pin,
  type UserSettings,
  type InsertCollaborator,
  type Collaborator,
  type InsertInviteLink,
  type InviteLink,
  type InsertFolder,
  type Folder,
  type InsertActivityLog,
  type ActivityLog,
  type InsertComment,
  type Comment,
  feedback,
  type Feedback,
  type InsertFeedback,
  scanResults,
  type ScanResult,
  type InsertScanResult,
  dismissedDuplicates,
  type DismissedDuplicate,
  userWireCatalogs,
  sharedWireCatalogs,
  type SharedWireCatalog,
  type InsertSharedWireCatalog,
  type UserWireCatalog,
  type InsertUserWireCatalog,
  reviewResponses,
  type ReviewResponse,
  type InsertReviewResponse,
  uploadIntents,
  type UploadIntent,
  type PhotoUndoRestoreMetadata,
  storageCleanupRetries,
  type StorageCleanupRetry,
  sessionInventoryFiles,
  type SessionInventoryFile,
  profileImageRevisions,
  profileImageCleanupJobs,
  type ProfileImageCleanupJob,
  aiModelSettings,
  type AiModelSettings,
} from "@shared/schema";
import { getDefaultAiModelSelections } from "./providers/approved-models";
import { PHOTO_STORAGE_QUOTA_BYTES } from "@shared/storage-limits";

export function physicalObjectKeyAliases(objectPath: string): [string, string] {
  const physicalKey = canonicalPhysicalObjectKey(objectPath);
  return [physicalKey, `/objects${physicalKey}`];
}

const SESSION_INVENTORY_LOCK_NAMESPACE = 5_452_102;
const PHOTO_STORAGE_QUOTA_LOCK_NAMESPACE = 5_452_103;
type PhotoQuotaTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class PhotoStorageQuotaExceededError extends Error {
  constructor() {
    super("Your account has reached its 10 GiB photo storage limit.");
    this.name = "PhotoStorageQuotaExceededError";
  }
}

export type PhotoUploadReservation = {
  objectPath: string;
  userId: string;
  reservedBytes: number;
};

async function getPhotoStorageBytesForAccount(
  tx: PhotoQuotaTransaction,
  userId: string,
  excludePhotoId?: number,
): Promise<number> {
  const photoScope = excludePhotoId === undefined
    ? eq(countingSessions.userId, userId)
    : and(eq(countingSessions.userId, userId), sql`${photos.id} <> ${excludePhotoId}`);
  const [photoUsage] = await tx.select({
    bytes: sql<string>`coalesce(sum(CASE WHEN ${photos.fileSize} > 0 THEN ${photos.fileSize} ELSE ${IMAGE_UPLOAD_MAX_BYTES} END), 0)`,
  }).from(photos)
    .innerJoin(countingSessions, eq(photos.sessionId, countingSessions.id))
    .where(photoScope);
  const [intentUsage] = await tx.select({
    bytes: sql<string>`coalesce(sum(CASE WHEN ${uploadIntents.reservedBytes} > 0 THEN ${uploadIntents.reservedBytes} ELSE ${IMAGE_UPLOAD_MAX_BYTES} END), 0)`,
  }).from(uploadIntents)
    .where(eq(uploadIntents.userId, userId));
  return Number(photoUsage?.bytes ?? 0) + Number(intentUsage?.bytes ?? 0);
}

export async function assertPhotoStorageQuota(
  tx: PhotoQuotaTransaction,
  userId: string,
  additionalBytes: number,
  excludePhotoId?: number,
): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(
    ${PHOTO_STORAGE_QUOTA_LOCK_NAMESPACE}, hashtext(${userId})
  )`);
  const usedBytes = await getPhotoStorageBytesForAccount(tx, userId, excludePhotoId);
  if (!Number.isSafeInteger(additionalBytes) || additionalBytes < 0 ||
      usedBytes + additionalBytes > PHOTO_STORAGE_QUOTA_BYTES) {
    throw new PhotoStorageQuotaExceededError();
  }
}

export type ProfileImageType = "avatar" | "logo";
export const PROFILE_IMAGE_CLEANUP_MAX_RETRIES = 6;
export const PROFILE_IMAGE_CLEANUP_BATCH_SIZE = 50;

export type ProfileImageReplacementResult =
  | {
      kind: "applied";
      currentKey: string | null;
      previousKey: string | null;
      user?: typeof users.$inferSelect;
      settings?: UserSettings;
    }
  | {
      kind: "stale";
      currentKey: string | null;
      user?: typeof users.$inferSelect;
      settings?: UserSettings;
    };

/** Consume server-issued ownership proof in the same transaction as registration. */
export async function consumePhotoUploadIntent(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  objectPath: string,
  userId: string,
  sessionId?: number,
): Promise<{ reservedBytes?: number; restoreMetadata?: PhotoUndoRestoreMetadata }> {
  const guestUpload = userId.startsWith("guest_");
  const [intent] = await tx.select({
    id: uploadIntents.id,
    guestId: guestUpload ? uploadIntents.guestId : sql<string | null>`NULL`,
    sessionId: guestUpload ? uploadIntents.sessionId : sql<number | null>`NULL`,
    expiresAt: guestUpload ? uploadIntents.expiresAt : sql<Date | null>`NULL`,
    reservedBytes: uploadIntents.reservedBytes,
    restoreMetadata: uploadIntents.restoreMetadata,
  }).from(uploadIntents)
    .where(and(
      inArray(uploadIntents.objectPath, physicalObjectKeyAliases(objectPath)),
      eq(uploadIntents.userId, userId),
    )).for("update").limit(1);
  if (!intent) throw new InvalidPhotoUploadIntentError();
  if (userId.startsWith("guest_")) {
    const guest = await findLiveGuest({ id: userId }, tx, true);
    if (!guest || guest.role !== "editor" || guest.sessionId !== sessionId ||
        intent.guestId !== guest.id || intent.sessionId !== guest.sessionId ||
        !intent.expiresAt || intent.expiresAt <= new Date() ||
        !intent.reservedBytes || intent.reservedBytes <= 0) throw new InvalidPhotoUploadIntentError();
  }
  await tx.delete(uploadIntents).where(eq(uploadIntents.id, intent.id));
  return {
    reservedBytes: intent.reservedBytes ?? undefined,
    restoreMetadata: intent.restoreMetadata ?? undefined,
  };
}

export type InviteJoinResult =
  | { kind: "invalid" | "expired" | "missing_session" }
  | { kind: "joined" | "owner" | "member"; session: Session };

export type CommentUpdateResult =
  | { kind: "updated"; comment: Comment }
  | { kind: "locked" }
  | { kind: "comment_not_found" }
  | { kind: "session_not_found" }
  | { kind: "forbidden"; reason: "view_only" | "not_author" };

export type CommentCreateResult =
  | { kind: "created"; comment: Comment }
  | { kind: "locked" }
  | { kind: "session_not_found" }
  | { kind: "forbidden"; reason: "view_only" };

export type CommentDeleteResult =
  | { kind: "deleted" }
  | { kind: "locked" }
  | { kind: "comment_not_found" }
  | { kind: "session_not_found" }
  | { kind: "forbidden"; reason: "not_author" };

/**
 * Promote direct children and clear folder snapshots before removal. This
 * helper is exported so the destructive database operation can be exercised
 * against an isolated Drizzle database.
 */
export async function permanentlyDeleteFolderData(database: typeof db, id: number): Promise<void> {
  const [folder] = await database.select({
    parentFolderId: folders.parentFolderId,
    userId: folders.userId,
  }).from(folders).where(eq(folders.id, id));
  if (!folder) return;

  await database.update(folders)
    .set({
      parentFolderId: folder.parentFolderId,
      trashedFromParentFolderId: null,
    })
    .where(and(
      eq(folders.parentFolderId, id),
      eq(folders.userId, folder.userId),
    ));
  await database.update(folders)
    .set({ trashedFromParentFolderId: null })
    .where(and(
      eq(folders.trashedFromParentFolderId, id),
      eq(folders.userId, folder.userId),
    ));
  await database.update(countingSessions)
    .set({ folderId: null, trashedFromFolderId: null })
    .where(and(
      eq(countingSessions.userId, folder.userId),
      or(
        eq(countingSessions.folderId, id),
        eq(countingSessions.trashedFromFolderId, id),
      ),
    ));
  await database.delete(folders).where(eq(folders.id, id));
}

export class InvalidPhotoUploadIntentError extends Error {
  constructor() {
    super("Photo upload intent is invalid or expired");
    this.name = "InvalidPhotoUploadIntentError";
  }
}

export class DraftPinRestoreConflictError extends Error {
  constructor() {
    super("A newer draft uses this label. The deleted draft could not be restored.");
    this.name = "DraftPinRestoreConflictError";
  }
}

export class PhotoRegistrationAccessError extends Error {
  constructor(public readonly reason: "session_not_found" | "forbidden" | "locked") {
    super(reason === "session_not_found" ? "Session not found"
      : reason === "forbidden" ? "You don't have permission to add photos"
      : "This session is locked");
    this.name = "PhotoRegistrationAccessError";
  }
}

export interface IStorage {
  createSession(session: InsertSession): Promise<Session>;
  getSession(id: number): Promise<Session | undefined>;
  getSessionInventoryFile(sessionId: number): Promise<SessionInventoryFile | undefined>;
  replaceSessionInventoryFile(sessionId: number, file: Pick<SessionInventoryFile, "objectPath" | "originalFilename" | "fileSize" | "updatedByUserId">): Promise<{
    file: SessionInventoryFile;
    previousObjectPath: string | null;
  }>;
  deleteSessionInventoryFile(sessionId: number): Promise<SessionInventoryFile | undefined>;
  getUserSessions(userId: string, options?: { trash?: boolean; limit?: number; offset?: number }): Promise<{ sessions: Session[]; total: number }>;
  updateSession(id: number, data: Partial<Session>): Promise<Session | undefined>;
  /**
   * Atomically sets `reviewCohort` for a session only when it is currently NULL.
   * Returns the updated session if the write succeeded, or undefined if the
   * cohort was already set (another request raced and won).
   * Does NOT touch `lastUpdatedAt` — cohort anchoring is not a content change.
   */
  setSessionReviewCohort(id: number, cohort: { userId: string; username: string }[]): Promise<Session | undefined>;
  /**
   * Optimistic-locking update: only writes if `lastUpdatedAt` on the row still
   * matches `expectedLastUpdatedAt`. Returns the updated row on success, or
   * `undefined` if the row was concurrently modified (timestamp mismatch).
   * The caller should surface this as a SESSION_VERSION_CONFLICT error so the
   * client can reload and retry.
   */
  updateSessionIfUnchanged(id: number, expectedLastUpdatedAt: Date, data: Partial<Session>): Promise<Session | undefined>;
  softDeleteSession(id: number): Promise<void>;
  restoreSession(id: number): Promise<void>;
  deleteSession(id: number): Promise<string | null>;
  getExpiredTrashSessions(olderThanDays: number): Promise<Session[]>;

  createPhoto(photo: InsertPhoto): Promise<Photo>;
  atomicCreatePhoto(
    photo: InsertPhoto,
    ext: string,
    autoSection?: { autoSection?: boolean; autoSectionStep?: number },
    options?: { preserveOriginalFilename?: boolean; preserveCreatedAt?: Date },
  ): Promise<Photo>;
  getPhoto(id: number): Promise<Photo | undefined>;
  getPhotoByStorageKey(key: string): Promise<Photo | undefined>;
  getSessionPhotos(sessionId: number): Promise<Photo[]>;
  getSessionPhotosPaginated(sessionId: number, limit: number, offset: number): Promise<{ photos: Photo[]; total: number }>;
  getStickerScanPhotoPage(sessionId: number, limit: number, afterId?: number, snapshotMaxId?: number): Promise<{
    photos: Photo[]; total: number; snapshotMaxId: number;
  }>;
  updatePhoto(
    id: number,
    data: Partial<Photo>,
    expectedRelationship?: Pick<Photo, "isDetailShot" | "parentPhotoId" | "linkedPinLabel">,
  ): Promise<Photo | undefined>;
  /**
   * Deletes a photo and its transitive dependents in a single transaction:
   * 1. Detail shots that referenced this photo as their parent are demoted to
   *    standalone photos (parentPhotoId cleared, isDetailShot = false).
   * 2. Any entries that were linked to a committed pin on this photo are hard-
   *    deleted (pin → entryId was non-null), removing the inventory record.
   * 3. Remaining entries directly attached to the photo (photoId FK) are also
   *    deleted.
   * 4. The photo row itself is deleted (cascades remove its pins via FK).
   * NOTE: object-storage cleanup (deleting the actual file) is the caller's
   * responsibility and happens outside this method.
   */
  deletePhoto(id: number, restoreUserId?: string): Promise<void>;
  isObjectKeyShared(key: string, excludePhotoIds: number | number[]): Promise<boolean>;
  recordStorageCleanupRetry(key: string, delayMs?: number): Promise<void>;
  getDueStorageCleanupRetries(limit?: number): Promise<StorageCleanupRetry[]>;
  deferStorageCleanupRetry(key: string): Promise<void>;
  completeStorageCleanupRetry(key: string): Promise<void>;
  /**
   * Returns a paginated slice of ALL photo rows across all sessions, ordered by
   * ascending ID. Used by the admin orphaned-photo-rows scan to walk every row
   * and check whether the corresponding object-storage file still exists.
   */
  getAllPhotosPaginated(limit: number, offset: number): Promise<{
    photos: Array<Pick<Photo, "id" | "objectStorageKey" | "sessionId" | "createdAt">>;
    total: number;
  }>;

  createEntry(entry: InsertEntry): Promise<Entry>;
  getEntry(id: number): Promise<Entry | undefined>;
  getSessionEntries(sessionId: number): Promise<Entry[]>;
  getSessionEntriesPaginated(sessionId: number, limit: number, offset: number): Promise<{ entries: Entry[]; total: number }>;
  updateEntry(id: number, data: Partial<Entry>): Promise<Entry | undefined>;
  deleteEntry(id: number, sessionId: number): Promise<void>;
  deleteEntryIfUpdatedAt(id: number, sessionId: number, updatedAt: Date): Promise<boolean>;

  createPin(pin: InsertPin): Promise<Pin>;
  /**
   * Atomically creates a pin, deduplicating by (photoId, label).
   * If a pin with the same non-null label already exists on this photo
   * (e.g. from a concurrent request or network retry), the existing pin is
   * returned instead of inserting a duplicate.
   */
  atomicCreatePin(pin: InsertPin): Promise<Pin>;
  /**
   * Replaces all draft (non-committed) pins for a photo inside a single
   * database transaction. The delete-then-insert is atomic, so concurrent
   * requests cannot observe a partially-deleted intermediate state.
   */
  replaceDraftPins(photoId: number, newPins: Array<{
    pinId?: number;
    xPercent: number; yPercent: number; label?: string | null;
    reelCount?: number; wireDetails?: string | null; vendorCode?: string | null;
    footage?: number | null; flagged?: boolean; flagReason?: string | null;
    draftClientId?: string | null;
    stickerGeometry?: Pin["stickerGeometry"];
  }>, deletedClientIds?: string[], options?: { stickerPreparation?: boolean; restoreDeletedClientIds?: string[] }): Promise<Pin[]>;
  getPin(id: number): Promise<Pin | undefined>;
  getPhotoPins(photoId: number): Promise<Pin[]>;
  getSessionPins(sessionId: number): Promise<Pin[]>;
  getSessionPinsPaginated(sessionId: number, limit: number, offset: number): Promise<{ pins: Pin[]; total: number }>;
  updatePin(id: number, data: Partial<Pin>): Promise<Pin | undefined>;
  updatePinIfUpdatedAt(id: number, updatedAt: Date, data: Partial<Pin>): Promise<Pin | undefined>;
  deletePin(id: number): Promise<void>;
  deletePinPreservingSharedEntry(
    pinId: number,
    sessionId: number,
    expectedUpdatedAt?: Date,
  ): Promise<
    | { kind: "deleted"; deletedEntryId: number | null; entryChanged: boolean }
    | { kind: "not_found" }
    | { kind: "conflict" }
  >;
  linkChildPinToParentPin(
    sessionId: number,
    childPinId: number,
    parentPinId: number,
    keepEntry?: "child" | "parent",
  ): Promise<
    | { kind: "linked"; childPin: Pin; parentPin: Pin; keptEntryId: number | null; deletedEntryId: number | null; entriesChanged: boolean }
    | { kind: "not_found" }
    | { kind: "invalid_scope"; message: string }
    | { kind: "duplicate_entry_choice_required"; childEntryId: number; parentEntryId: number }
  >;
  unlinkChildPinFromParentPin(sessionId: number, childPinId: number): Promise<Pin | undefined>;
  clearParentPinLinksForPhoto(photoId: number): Promise<void>;
  /**
   * Atomically keeps one pin and deletes all other pins in a duplicate group.
   * Runs inside a single DB transaction. Only pins whose photo belongs to
   * `sessionId` are touched — any IDs from other sessions are silently
   * ignored (IDOR protection / defense-in-depth). Pin IDs that no longer
   * exist (concurrent keep) are also silently skipped. Also deletes any
   * entries linked to the deleted pins.
   */
  batchKeepPins(sessionId: number, pinIdToKeep: number, pinIdsToDelete: number[]): Promise<{ deletedCount: number }>;

  getSessionIncompletePins(sessionId: number): Promise<{ photoId: number; incompleteCount: number }[]>;
  resolveParentPinForDetailShot(detailPhotoId: number, entryId: number, sessionId: number): Promise<void>;
  getSessionFlaggedPins(sessionId: number): Promise<Pin[]>;
  getUserSettings(userId: string): Promise<UserSettings | undefined>;
  upsertUserSettings(userId: string, data: Partial<UserSettings>): Promise<UserSettings>;
  getAiModelSettings(): Promise<{
    scanModelId: string;
    helpChatModelId: string;
    updatedBy: string | null;
    updatedAt: Date | null;
  }>;
  upsertAiModelSettings(data: {
    scanModelId: string;
    helpChatModelId: string;
    updatedBy?: string | null;
  }): Promise<AiModelSettings>;
  getAllUserEntries(userId: string): Promise<Entry[]>;
  bulkUpdateEntries(entriesToUpdate: { id: number; data: Partial<Entry> }[]): Promise<void>;
  getSessionStats(sessionIds: number[]): Promise<Map<number, { entryCount: number; totalFootage: number; sectionCount: number }>>;
  getSessionPhotoStats(sessionIds: number[]): Promise<Map<number, { photoCount: number; firstPhotoAt: Date | null; lastPhotoAt: Date | null }>>;
  getSessionThumbnails(sessionIds: number[]): Promise<Map<number, string>>;
  getSessionCollaboratorUsernames(sessionIds: number[]): Promise<Map<number, string[]>>;
  getSessionWireTypes(sessionIds: number[]): Promise<Map<number, string[]>>;

  addCollaborator(data: InsertCollaborator): Promise<Collaborator>;
  joinSessionByInvite(token: string, userId: string, username: string): Promise<InviteJoinResult>;
  getSessionCollaborators(sessionId: number): Promise<Collaborator[]>;
  getCollaborator(sessionId: number, userId: string): Promise<Collaborator | undefined>;
  removeCollaborator(id: number, sessionId: number): Promise<Collaborator | undefined>;
  removeCollaboratorBySessionAndUser(sessionId: number, userId: string): Promise<void>;
  updateCollaboratorRole(id: number, sessionId: number, role: string): Promise<Collaborator | undefined>;
  transferSessionOwnership(sessionId: number, newOwnerId: string, newOwnerUsername: string): Promise<void>;
  getSharedSessions(userId: string): Promise<(Session & { role: string; ownerUsername?: string })[]>;

  createInviteLink(data: InsertInviteLink): Promise<InviteLink>;
  getInviteLinkById(id: number): Promise<InviteLink | undefined>;
  getInviteLinkByToken(token: string): Promise<InviteLink | undefined>;
  getSessionInviteLinks(sessionId: number): Promise<InviteLink[]>;
  revokeInviteLink(id: number): Promise<void>;
  incrementInviteLinkUsedCount(id: number): Promise<void>;

  createFolder(folder: InsertFolder): Promise<Folder>;
  getUserFolders(userId: string): Promise<Folder[]>;
  getTrashedFolders(userId: string): Promise<Folder[]>;
  getFolder(id: number): Promise<Folder | undefined>;
  updateFolder(id: number, data: Partial<Folder>): Promise<Folder | undefined>;
  softDeleteFolder(id: number): Promise<void>;
  /**
   * Restores a soft-deleted folder by clearing its deletedAt timestamp.
   * Also relinks any sessions that have trashedFromFolderId matching this
   * folder and are still active (deletedAt IS NULL) — their folderId is
   * restored to this folder and trashedFromFolderId is cleared.
   * Returns the count of sessions that were relinked.
   */
  restoreFolder(id: number): Promise<{ relinkedCount: number; relinkedSessionNames: string[] }>;
  permanentDeleteFolder(id: number): Promise<void>;
  deleteFolder(id: number): Promise<void>;
  getExpiredTrashFolders(olderThanDays: number): Promise<Folder[]>;
  /**
   * Deep-copies a session into a new row owned by `userId`.
   * Copies all photos, entries, and pins, updating foreign-key references to
   * point at the new rows. If `copyFileCallback` is provided it is called for
   * each photo's objectStorageKey so the caller can duplicate the underlying
   * file in object storage; otherwise the new photo rows share the same key as
   * the originals (shallow copy of storage objects).
   * The duplicate is placed in `targetFolderId` (null = no folder).
   */
  duplicateSession(sessionId: number, userId: string, targetFolderId: number | null, name?: string, copyFileCallback?: (srcKey: string, destinationKey: string) => Promise<string>): Promise<Session>;
  resetSessionToPhotos(sessionId: number): Promise<void>;
  /**
   * Full-text + structured filter search across sessions the user owns or
   * collaborates on. `query` is matched against session name, location,
   * description, and (when `searchInside` is true) against entry fields.
   * Filters are applied on the server and combined with AND semantics.
   * Returns two separate ID lists (ownedIds / sharedIds) so the dashboard can
   * preserve its owned-vs-shared display grouping. `reasons` maps each matched
   * session ID to a human-readable list of why it matched (e.g. "name", "aisle
   * A-12"). `entrySnippets` provides a short field+value preview for inside-
   * search matches, used to render match highlights in the UI.
   * NOTE: when encoding (encryption) is enabled, entry-level fields are stored
   * ciphertext and cannot be searched; wire-type filters are also limited.
   */
  searchUserSessions(userId: string, query: string, searchInside: boolean, filters?: {
    status?: string;
    collaborator?: string;
    minFootage?: number;
    dateMonth?: number;
    dateYear?: number;
    wireType?: string;
  }): Promise<{ ownedIds: number[]; sharedIds: number[]; reasons: Record<number, string[]>; entrySnippets?: Record<number, { field: string; preview: string }[]>; encryptionActive?: boolean }>;
  searchSessionEntries(sessionId: number, query: string, encodingEnabled?: boolean): Promise<{ matches: { entryId: number; field: string; preview: string }[]; encryptionActive: boolean }>;

  createActivityLog(log: InsertActivityLog): Promise<ActivityLog>;
  getSessionActivityLogs(sessionId: number, limit?: number, offset?: number, userId?: string): Promise<{ logs: ActivityLog[]; total: number }>;
  getSessionActivityUsers(sessionId: number): Promise<Array<{ userId: string; username: string | null }>>;

  createCommentWithCurrentAccess(
    comment: InsertComment,
    onCreated: (comment: Comment) => void,
  ): Promise<CommentCreateResult>;
  getSessionComments(sessionId: number): Promise<Comment[]>;
  getComment(id: number): Promise<Comment | undefined>;
  updateCommentWithCurrentAccess(
    id: number,
    userId: string,
    text: string,
    onUpdated: (comment: Comment) => void,
  ): Promise<CommentUpdateResult>;
  deleteCommentWithCurrentAccess(
    id: number,
    userId: string,
    onDeleted: (sessionId: number, commentId: number) => void,
  ): Promise<CommentDeleteResult>;

  createFeedback(data: InsertFeedback): Promise<Feedback>;
  listFeedback(): Promise<Feedback[]>;

  upsertScanResults(results: InsertScanResult[]): Promise<ScanResult[]>;
  getPhotoScanResults(photoId: number): Promise<ScanResult[]>;
  getSessionScanResults(sessionId: number): Promise<ScanResult[]>;
  deleteSessionScanResults(sessionId: number): Promise<void>;

  createUserWireCatalog(data: InsertUserWireCatalog): Promise<UserWireCatalog>;
  getSharedWireCatalogs(): Promise<SharedWireCatalog[]>;
  createSharedWireCatalog(data: InsertSharedWireCatalog): Promise<SharedWireCatalog>;
  createUserWireCatalogsBulk(data: InsertUserWireCatalog[]): Promise<UserWireCatalog[]>;
  getUserWireCatalogs(userId: string): Promise<UserWireCatalog[]>;
  deleteUserWireCatalog(id: number, userId: string): Promise<void>;

  getDismissedDuplicates(sessionId: number): Promise<string[]>;
  addDismissedDuplicate(sessionId: number, key: string): Promise<DismissedDuplicate>;
  addDismissedDuplicatesBulk(sessionId: number, keys: string[]): Promise<void>;
  removeDismissedDuplicate(sessionId: number, key: string): Promise<void>;

  getSessionReviewResponses(sessionId: number): Promise<ReviewResponse[]>;
  upsertReviewResponse(data: InsertReviewResponse): Promise<ReviewResponse>;
  deleteReviewResponse(sessionId: number, entryId: number, userId: string): Promise<void>;
  resolveReviewResponsesByEntry(sessionId: number, entryId: number): Promise<void>;

  /**
   * Records that a file was written to object storage but not yet registered
   * as a photo DB row. Called immediately after POST /api/uploads/direct
   * succeeds. Idempotent — uses INSERT OR IGNORE semantics on the unique
   * objectPath column.
   */
  createUploadIntent(objectPath: string, userId: string): Promise<void>;
  reservePhotoUploadIntent(objectPath: string, userId: string, reservedBytes: number): Promise<void>;
  reservePhotoUploadIntents(reservations: PhotoUploadReservation[]): Promise<void>;
  assertPhotoStorageQuota(
    tx: PhotoQuotaTransaction,
    userId: string,
    additionalBytes: number,
    excludePhotoId?: number,
  ): Promise<void>;
  /**
   * Removes the upload intent for the given objectPath. Called inside
   * atomicCreatePhoto once the photos row is successfully committed so the
   * file is no longer considered a candidate for orphan cleanup.
   */
  resolveUploadIntent(objectPath: string): Promise<void>;
  beginProfileImageReplacement(userId: string, imageType: ProfileImageType): Promise<number>;
  completeProfileImageReplacement(
    userId: string,
    imageType: ProfileImageType,
    revision: number,
    objectPath: string,
  ): Promise<ProfileImageReplacementResult>;
  enqueueProfileImageCleanup(objectPath: string): Promise<void>;
  getDueProfileImageCleanupJobs(now?: Date): Promise<ProfileImageCleanupJob[]>;
  recordProfileImageCleanupFailure(job: ProfileImageCleanupJob, now?: Date): Promise<void>;
  deleteProfileImageCleanupJob(id: number): Promise<void>;
  deleteProfileImageCleanupJobForKey(objectPath: string): Promise<void>;
  /**
   * Returns all upload_intents rows whose createdAt is older than
   * `olderThanMs` milliseconds ago, indicating the client never completed
   * the second step (registering the photo) within the grace period.
   */
  getAllKnownStorageKeys(): Promise<Set<string>>;
  isStorageKeyReferenced(key: string): Promise<boolean>;
  getExpiredUploadIntents(olderThanMs: number): Promise<Pick<UploadIntent, "id" | "objectPath" | "userId" | "createdAt">[]>;
  /**
   * Bulk-deletes upload_intents rows by primary-key IDs. Used by the purge
   * job after it has deleted the corresponding object storage files.
   */
  deleteUploadIntents(ids: number[]): Promise<void>;

  getRoleComparisonStats(userId: string): Promise<{
    Owner: { entries: number; footage: number; reels: number; photos: number };
    Editor: { entries: number; footage: number; reels: number; photos: number };
    Viewer: { entries: number; footage: number; reels: number; photos: number };
    currentUserRoles: string[];
  }>;

  getStorageUsageForUser(userId: string): Promise<{
    userBytes: number;
    userPhotoCount: number;
    userSessionCount: number;
    unknownSizeCount: number;
    pendingIntentCount: number;
    oldestIntentAgeMinutes: number | null;
  }>;

  getGlobalStorageUsage(): Promise<{
    totalBytes: number;
    totalPhotoCount: number;
    distinctUserCount: number;
    stalledIntentCount: number;
    stalledIntentsByUser: Array<{
      userId: string;
      displayName: string;
      count: number;
      oldestAgeMinutes: number;
    }>;
  }>;

  clearStalledIntentsForUser(userId: string): Promise<number>;

  getUserStats(userId: string, timezone?: string): Promise<{
    totalSessions: number;
    activeSessions: number;
    completedSessions: number;
    totalEntries: number;
    totalReels: number;
    totalFootage: number;
    totalPhotos: number;
    topCatalogs: { catalog: string; count: number; footage: number }[];
    topManufacturers: { manufacturer: string; count: number }[];
    weeklyStats: { week: string; entries: number; footage: number }[];
    bestSessionFootage: number;
    currentStreak: number;
    longestStreak: number;
    busiestDay: string | null;
  }>;

  /**
   * Returns aggregate stats for the Stats page that require joining across
   * multiple tables and can be expensive at scale. `sessionIds` should be the
   * caller's pre-filtered set (owned sessions only, or a subset) so the query
   * scope is bounded. Covers five independent stat groups:
   *   - dataQuality:   flagged pins, review-response outcomes, dismissed dupes
   *   - aiScanner:     total scans and readable/unreadable breakdown (null if no
   *                    scan_results rows exist for the given sessions)
   *   - photoInsights: detail-shot count, avg photos/session, linked-pin rate
   *   - wireBreakdown: top wire types and gauges by entry count and footage
   *   - dailyActivity: entry counts grouped by calendar date (last 30 days)
   */
  getEnhancedStats(userId: string, sessionIds: number[], timezone?: string): Promise<{
    dataQuality: {
      totalFlaggedPins: number;
      totalPins: number;
      flagRate: number;
      totalReviewResponses: number;
      approvedCount: number;
      flaggedCount: number;
      dismissedDuplicateCount: number;
    };
    aiScanner: {
      totalScans: number;
      readableCount: number;
      unreadableCount: number;
    } | null;
    photoInsights: {
      totalDetailShots: number;
      totalRegularPhotos: number;
      avgPhotosPerSession: number;
      photosWithLinkedPins: number;
    };
    wireBreakdown: {
      topWireTypes: { wireType: string; count: number; footage: number }[];
      topGauges: { gauge: string; count: number; footage: number }[];
    };
    dailyActivity: { date: string; count: number }[];
  }>;

  getSharedSessionPerformance(userId: string): Promise<{
    sessionId: number;
    sessionName: string;
    contributors: {
      userId: string;
      username: string;
      entryCount: number;
      photoCount: number;
      reelCount: number;
      footage: number;
    }[];
  }[]>;
}

/**
 * Normalises a dismissed-duplicate DB key to the v1 canonical form:
 * all label||... segment values are upper-cased and trimmed.
 * Same-reel keys (samereel||...) are returned unchanged.
 */
function normalizeDismissedKey(key: string): string {
  if (!key.startsWith("label||")) return key;
  const parts = key.split("||");
  // parts: ["label", label_text, aisle, section]
  return `label||${parts.slice(1).map(p => p.trim().toUpperCase()).join("||")}`;
}

// API versions are JavaScript Dates (milliseconds), while PostgreSQL defaults
// retain microseconds. Every content write must issue a distinct visible version,
// including back-to-back writes or a wall clock behind the stored timestamp.
function nextSessionVersion() {
  return sql`greatest(
    ${new Date().toISOString()}::timestamp,
    date_trunc('milliseconds', ${countingSessions.lastUpdatedAt}) + interval '1 millisecond'
  )`;
}

export class DatabaseStorage implements IStorage {
  async getSharedWireCatalogs(): Promise<SharedWireCatalog[]> {
    return db.select().from(sharedWireCatalogs).orderBy(asc(sharedWireCatalogs.vendor), asc(sharedWireCatalogs.catalog));
  }

  async createSharedWireCatalog(data: InsertSharedWireCatalog): Promise<SharedWireCatalog> {
    const [row] = await db.insert(sharedWireCatalogs).values(data).returning();
    return row;
  }

  async createSession(session: InsertSession): Promise<Session> {
    const [result] = await db.insert(countingSessions).values(session).returning();
    return result;
  }

  async getSession(id: number): Promise<Session | undefined> {
    const [result] = await db.select().from(countingSessions).where(eq(countingSessions.id, id));
    return result;
  }

  async getSessionInventoryFile(sessionId: number): Promise<SessionInventoryFile | undefined> {
    const [result] = await db.select().from(sessionInventoryFiles)
      .where(eq(sessionInventoryFiles.sessionId, sessionId));
    return result;
  }

  async replaceSessionInventoryFile(
    sessionId: number,
    file: Pick<SessionInventoryFile, "objectPath" | "originalFilename" | "fileSize" | "updatedByUserId">,
  ): Promise<{ file: SessionInventoryFile; previousObjectPath: string | null }> {
    return db.transaction(async (tx) => {
      // Serialize replacements for one session across server instances.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${SESSION_INVENTORY_LOCK_NAMESPACE}, ${sessionId})`);
      const [previous] = await tx.select({ objectPath: sessionInventoryFiles.objectPath })
        .from(sessionInventoryFiles)
        .where(eq(sessionInventoryFiles.sessionId, sessionId))
        .for("update");
      if (previous) {
        await tx.insert(storageCleanupRetries)
          .values({ objectPath: canonicalPhysicalObjectKey(previous.objectPath) })
          .onConflictDoNothing({ target: storageCleanupRetries.objectPath });
      }
      const [saved] = await tx.insert(sessionInventoryFiles)
        .values({ sessionId, ...file })
        .onConflictDoUpdate({
          target: sessionInventoryFiles.sessionId,
          set: { ...file, updatedAt: new Date() },
        })
        .returning();
      return { file: saved, previousObjectPath: previous?.objectPath ?? null };
    });
  }

  async deleteSessionInventoryFile(sessionId: number): Promise<SessionInventoryFile | undefined> {
    return db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${SESSION_INVENTORY_LOCK_NAMESPACE}, ${sessionId})`);
      const [current] = await tx.select().from(sessionInventoryFiles)
        .where(eq(sessionInventoryFiles.sessionId, sessionId))
        .for("update");
      if (!current) return undefined;
      await tx.insert(storageCleanupRetries)
        .values({ objectPath: canonicalPhysicalObjectKey(current.objectPath) })
        .onConflictDoNothing({ target: storageCleanupRetries.objectPath });
      await tx.delete(sessionInventoryFiles).where(eq(sessionInventoryFiles.sessionId, sessionId));
      return current;
    });
  }

  async getUserSessions(userId: string, options?: { trash?: boolean; limit?: number; offset?: number }): Promise<{ sessions: Session[]; total: number }> {
    const trash = options?.trash ?? false;
    const deletedCondition = trash
      ? isNotNull(countingSessions.deletedAt)
      : isNull(countingSessions.deletedAt);
    const conditions = and(eq(countingSessions.userId, userId), deletedCondition);

    const [totalResult] = await db.select({ count: count() }).from(countingSessions).where(conditions);
    const total = totalResult?.count ?? 0;

    let query = db.select().from(countingSessions)
      .where(conditions)
      .orderBy(trash ? desc(countingSessions.deletedAt) : desc(countingSessions.lastUpdatedAt));

    if (options?.limit) {
      query = query.limit(options.limit) as any;
    }
    if (options?.offset) {
      query = query.offset(options.offset) as any;
    }

    const sessions = await query;
    return { sessions, total };
  }

  async updateSession(id: number, data: Partial<Session>): Promise<Session | undefined> {
    // If folderId is being explicitly set (even to null), clear trashedFromFolderId so
    // a future folder-restore does not pull the session back into its original folder.
    const setData = "folderId" in data ? { ...data, trashedFromFolderId: null } : data;
    const [result] = await db.update(countingSessions)
      .set({ ...setData, lastUpdatedAt: nextSessionVersion() })
      .where(eq(countingSessions.id, id))
      .returning();
    return result;
  }

  async setSessionReviewCohort(id: number, cohort: { userId: string; username: string }[]): Promise<Session | undefined> {
    const [result] = await db.update(countingSessions)
      .set({ reviewCohort: JSON.stringify(cohort) })
      .where(and(eq(countingSessions.id, id), isNull(countingSessions.reviewCohort)))
      .returning();
    return result;
  }

  async updateSessionIfUnchanged(id: number, expectedLastUpdatedAt: Date, data: Partial<Session>): Promise<Session | undefined> {
    // Mirror the folderId → trashedFromFolderId clearing from updateSession.
    const setData = "folderId" in data ? { ...data, trashedFromFolderId: null } : data;
    // SQL defaults can retain microseconds, but the API's Date/JSON version
    // token has millisecond precision. Compare that public token atomically,
    // including for existing rows, and always advance it so two edits cannot
    // consume the same token even within one clock tick or after clock skew.
    const [result] = await db.update(countingSessions)
      .set({ ...setData, lastUpdatedAt: nextSessionVersion() })
      .where(and(
        eq(countingSessions.id, id),
        // Compare at the precision actually issued to clients. The atomic SET
        // advances that version, so another writer with this token still loses.
        sql`date_trunc('milliseconds', ${countingSessions.lastUpdatedAt}) = ${expectedLastUpdatedAt.toISOString()}::timestamp`,
      ))
      .returning();
    return result;
  }

  async deleteSession(id: number): Promise<string | null> {
    return db.transaction(async (tx) => {
      // Share the upload/clear lock so deletion queues whichever workbook is
      // current and cannot race a replacement between metadata read and cascade.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${SESSION_INVENTORY_LOCK_NAMESPACE}, ${id})`);
      const [inventory] = await tx.select({ objectPath: sessionInventoryFiles.objectPath })
        .from(sessionInventoryFiles)
        .where(eq(sessionInventoryFiles.sessionId, id))
        .for("update");
      if (inventory) {
        await tx.insert(storageCleanupRetries)
          .values({ objectPath: canonicalPhysicalObjectKey(inventory.objectPath) })
          .onConflictDoNothing({ target: storageCleanupRetries.objectPath });
      }
      await tx.delete(countingSessions).where(eq(countingSessions.id, id));
      return inventory?.objectPath ?? null;
    });
  }

  async softDeleteSession(id: number): Promise<void> {
    await db.update(countingSessions)
      .set({ deletedAt: new Date() })
      .where(eq(countingSessions.id, id));
  }

  async restoreSession(id: number): Promise<void> {
    await db.update(countingSessions)
      .set({ deletedAt: null })
      .where(eq(countingSessions.id, id));
  }

  async getExpiredTrashSessions(olderThanDays: number): Promise<Session[]> {
    const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000);
    return db.select().from(countingSessions)
      .where(and(
        isNotNull(countingSessions.deletedAt),
        lt(countingSessions.deletedAt, cutoff)
      ));
  }

  async createPhoto(photo: InsertPhoto): Promise<Photo> {
    const [result] = await db.insert(photos).values(photo).returning();
    return result;
  }

  async atomicCreatePhoto(
    photo: InsertPhoto,
    ext: string,
    autoSection?: { autoSection?: boolean; autoSectionStep?: number },
    options?: { preserveOriginalFilename?: boolean; preserveCreatedAt?: Date },
  ): Promise<Photo> {
    return db.transaction(async (tx) => {
      // Serialize with membership reductions and session lock/trash updates.
      // The route's earlier snapshot cannot authorize an independent callback.
      const [session] = await tx.select({
        id: countingSessions.id,
        userId: countingSessions.userId,
        deletedAt: countingSessions.deletedAt,
        isLocked: countingSessions.isLocked,
      }).from(countingSessions)
        .where(eq(countingSessions.id, photo.sessionId)).for("update");
      if (!session || session.deletedAt) throw new PhotoRegistrationAccessError("session_not_found");
      if (photo.userId.startsWith("guest_")) {
        const guest = await findLiveGuest({ id: photo.userId }, tx, true);
        if (!guest || guest.sessionId !== session.id || guest.role !== "editor") {
          throw new PhotoRegistrationAccessError("forbidden");
        }
      }
      let role: string | undefined;
      if (session.userId === photo.userId) {
        role = "owner";
      } else {
        const [membership] = await tx.select({ role: sessionCollaborators.role })
          .from(sessionCollaborators).where(and(
            eq(sessionCollaborators.sessionId, session.id),
            eq(sessionCollaborators.userId, photo.userId),
          ));
        role = membership?.role;
      }
      if (!role) throw new PhotoRegistrationAccessError("session_not_found");
      if (role !== "owner" && role !== "editor") throw new PhotoRegistrationAccessError("forbidden");
      if (session.isLocked && session.userId !== photo.userId) throw new PhotoRegistrationAccessError("locked");

      let photoToInsert = photo;
      const normalizedAisle = (photo.aisle ?? "").trim().toLowerCase();
      if (autoSection?.autoSection && (normalizedAisle === "receiving" || normalizedAisle === "damages")) {
        const step = Number.isInteger(autoSection.autoSectionStep) && (autoSection.autoSectionStep ?? 0) > 0
          ? Math.min(autoSection.autoSectionStep!, 100)
          : 1;
        const photoSections = await tx.select({ section: photos.section })
          .from(photos)
          .where(and(
            eq(photos.sessionId, photo.sessionId),
            sql`LOWER(TRIM(COALESCE(${photos.aisle}, ''))) = ${normalizedAisle}`,
          ));
        const entrySections = await tx.select({ section: entries.section })
          .from(entries)
          .where(and(
            eq(entries.sessionId, photo.sessionId),
            sql`LOWER(TRIM(${entries.aisle})) = ${normalizedAisle}`,
          ));
        const existingSections = [...photoSections, ...entrySections]
          .map(record => Number.parseInt(String(record.section ?? "0"), 10))
          .filter(Number.isFinite);
        const highestSection = existingSections.length > 0 ? Math.max(...existingSections) : 0;
        const requestedSection = Number.parseInt(String(photo.section ?? ""), 10);
        const section = Number.isFinite(requestedSection) && requestedSection > highestSection
          ? photo.section
          : String(highestSection + step).padStart(3, "0");
        photoToInsert = { ...photo, section };
      }

      const insert = tx.insert(photos).values(photoToInsert);
      const [inserted] = photoToInsert.registrationKey
        ? await insert.onConflictDoNothing({
            target: [photos.sessionId, photos.registrationKey],
          }).returning()
        : await insert.returning();
      if (!inserted && photoToInsert.registrationKey) {
        const [existing] = await tx.select().from(photos).where(and(
          eq(photos.sessionId, photoToInsert.sessionId),
          eq(photos.registrationKey, photoToInsert.registrationKey),
        ));
        if (existing) {
          // A registration key is a retry identity, not authority to claim a
          // different uploader's photo or substitute different uploaded bytes.
          if (existing.userId !== photo.userId ||
              canonicalPhysicalObjectKey(existing.objectStorageKey) !== canonicalPhysicalObjectKey(photo.objectStorageKey)) {
            throw new InvalidPhotoUploadIntentError();
          }
          return existing;
        }
        throw new Error("Photo registration conflict did not resolve to an existing photo");
      }
      if (!inserted) throw new Error("Photo registration did not create a photo");

      // A photo row may only claim an upload that this user created. Locking
      // the matching intent prevents the same upload from being registered
      // concurrently in multiple sessions.
      const consumedIntent = await consumePhotoUploadIntent(
        tx, photoToInsert.objectStorageKey, photoToInsert.userId, photoToInsert.sessionId,
      );
      const reservedBytes = consumedIntent.reservedBytes && consumedIntent.reservedBytes > 0
        ? consumedIntent.reservedBytes
        : IMAGE_UPLOAD_MAX_BYTES;
      await assertPhotoStorageQuota(tx, session.userId, reservedBytes, inserted.id);

      const uniqueFilename = `S${inserted.sessionId}_P${String(inserted.id).padStart(4, "0")}${ext}`;
      const [updated] = await tx.update(photos)
        .set({
          originalFilename: options?.preserveOriginalFilename ? photo.originalFilename : uniqueFilename,
          fileSize: reservedBytes,
          ...(options?.preserveCreatedAt ? { createdAt: options.preserveCreatedAt } : {}),
        })
        .where(eq(photos.id, inserted.id))
        .returning();
      return updated;
    });
  }

  async getPhoto(id: number): Promise<Photo | undefined> {
    const [result] = await db.select().from(photos).where(eq(photos.id, id));
    return result;
  }

  async getPhotoByStorageKey(key: string): Promise<Photo | undefined> {
    const [result] = await db.select().from(photos).where(eq(photos.objectStorageKey, key));
    return result;
  }

  async getSessionPhotos(sessionId: number): Promise<Photo[]> {
    return db.select().from(photos)
      .where(eq(photos.sessionId, sessionId))
      .orderBy(desc(photos.createdAt));
  }

  async getSessionPhotosPaginated(sessionId: number, limit: number, offset: number): Promise<{ photos: Photo[]; total: number }> {
    const [totalResult] = await db.select({ count: count() }).from(photos).where(eq(photos.sessionId, sessionId));
    const total = totalResult?.count ?? 0;
    const result = await db.select().from(photos)
      .where(eq(photos.sessionId, sessionId))
      .orderBy(desc(photos.createdAt))
      .limit(limit)
      .offset(offset);
    return { photos: result, total };
  }

  async getStickerScanPhotoPage(
    sessionId: number,
    limit: number,
    afterId = 0,
    requestedMaxId?: number,
  ): Promise<{ photos: Photo[]; total: number; snapshotMaxId: number }> {
    const [maximum] = await db.select({ value: max(photos.id) }).from(photos)
      .where(eq(photos.sessionId, sessionId));
    const snapshotMaxId = requestedMaxId ?? maximum?.value ?? 0;
    if (!Number.isSafeInteger(snapshotMaxId) || snapshotMaxId < 0 ||
        !Number.isSafeInteger(afterId) || afterId < 0 ||
        !Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new Error("Invalid sticker-scan photo page.");
    }
    const scope = and(eq(photos.sessionId, sessionId), lte(photos.id, snapshotMaxId));
    const [totalRow] = await db.select({ value: count() }).from(photos).where(scope);
    const rows = await db.select().from(photos)
      .where(and(scope, gt(photos.id, afterId)))
      .orderBy(asc(photos.id))
      .limit(limit);
    return { photos: rows, total: totalRow?.value ?? 0, snapshotMaxId };
  }

  async updatePhoto(
    id: number,
    data: Partial<Photo>,
    expectedRelationship?: Pick<Photo, "isDetailShot" | "parentPhotoId" | "linkedPinLabel">,
  ): Promise<Photo | undefined> {
    return db.transaction(async (tx) => {
      const [current] = await tx.select().from(photos).where(eq(photos.id, id)).for("update");
      if (!current) return undefined;
      if (data.intentionalUnassigned === true && expectedRelationship && (
        current.isDetailShot !== expectedRelationship.isDetailShot
        || current.parentPhotoId !== expectedRelationship.parentPhotoId
        || current.linkedPinLabel !== expectedRelationship.linkedPinLabel
      )) {
        return undefined;
      }
      const linkUpdated = (
        data.parentPhotoId !== undefined
        || data.linkedPinLabel !== undefined
        || data.isDetailShot === false
      );
      const update = linkUpdated
        ? { ...data, intentionalUnassigned: false }
        : data;
      const [result] = await tx.update(photos)
        .set(update)
        .where(eq(photos.id, id))
        .returning();
      return result;
    });
  }

  async getAllPhotosPaginated(limit: number, offset: number): Promise<{
    photos: Array<Pick<Photo, "id" | "objectStorageKey" | "sessionId" | "createdAt">>;
    total: number;
  }> {
    const [totalResult] = await db.select({ count: count() }).from(photos);
    const total = totalResult?.count ?? 0;
    const rows = await db
      .select({ id: photos.id, objectStorageKey: photos.objectStorageKey, sessionId: photos.sessionId, createdAt: photos.createdAt })
      .from(photos)
      .orderBy(asc(photos.id))
      .limit(limit)
      .offset(offset);
    return { photos: rows, total };
  }

  async isObjectKeyShared(key: string, excludePhotoIds: number | number[]): Promise<boolean> {
    const excludedIds = Array.isArray(excludePhotoIds) ? excludePhotoIds : [excludePhotoIds];
    const aliases = physicalObjectKeyAliases(key);
    const [photoRows, logoRows, avatarRows, intentRows] = await Promise.all([
      db.select({ id: photos.id }).from(photos)
        .where(and(
          inArray(photos.objectStorageKey, aliases),
          notInArray(photos.id, excludedIds),
        ))
        .limit(1),
      db.select({ userId: userSettings.userId }).from(userSettings)
        .where(inArray(userSettings.companyLogoKey, aliases))
        .limit(1),
      db.select({ id: users.id }).from(users)
        .where(inArray(users.customAvatarKey, aliases))
        .limit(1),
      db.select({ id: uploadIntents.id }).from(uploadIntents)
        .where(inArray(uploadIntents.objectPath, aliases))
        .limit(1),
    ]);
    return photoRows.length > 0 || logoRows.length > 0 || avatarRows.length > 0 || intentRows.length > 0;
  }

  async recordStorageCleanupRetry(key: string, delayMs = 0): Promise<void> {
    await db.insert(storageCleanupRetries)
      .values({
        objectPath: canonicalPhysicalObjectKey(key),
        nextAttemptAt: new Date(Date.now() + Math.max(0, delayMs)),
      })
      .onConflictDoNothing({ target: storageCleanupRetries.objectPath });
  }

  async getDueStorageCleanupRetries(limit = 100): Promise<StorageCleanupRetry[]> {
    return db.select().from(storageCleanupRetries)
      .where(lt(storageCleanupRetries.nextAttemptAt, new Date(Date.now() + 1)))
      .orderBy(asc(storageCleanupRetries.nextAttemptAt))
      .limit(Math.max(1, Math.min(limit, 500)));
  }

  async deferStorageCleanupRetry(key: string): Promise<void> {
    await db.update(storageCleanupRetries)
      .set({
        attemptCount: sql`${storageCleanupRetries.attemptCount} + 1`,
        nextAttemptAt: sql`now() + LEAST(3600000, 30000 * POWER(2, LEAST(${storageCleanupRetries.attemptCount}, 7))) * interval '1 millisecond'`,
        updatedAt: new Date(),
      })
      .where(eq(storageCleanupRetries.objectPath, canonicalPhysicalObjectKey(key)));
  }

  async completeStorageCleanupRetry(key: string): Promise<void> {
    await db.delete(storageCleanupRetries)
      .where(eq(storageCleanupRetries.objectPath, canonicalPhysicalObjectKey(key)));
  }

  async deletePhoto(id: number, restoreUserId?: string): Promise<void> {
    await db.transaction(async (tx) => {
      const [photo] = await tx.select().from(photos).where(eq(photos.id, id)).for("update");
      if (!photo) return;
      // Undo retains the bytes, so retain server-issued ownership proof too.
      // The caller supplies the authenticated deleter, never a body field.
      const detachedDetails = await tx.update(photos).set({
        isDetailShot: false,
        parentPhotoId: null,
        intentionalUnassigned: false,
      }).where(eq(photos.parentPhotoId, id)).returning({ id: photos.id });
      if (restoreUserId) {
        const guest = restoreUserId.startsWith("guest_")
          ? await findLiveGuest({ id: restoreUserId }, tx, true) : undefined;
        if (restoreUserId.startsWith("guest_") && (!guest || guest.role !== "editor" || guest.sessionId !== photo.sessionId)) {
          throw new PhotoRegistrationAccessError("forbidden");
        }
        await tx.insert(uploadIntents).values({
          objectPath: canonicalPhysicalObjectKey(photo.objectStorageKey),
          userId: restoreUserId,
          reservedBytes: photo.fileSize || IMAGE_UPLOAD_MAX_BYTES,
          ...(guest ? { guestId: guest.id, sessionId: photo.sessionId,
            expiresAt: new Date(Math.min(guest.expiresAt.getTime(), Date.now() + 15 * 60_000)) } : {}),
          restoreMetadata: {
            version: 1,
            deletedPhotoId: photo.id,
            sessionId: photo.sessionId,
            detailPhotoIds: detachedDetails.map(({ id }) => id),
          },
        }).onConflictDoNothing();
      }
      const committedPinRows = await tx.select({ entryId: pins.entryId }).from(pins)
        .where(and(eq(pins.photoId, id), sql`${pins.entryId} IS NOT NULL`));
      const pinnedEntryIds = committedPinRows.map(r => r.entryId as number);
      if (pinnedEntryIds.length > 0) {
        await tx.delete(entries).where(inArray(entries.id, pinnedEntryIds));
      }
      await tx.delete(entries).where(eq(entries.photoId, id));
      await tx.delete(photos).where(eq(photos.id, id));
    });
  }

  async createEntry(entry: InsertEntry): Promise<Entry> {
    const [result] = await db.insert(entries).values(entry).returning();
    return result;
  }

  async getEntry(id: number): Promise<Entry | undefined> {
    const [result] = await db.select().from(entries).where(eq(entries.id, id));
    return result;
  }

  async getSessionEntries(sessionId: number): Promise<Entry[]> {
    return db.select().from(entries)
      .where(eq(entries.sessionId, sessionId))
      .orderBy(desc(entries.createdAt));
  }

  async getSessionEntriesPaginated(sessionId: number, limit: number, offset: number): Promise<{ entries: Entry[]; total: number }> {
    const [totalResult] = await db.select({ count: count() }).from(entries).where(eq(entries.sessionId, sessionId));
    const total = totalResult?.count ?? 0;
    const result = await db.select().from(entries)
      .where(eq(entries.sessionId, sessionId))
      .orderBy(desc(entries.createdAt))
      .limit(limit)
      .offset(offset);
    return { entries: result, total };
  }

  async updateEntry(id: number, data: Partial<Entry>): Promise<Entry | undefined> {
    const [result] = await db.update(entries)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(entries.id, id))
      .returning();
    return result;
  }

  async deleteEntry(id: number, sessionId: number): Promise<void> {
    // A pin's entryId may be a legacy cross-session reference. Enforce the
    // authorized session in the destructive statement, not just at lookup time.
    await db.delete(entries).where(and(eq(entries.id, id), eq(entries.sessionId, sessionId)));
  }

  async deleteEntryIfUpdatedAt(id: number, sessionId: number, updatedAt: Date): Promise<boolean> {
    // The API exposes Date revisions at millisecond precision, while PostgreSQL
    // can retain sub-millisecond values for rows created with DEFAULT now().
    const deleted = await db.delete(entries).where(and(
      eq(entries.id, id),
      eq(entries.sessionId, sessionId),
      sql`date_trunc('milliseconds', ${entries.updatedAt}) = ${updatedAt}`,
    )).returning({ id: entries.id });
    return deleted.length > 0;
  }

  async createPin(pin: InsertPin): Promise<Pin> {
    const [result] = await db.insert(pins).values(pin).returning();
    return result;
  }

  async atomicCreatePin(pin: InsertPin): Promise<Pin> {
    if (!pin.label) {
      const [result] = await db.insert(pins).values(pin).returning();
      return result;
    }

    // Helper: short exponential sleep used between conflict-path retries.
    // Delays: 5 ms → 10 ms → 20 ms (attempts 1-3).
    const retryDelay = (attempt: number) =>
      new Promise<void>(r => setTimeout(r, 5 * 2 ** (attempt - 1)));

    // Commit flow (entryId present): promote the existing draft row so the entry
    // gets linked correctly. setWhere ensures we never overwrite an already-committed
    // row when two commits race on the same label.
    if (pin.entryId) {
      for (let attempt = 0; attempt <= 3; attempt++) {
        if (attempt > 0) {
          console.warn(`atomicCreatePin: commit-path retry ${attempt}/3 after conflict+delete race [photoId=${pin.photoId} label=${pin.label}]`);
          recordPinRetry("commit");
          await retryDelay(attempt);
        }
        const [promoted] = await db.insert(pins).values(pin)
          .onConflictDoUpdate({
            target: [pins.photoId, pins.label],
            set: {
              entryId: sql`excluded.entry_id`,
              xPercent: sql`excluded.x_percent`,
              yPercent: sql`excluded.y_percent`,
              reelCount: sql`excluded.reel_count`,
              wireDetails: sql`excluded.wire_details`,
              vendorCode: sql`excluded.vendor_code`,
              footage: sql`excluded.footage`,
            },
            // Only promote draft rows — if the conflict row is already committed,
            // setWhere blocks the update (DO NOTHING behavior for that row).
            setWhere: isNull(pins.entryId),
          })
          .returning();
        if (promoted) return promoted;
        // setWhere blocked the update (conflict row was already committed);
        // return the existing committed row.
        const [existing] = await db.select().from(pins)
          .where(and(eq(pins.photoId, pin.photoId), eq(pins.label, pin.label)));
        if (existing) return existing;
        // Neither path succeeded — the conflicting row was deleted between our
        // insert and select. Loop to retry the whole sequence.
      }
      throw new Error(
        "atomicCreatePin: commit-path conflict unresolvable after 3 retries — " +
        "pin was likely deleted concurrently [photoId=" + pin.photoId + " label=" + pin.label + "]"
      );
    }

    // Draft creation (no entryId): DO NOTHING on conflict so double-clicks and
    // concurrent requests are silently deduplicated without creating duplicates.
    for (let attempt = 0; attempt <= 3; attempt++) {
      if (attempt > 0) {
        console.warn(`atomicCreatePin: draft-path retry ${attempt}/3 after conflict+delete race [photoId=${pin.photoId} label=${pin.label}]`);
        recordPinRetry("draft");
        await retryDelay(attempt);
      }
      const [inserted] = await db.insert(pins)
        .values(pin)
        .onConflictDoNothing()
        .returning();
      if (inserted) return inserted;
      const [existing] = await db.select().from(pins)
        .where(and(eq(pins.photoId, pin.photoId), eq(pins.label, pin.label)));
      if (existing) return existing;
      // Neither path succeeded — the conflicting row was deleted between our
      // insert and select. Loop to retry the whole sequence.
    }
    throw new Error(
      "atomicCreatePin: draft-path conflict unresolvable after 3 retries — " +
      "pin was likely deleted concurrently [photoId=" + pin.photoId + " label=" + pin.label + "]"
    );
  }

  async replaceDraftPins(photoId: number, newPins: Array<{
    pinId?: number;
    xPercent: number; yPercent: number; label?: string | null;
    reelCount?: number; wireDetails?: string | null; vendorCode?: string | null;
    footage?: number | null; flagged?: boolean; flagReason?: string | null;
    draftClientId?: string | null;
    stickerGeometry?: Pin["stickerGeometry"];
  }>, deletedClientIds?: string[], options?: { stickerPreparation?: boolean; restoreDeletedClientIds?: string[] }): Promise<Pin[]> {
    return db.transaction(async (tx) => {
      // Step 1: Explicitly delete only pins the client intentionally removed.
      // We NEVER delete based on absence from the incoming set — the client may
      // have a stale snapshot that is missing pins added by concurrent collaborators.
      if (deletedClientIds && deletedClientIds.length > 0) {
        await tx.delete(pins).where(
          and(
            eq(pins.photoId, photoId),
            isNull(pins.entryId),
            inArray(pins.draftClientId, deletedClientIds),
          )
        );
      }

      if (newPins.length === 0) return [];

      // Step 2: Upsert incoming pins.
      // Pins are batched by key type so each group can target the right unique index.
      const updateSet = {
        xPercent: sql`excluded.x_percent`,
        yPercent: sql`excluded.y_percent`,
        label: sql`excluded.label`,
        reelCount: sql`excluded.reel_count`,
        wireDetails: sql`excluded.wire_details`,
        vendorCode: sql`excluded.vendor_code`,
        footage: sql`excluded.footage`,
        flagged: sql`excluded.flagged`,
        flagReason: sql`excluded.flag_reason`,
        stickerGeometry: sql`COALESCE(excluded.sticker_geometry, pins.sticker_geometry)`,
      };
      const preparationUpdate = {
        xPercent: sql`CASE WHEN pins.sticker_geometry IS NULL THEN excluded.x_percent ELSE pins.x_percent END`,
        yPercent: sql`CASE WHEN pins.sticker_geometry IS NULL THEN excluded.y_percent ELSE pins.y_percent END`,
        stickerGeometry: sql`COALESCE(pins.sticker_geometry, excluded.sticker_geometry)`,
      };

      const results: Pin[] = [];

      const byId = newPins.filter(p => Number.isInteger(p.pinId));
      for (const p of byId) {
        if (options?.stickerPreparation) {
          const [current] = await tx.select().from(pins).where(and(
            eq(pins.id, p.pinId!),
            eq(pins.photoId, photoId),
            isNull(pins.entryId),
          )).for("update");
          if (!current) continue;
          if (current.stickerGeometry) {
            results.push(current);
            continue;
          }
          const [prepared] = await tx.update(pins).set({
            xPercent: p.xPercent,
            yPercent: p.yPercent,
            stickerGeometry: p.stickerGeometry,
            updatedAt: new Date(),
          }).where(eq(pins.id, current.id)).returning();
          results.push(prepared);
          continue;
        }
        const update: Partial<Pin> = {
          xPercent: p.xPercent,
          yPercent: p.yPercent,
          updatedAt: new Date(),
        };
        if (p.draftClientId !== undefined) update.draftClientId = p.draftClientId;
        if (p.label !== undefined) update.label = p.label;
        if (p.reelCount !== undefined) update.reelCount = p.reelCount;
        if (p.wireDetails !== undefined) update.wireDetails = p.wireDetails;
        if (p.vendorCode !== undefined) update.vendorCode = p.vendorCode;
        if (p.footage !== undefined) update.footage = p.footage;
        if (p.flagged !== undefined) update.flagged = p.flagged;
        if (p.flagReason !== undefined) update.flagReason = p.flagReason;
        if (p.stickerGeometry != null) update.stickerGeometry = p.stickerGeometry;
        const [updated] = await tx.update(pins).set(update).where(and(
          eq(pins.id, p.pinId!),
          eq(pins.photoId, photoId),
          isNull(pins.entryId),
        )).returning();
        if (updated) {
          results.push(updated);
        } else if (p.draftClientId && options?.restoreDeletedClientIds?.includes(p.draftClientId)) {
          // Undo is explicit creation of editable draft metadata in this photo,
          // not resurrection by an ordinary stale autosave. Never reuse the old
          // server ID, restore entry/result references, or overwrite a surviving
          // committed/recreated row. A conflicting client identity wins unchanged.
          const [surviving] = await tx.select({ id: pins.id }).from(pins)
            .where(eq(pins.id, p.pinId!));
          if (surviving) continue;
          const restored = await tx.insert(pins).values({
            photoId,
            draftClientId: p.draftClientId,
            xPercent: p.xPercent,
            yPercent: p.yPercent,
            label: p.label ?? null,
            reelCount: p.reelCount ?? 1,
            wireDetails: p.wireDetails ?? null,
            vendorCode: p.vendorCode ?? null,
            footage: p.footage ?? null,
            flagged: p.flagged ?? false,
            flagReason: p.flagReason ?? null,
            stickerGeometry: p.stickerGeometry ?? null,
          }).onConflictDoNothing().returning();
          if (restored.length > 0) {
            results.push(...restored);
          } else {
            const [current] = await tx.select().from(pins).where(and(
              eq(pins.photoId, photoId), eq(pins.draftClientId, p.draftClientId),
            ));
            if (!current) throw new DraftPinRestoreConflictError();
            results.push(current);
          }
        }
      }

      // Client-ID pins: atomic per-row upsert keyed by (photoId, draftClientId).
      // The unique index pins_photo_draft_client_id_unique enforces the constraint.
      const withoutPinId = newPins.filter(p => !Number.isInteger(p.pinId));
      const byClientId = withoutPinId.filter(p => p.draftClientId);
      const byLabel = withoutPinId.filter(p => !p.draftClientId && p.label);
      const withoutStableKey = withoutPinId.filter(p => !p.draftClientId && !p.label);
      if (byClientId.length > 0) {
        const rows = await tx.insert(pins).values(byClientId.map(p => ({
          photoId,
          draftClientId: p.draftClientId,
          xPercent: p.xPercent,
          yPercent: p.yPercent,
          label: p.label || null,
          reelCount: p.reelCount || 1,
          wireDetails: p.wireDetails || null,
          vendorCode: p.vendorCode || null,
          footage: p.footage || null,
          flagged: p.flagged || false,
          flagReason: p.flagReason || null,
          stickerGeometry: p.stickerGeometry ?? null,
        }))).onConflictDoUpdate({
          target: [pins.photoId, pins.draftClientId],
          set: options?.stickerPreparation ? preparationUpdate : updateSet,
          // Only update rows that are still draft — never overwrite a committed pin.
          setWhere: isNull(pins.entryId),
        }).returning();
        results.push(...rows);
      }

      // Labeled legacy pins (no clientId): upsert keyed by (photoId, label).
      // Uses the existing pins_photo_label_unique index.
      // setWhere restricts updates to draft rows — a stale draft write that conflicts
      // with an already-committed pin label is silently ignored (DO NOTHING behavior).
      if (byLabel.length > 0) {
        const rows = await tx.insert(pins).values(byLabel.map(p => ({
          photoId,
          xPercent: p.xPercent,
          yPercent: p.yPercent,
          label: p.label,
          reelCount: p.reelCount || 1,
          wireDetails: p.wireDetails || null,
          vendorCode: p.vendorCode || null,
          footage: p.footage || null,
          flagged: p.flagged || false,
          flagReason: p.flagReason || null,
          stickerGeometry: p.stickerGeometry ?? null,
        }))).onConflictDoUpdate({
          target: [pins.photoId, pins.label],
          set: updateSet,
          // Only update rows that are still draft — never overwrite a committed pin.
          setWhere: isNull(pins.entryId),
        }).returning();
        results.push(...rows);
      }

      // Unlabeled legacy pins: no stable merge key; just insert.
      if (withoutStableKey.length > 0) {
        const rows = await tx.insert(pins).values(withoutStableKey.map(p => ({
          photoId,
          xPercent: p.xPercent,
          yPercent: p.yPercent,
          label: null,
          reelCount: p.reelCount || 1,
          wireDetails: p.wireDetails || null,
          vendorCode: p.vendorCode || null,
          footage: p.footage || null,
          flagged: p.flagged || false,
          flagReason: p.flagReason || null,
          stickerGeometry: p.stickerGeometry ?? null,
        }))).returning();
        results.push(...rows);
      }

      return results;
    });
  }

  async getPin(id: number): Promise<Pin | undefined> {
    const [result] = await db.select().from(pins).where(eq(pins.id, id));
    return result;
  }

  async getPhotoPins(photoId: number): Promise<Pin[]> {
    return db.select().from(pins).where(eq(pins.photoId, photoId));
  }

  async getSessionPins(sessionId: number): Promise<Pin[]> {
    const sessionPhotos = await db.select({ id: photos.id }).from(photos).where(eq(photos.sessionId, sessionId));
    if (sessionPhotos.length === 0) return [];
    const photoIds = sessionPhotos.map(p => p.id);
    return db.select().from(pins).where(inArray(pins.photoId, photoIds));
  }

  async getSessionPinsPaginated(sessionId: number, limit: number, offset: number): Promise<{ pins: Pin[]; total: number }> {
    const sessionPhotos = await db.select({ id: photos.id }).from(photos).where(eq(photos.sessionId, sessionId));
    if (sessionPhotos.length === 0) return { pins: [], total: 0 };
    const photoIds = sessionPhotos.map(p => p.id);
    const [totalResult] = await db.select({ count: count() }).from(pins).where(inArray(pins.photoId, photoIds));
    const total = totalResult?.count ?? 0;
    const result = await db.select().from(pins)
      .where(inArray(pins.photoId, photoIds))
      .orderBy(pins.id)
      .limit(limit)
      .offset(offset);
    return { pins: result, total };
  }

  async getSessionIncompletePins(sessionId: number): Promise<{ photoId: number; incompleteCount: number }[]> {
    const sessionPhotos = await db.select({ id: photos.id }).from(photos).where(eq(photos.sessionId, sessionId));
    if (sessionPhotos.length === 0) return [];
    const photoIds = sessionPhotos.map(p => p.id);
    const results = await db
      .select({
        photoId: pins.photoId,
        incompleteCount: count(),
      })
      .from(pins)
      .where(
        and(
          inArray(pins.photoId, photoIds),
          sql`${pins.entryId} IS NULL`
        )
      )
      .groupBy(pins.photoId);
    return results.map(r => ({ photoId: r.photoId, incompleteCount: Number(r.incompleteCount) }));
  }

  async resolveParentPinForDetailShot(detailPhotoId: number, entryId: number, sessionId: number): Promise<void> {
    // Check the entire relationship in the write itself, including legacy bad
    // links. A route-level photo lookup alone cannot protect the parent's pins.
    await db
      .update(pins)
      .set({ entryId })
      .where(
        and(
          isNull(pins.entryId),
          sql`exists (
            select 1
            from ${photos} as detail_photo
            join ${photos} as parent_photo on parent_photo.id = detail_photo.parent_photo_id
            join ${entries} as linked_entry on linked_entry.id = ${entryId}
            where detail_photo.id = ${detailPhotoId}
              and detail_photo.session_id = ${sessionId}
              and parent_photo.session_id = ${sessionId}
              and linked_entry.session_id = ${sessionId}
              and linked_entry.photo_id = detail_photo.id
              and detail_photo.is_detail_shot = true
              and detail_photo.linked_pin_label <> ''
              and ${pins.photoId} = parent_photo.id
              and ${pins.label} = detail_photo.linked_pin_label
          )`
        )
      );
  }

  async getSessionFlaggedPins(sessionId: number): Promise<Pin[]> {
    const sessionPhotos = await db.select({ id: photos.id }).from(photos).where(eq(photos.sessionId, sessionId));
    if (sessionPhotos.length === 0) return [];
    const photoIds = sessionPhotos.map(p => p.id);
    return db.select().from(pins).where(
      and(
        inArray(pins.photoId, photoIds),
        eq(pins.flagged, true),
        isNull(pins.entryId)
      )
    );
  }

  async updatePin(id: number, data: Partial<Pin>): Promise<Pin | undefined> {
    const [result] = await db.update(pins)
      .set({ ...data, updatedAt: new Date() })
      .where(eq(pins.id, id))
      .returning();
    return result;
  }

  async updatePinIfUpdatedAt(id: number, updatedAt: Date, data: Partial<Pin>): Promise<Pin | undefined> {
    const nextUpdatedAt = new Date(Math.max(Date.now(), updatedAt.getTime() + 1));
    const [result] = await db.update(pins)
      .set({ ...data, updatedAt: nextUpdatedAt })
      .where(and(
        eq(pins.id, id),
        sql`date_trunc('milliseconds', ${pins.updatedAt}) = ${updatedAt}`,
      ))
      .returning();
    return result;
  }

  async deletePin(id: number): Promise<void> {
    await db.delete(pins).where(eq(pins.id, id));
  }

  async deletePinPreservingSharedEntry(
    pinId: number,
    sessionId: number,
    expectedUpdatedAt?: Date,
  ): Promise<
    | { kind: "deleted"; deletedEntryId: number | null; entryChanged: boolean }
    | { kind: "not_found" }
    | { kind: "conflict" }
  > {
    return db.transaction(async (tx) => {
      const [row] = await tx
        .select({
          id: pins.id,
          photoId: pins.photoId,
          entryId: pins.entryId,
          updatedAt: pins.updatedAt,
        })
        .from(pins)
        .innerJoin(photos, and(eq(pins.photoId, photos.id), eq(photos.sessionId, sessionId)))
        .where(eq(pins.id, pinId))
        .for("update");

      if (!row) return { kind: "not_found" } as const;

      if (expectedUpdatedAt && row.updatedAt) {
        const current = new Date(row.updatedAt).toISOString();
        if (current !== expectedUpdatedAt.toISOString()) {
          return { kind: "conflict" } as const;
        }
      }

      await tx.delete(pins).where(eq(pins.id, row.id));

      if (row.entryId == null) {
        return { kind: "deleted", deletedEntryId: null, entryChanged: false } as const;
      }

      const [survivingPin] = await tx
        .select({ id: pins.id, photoId: pins.photoId })
        .from(pins)
        .innerJoin(photos, and(eq(pins.photoId, photos.id), eq(photos.sessionId, sessionId)))
        .where(eq(pins.entryId, row.entryId))
        .orderBy(asc(pins.id))
        .limit(1);

      if (!survivingPin) {
        await tx.delete(entries).where(and(eq(entries.id, row.entryId), eq(entries.sessionId, sessionId)));
        return { kind: "deleted", deletedEntryId: row.entryId, entryChanged: true } as const;
      }

      const updated = await tx
        .update(entries)
        .set({ photoId: survivingPin.photoId, updatedAt: new Date() })
        .where(and(
          eq(entries.id, row.entryId),
          eq(entries.sessionId, sessionId),
          eq(entries.photoId, row.photoId),
        ))
        .returning({ id: entries.id });

      return { kind: "deleted", deletedEntryId: null, entryChanged: updated.length > 0 } as const;
    });
  }

  async linkChildPinToParentPin(
    sessionId: number,
    childPinId: number,
    parentPinId: number,
    keepEntry?: "child" | "parent",
  ): Promise<
    | { kind: "linked"; childPin: Pin; parentPin: Pin; keptEntryId: number | null; deletedEntryId: number | null; entriesChanged: boolean }
    | { kind: "not_found" }
    | { kind: "invalid_scope"; message: string }
    | { kind: "duplicate_entry_choice_required"; childEntryId: number; parentEntryId: number }
  > {
    if (childPinId === parentPinId) {
      return { kind: "invalid_scope", message: "A pin cannot be linked to itself" };
    }

    return db.transaction(async (tx) => {
      const lockedPins = await tx
        .select()
        .from(pins)
        .where(inArray(pins.id, [childPinId, parentPinId]))
        .orderBy(asc(pins.id))
        .for("update");

      const childPin = lockedPins.find(p => p.id === childPinId);
      const parentPin = lockedPins.find(p => p.id === parentPinId);
      if (!childPin || !parentPin) {
        return { kind: "not_found" } as const;
      }

      const relatedPhotos = await tx
        .select()
        .from(photos)
        .where(inArray(photos.id, [childPin.photoId, parentPin.photoId]));

      const childPhoto = relatedPhotos.find(p => p.id === childPin.photoId);
      const parentPhoto = relatedPhotos.find(p => p.id === parentPin.photoId);
      if (!childPhoto || !parentPhoto || childPhoto.sessionId !== sessionId || parentPhoto.sessionId !== sessionId) {
        return { kind: "not_found" } as const;
      }

      if (!childPhoto.isDetailShot || childPhoto.parentPhotoId !== parentPhoto.id) {
        return { kind: "invalid_scope", message: "Target pin must belong to this detail photo's direct parent photo" } as const;
      }

      if (parentPhoto.isDetailShot || parentPhoto.parentPhotoId != null || parentPin.parentPinId != null) {
        return { kind: "invalid_scope", message: "Multi-level pin hierarchies are not supported" } as const;
      }

      const [existingGrandchild] = await tx
        .select({ id: pins.id })
        .from(pins)
        .where(eq(pins.parentPinId, childPin.id))
        .limit(1);
      if (existingGrandchild) {
        return { kind: "invalid_scope", message: "Multi-level pin hierarchies are not supported" } as const;
      }

      const now = new Date();

      // Case 1: Both pins are draft (uncommitted)
      if (childPin.entryId == null && parentPin.entryId == null) {
        const [updatedChild] = await tx
          .update(pins)
          .set({ parentPinId: parentPin.id, updatedAt: now })
          .where(eq(pins.id, childPin.id))
          .returning();
        return {
          kind: "linked",
          childPin: updatedChild,
          parentPin,
          keptEntryId: null,
          deletedEntryId: null,
          entriesChanged: false,
        } as const;
      }

      // Case 2: Child is committed, parent is draft -> commit parent (and any draft siblings) to child's entry
      if (childPin.entryId != null && parentPin.entryId == null) {
        const [updatedChild] = await tx
          .update(pins)
          .set({ parentPinId: parentPin.id, updatedAt: now })
          .where(eq(pins.id, childPin.id))
          .returning();
        const syncFields = {
          entryId: childPin.entryId,
          wireDetails: childPin.wireDetails,
          vendorCode: childPin.vendorCode,
          footage: childPin.footage,
          reelCount: childPin.reelCount,
          updatedAt: now,
        };
        const [updatedParent] = await tx
          .update(pins)
          .set(syncFields)
          .where(eq(pins.id, parentPin.id))
          .returning();
        await tx
          .update(pins)
          .set(syncFields)
          .where(and(eq(pins.parentPinId, parentPin.id), isNull(pins.entryId)));
        return {
          kind: "linked",
          childPin: updatedChild,
          parentPin: updatedParent,
          keptEntryId: childPin.entryId,
          deletedEntryId: null,
          entriesChanged: false,
        } as const;
      }

      // Case 3: Child is draft, parent is committed -> commit child to parent's entry
      if (childPin.entryId == null && parentPin.entryId != null) {
        const [updatedChild] = await tx
          .update(pins)
          .set({
            parentPinId: parentPin.id,
            entryId: parentPin.entryId,
            wireDetails: parentPin.wireDetails,
            vendorCode: parentPin.vendorCode,
            footage: parentPin.footage,
            reelCount: parentPin.reelCount,
            updatedAt: now,
          })
          .where(eq(pins.id, childPin.id))
          .returning();
        return {
          kind: "linked",
          childPin: updatedChild,
          parentPin,
          keptEntryId: parentPin.entryId,
          deletedEntryId: null,
          entriesChanged: false,
        } as const;
      }

      // Case 4: Both pins are committed
      const childEntryId = childPin.entryId!;
      const parentEntryId = parentPin.entryId!;
      if (childEntryId === parentEntryId) {
        const [updatedChild] = await tx
          .update(pins)
          .set({ parentPinId: parentPin.id, updatedAt: now })
          .where(eq(pins.id, childPin.id))
          .returning();
        return {
          kind: "linked",
          childPin: updatedChild,
          parentPin,
          keptEntryId: childEntryId,
          deletedEntryId: null,
          entriesChanged: false,
        } as const;
      }

      if (!keepEntry) {
        return {
          kind: "duplicate_entry_choice_required",
          childEntryId,
          parentEntryId,
        } as const;
      }

      const keptPin = keepEntry === "child" ? childPin : parentPin;
      const keptEntryId = keptPin.entryId!;
      const droppedEntryId = keepEntry === "child" ? parentEntryId : childEntryId;

      const sessionPhotoRows = await tx
        .select({ id: photos.id })
        .from(photos)
        .where(eq(photos.sessionId, sessionId));
      const sessionPhotoIds = sessionPhotoRows.map(p => p.id);

      if (sessionPhotoIds.length > 0) {
        await tx
          .update(pins)
          .set({
            entryId: keptEntryId,
            wireDetails: keptPin.wireDetails,
            vendorCode: keptPin.vendorCode,
            footage: keptPin.footage,
            reelCount: keptPin.reelCount,
            updatedAt: now,
          })
          .where(and(
            inArray(pins.photoId, sessionPhotoIds),
            eq(pins.entryId, droppedEntryId),
          ));
      }

      const [updatedChild] = await tx
        .update(pins)
        .set({ parentPinId: parentPin.id, updatedAt: now })
        .where(eq(pins.id, childPin.id))
        .returning();

      const [updatedParent] = await tx
        .select()
        .from(pins)
        .where(eq(pins.id, parentPin.id));

      await tx
        .delete(entries)
        .where(and(eq(entries.id, droppedEntryId), eq(entries.sessionId, sessionId)));

      return {
        kind: "linked",
        childPin: updatedChild,
        parentPin: updatedParent ?? parentPin,
        keptEntryId,
        deletedEntryId: droppedEntryId,
        entriesChanged: true,
      } as const;
    });
  }

  async unlinkChildPinFromParentPin(sessionId: number, childPinId: number): Promise<Pin | undefined> {
    return db.transaction(async (tx) => {
      const [row] = await tx
        .select({ id: pins.id })
        .from(pins)
        .innerJoin(photos, and(eq(pins.photoId, photos.id), eq(photos.sessionId, sessionId)))
        .where(eq(pins.id, childPinId))
        .for("update");
      if (!row) return undefined;

      const [updated] = await tx
        .update(pins)
        .set({ parentPinId: null, updatedAt: new Date() })
        .where(eq(pins.id, row.id))
        .returning();
      return updated;
    });
  }

  async clearParentPinLinksForPhoto(photoId: number): Promise<void> {
    await db
      .update(pins)
      .set({ parentPinId: null, updatedAt: new Date() })
      .where(and(eq(pins.photoId, photoId), sql`${pins.parentPinId} IS NOT NULL`));
  }

  async batchKeepPins(sessionId: number, pinIdToKeep: number, pinIdsToDelete: number[]): Promise<{ deletedCount: number }> {
    // Guard: never delete the keeper, even if the caller included it by mistake.
    const safeToDelete = pinIdsToDelete.filter(id => id !== pinIdToKeep);
    if (!safeToDelete.length) return { deletedCount: 0 };

    // Lock ALL group members (keeper + to-delete) in one statement before any
    // writes.  Two concurrent keeps on different pins in the same group are
    // now serialized at the DB level: the second transaction blocks until the
    // first commits, then re-reads the (now smaller) locked set.  If the
    // keeper was deleted by the first transaction the second sees it is absent
    // and returns a graceful no-op instead of deleting what the first user
    // chose to keep.
    //
    // The session join also enforces IDOR scoping: pin IDs from other sessions
    // are not visible to the lock and are silently excluded.
    const allGroupIds = [pinIdToKeep, ...safeToDelete];
    return db.transaction(async (tx) => {
      const locked = await tx
        .select({ id: pins.id, entryId: pins.entryId })
        .from(pins)
        .innerJoin(photos, and(eq(pins.photoId, photos.id), eq(photos.sessionId, sessionId)))
        .where(inArray(pins.id, allGroupIds))
        .for("update");

      // Keeper is gone — a concurrent keep already resolved this group.
      if (!locked.some(r => r.id === pinIdToKeep)) return { deletedCount: 0 };

      const toDelete = locked.filter(r => r.id !== pinIdToKeep);
      if (!toDelete.length) return { deletedCount: 0 };

      await tx.delete(pins).where(inArray(pins.id, toDelete.map(r => r.id)));

      const candidateEntryIds = [...new Set(toDelete.map(r => r.entryId).filter((id): id is number => id !== null))];
      if (candidateEntryIds.length) {
        const stillReferenced = await tx
          .select({ entryId: pins.entryId })
          .from(pins)
          .where(inArray(pins.entryId, candidateEntryIds));
        const referencedSet = new Set(stillReferenced.map(r => r.entryId).filter((id): id is number => id !== null));
        const orphanEntryIds = candidateEntryIds.filter(id => !referencedSet.has(id));
        if (orphanEntryIds.length) {
          await tx.delete(entries).where(and(inArray(entries.id, orphanEntryIds), eq(entries.sessionId, sessionId)));
        }
      }
      return { deletedCount: toDelete.length };
    });
  }

  async getUserSettings(userId: string): Promise<UserSettings | undefined> {
    const [result] = await db.select().from(userSettings).where(eq(userSettings.userId, userId));
    return result;
  }

  async upsertUserSettings(userId: string, data: Partial<UserSettings>): Promise<UserSettings> {
    const existing = await this.getUserSettings(userId);
    if (existing) {
      const [result] = await db.update(userSettings)
        .set({ ...data, updatedAt: new Date() })
        .where(eq(userSettings.userId, userId))
        .returning();
      return result;
    }
    const [result] = await db.insert(userSettings)
      .values({ userId, ...data })
      .returning();
    return result;
  }

  async getAllUserEntries(userId: string): Promise<Entry[]> {
    return db.select().from(entries).where(eq(entries.userId, userId));
  }

  async bulkUpdateEntries(entriesToUpdate: { id: number; data: Partial<Entry> }[]): Promise<void> {
    await db.transaction(async (tx) => {
      for (const { id, data } of entriesToUpdate) {
        await tx.update(entries).set(data).where(eq(entries.id, id));
      }
    });
  }

  async getSessionStats(sessionIds: number[]): Promise<Map<number, { entryCount: number; totalFootage: number; sectionCount: number }>> {
    const result = new Map<number, { entryCount: number; totalFootage: number; sectionCount: number }>();
    if (sessionIds.length === 0) return result;
    const rows = await db
      .select({
        sessionId: entries.sessionId,
        entryCount: count(entries.id),
        totalFootage: sql<string>`COALESCE(SUM(${entries.footage}), 0)`,
        sectionCount: sql<number>`count(distinct ${entries.section})`,
      })
      .from(entries)
      .where(inArray(entries.sessionId, sessionIds))
      .groupBy(entries.sessionId);
    for (const row of rows) {
      result.set(row.sessionId, {
        entryCount: Number(row.entryCount),
        totalFootage: Number(row.totalFootage),
        sectionCount: Number(row.sectionCount) || 0,
      });
    }
    return result;
  }

  async getSessionPhotoStats(sessionIds: number[]): Promise<Map<number, { photoCount: number; firstPhotoAt: Date | null; lastPhotoAt: Date | null }>> {
    const result = new Map<number, { photoCount: number; firstPhotoAt: Date | null; lastPhotoAt: Date | null }>();
    if (sessionIds.length === 0) return result;
    const rows = await db
      .select({
        sessionId: photos.sessionId,
        photoCount: count(photos.id),
        firstPhotoAt: min(photos.createdAt),
        lastPhotoAt: max(photos.createdAt),
      })
      .from(photos)
      .where(inArray(photos.sessionId, sessionIds))
      .groupBy(photos.sessionId);
    for (const row of rows) {
      result.set(row.sessionId, {
        photoCount: Number(row.photoCount),
        firstPhotoAt: row.firstPhotoAt ? new Date(row.firstPhotoAt) : null,
        lastPhotoAt: row.lastPhotoAt ? new Date(row.lastPhotoAt) : null,
      });
    }
    return result;
  }

  async getSessionThumbnails(sessionIds: number[]): Promise<Map<number, string>> {
    const result = new Map<number, string>();
    if (sessionIds.length === 0) return result;
    const rows = await db
      .select({ sessionId: photos.sessionId, objectStorageKey: photos.objectStorageKey })
      .from(photos)
      .where(inArray(photos.sessionId, sessionIds))
      .orderBy(asc(photos.sessionId), asc(photos.id));
    const seen = new Set<number>();
    for (const row of rows) {
      if (!seen.has(row.sessionId)) {
        seen.add(row.sessionId);
        result.set(row.sessionId, row.objectStorageKey);
      }
    }
    return result;
  }

  async getSessionCollaboratorUsernames(sessionIds: number[]): Promise<Map<number, string[]>> {
    const result = new Map<number, string[]>();
    if (sessionIds.length === 0) return result;
    const rows = await db.select({
      sessionId: sessionCollaborators.sessionId,
      username: sessionCollaborators.username,
    }).from(sessionCollaborators)
      .where(inArray(sessionCollaborators.sessionId, sessionIds));
    for (const row of rows) {
      const existing = result.get(row.sessionId) || [];
      existing.push(row.username || "?");
      result.set(row.sessionId, existing);
    }
    return result;
  }

  async getSessionWireTypes(sessionIds: number[]): Promise<Map<number, string[]>> {
    const result = new Map<number, string[]>();
    if (sessionIds.length === 0) return result;
    const rows = await db
      .select({
        sessionId: entries.sessionId,
        wireType: entries.wireType,
      })
      .from(entries)
      .where(and(inArray(entries.sessionId, sessionIds), isNotNull(entries.wireType)))
      .groupBy(entries.sessionId, entries.wireType)
      .orderBy(sql`count(${entries.id}) desc`);
    for (const row of rows) {
      if (!row.wireType) continue;
      const arr = result.get(row.sessionId) || [];
      arr.push(row.wireType);
      result.set(row.sessionId, arr);
    }
    return result;
  }

  async addCollaborator(data: InsertCollaborator): Promise<Collaborator> {
    const [result] = await db.insert(sessionCollaborators).values(data).returning();
    return result;
  }

  async joinSessionByInvite(token: string, userId: string, username: string): Promise<InviteJoinResult> {
    return db.transaction(async (tx) => {
      const [link] = await tx.select().from(sessionInviteLinks)
        .where(eq(sessionInviteLinks.token, token)).for("update");
      if (!link || !link.isActive) return { kind: "invalid" };
      if (link.expiresAt && link.expiresAt < new Date()) return { kind: "expired" };

      // Serialize enrollment with soft deletion (and restoration). A prior
      // getSession check alone can become stale before collaborator insertion.
      const [session] = await tx.select().from(countingSessions)
        .where(eq(countingSessions.id, link.sessionId)).for("update");
      if (!session || session.deletedAt) return { kind: "missing_session" };
      if (session.userId === userId) return { kind: "owner", session };
      const [existing] = await tx.select().from(sessionCollaborators).where(and(
        eq(sessionCollaborators.sessionId, session.id),
        eq(sessionCollaborators.userId, userId),
      ));
      if (existing) return { kind: "member", session };
      await tx.insert(sessionCollaborators).values({ sessionId: session.id, userId, username, role: "editor" });
      await tx.update(sessionInviteLinks).set({ usedCount: sql`${sessionInviteLinks.usedCount} + 1` })
        .where(eq(sessionInviteLinks.id, link.id));
      return { kind: "joined", session };
    });
  }

  async getSessionCollaborators(sessionId: number): Promise<Collaborator[]> {
    return db.select().from(sessionCollaborators)
      .where(eq(sessionCollaborators.sessionId, sessionId))
      .orderBy(desc(sessionCollaborators.addedAt));
  }

  async getCollaborator(sessionId: number, userId: string): Promise<Collaborator | undefined> {
    const [result] = await db.select().from(sessionCollaborators)
      .where(and(eq(sessionCollaborators.sessionId, sessionId), eq(sessionCollaborators.userId, userId)));
    return result;
  }

  async removeCollaborator(id: number, sessionId: number): Promise<Collaborator | undefined> {
    return db.transaction(async (tx) => {
      const [session] = await tx.select({ id: countingSessions.id }).from(countingSessions)
        .where(eq(countingSessions.id, sessionId)).for("update");
      if (!session) return undefined;
      const [result] = await tx.delete(sessionCollaborators)
        .where(and(eq(sessionCollaborators.id, id), eq(sessionCollaborators.sessionId, sessionId)))
        .returning();
      return result;
    });
  }

  async removeCollaboratorBySessionAndUser(sessionId: number, userId: string): Promise<void> {
    await db.transaction(async (tx) => {
      const [session] = await tx.select({ id: countingSessions.id }).from(countingSessions)
        .where(eq(countingSessions.id, sessionId)).for("update");
      if (!session) return;
      await tx.delete(sessionCollaborators)
        .where(and(eq(sessionCollaborators.sessionId, sessionId), eq(sessionCollaborators.userId, userId)));
    });
  }

  async updateCollaboratorRole(id: number, sessionId: number, role: string): Promise<Collaborator | undefined> {
    return db.transaction(async (tx) => {
      const [session] = await tx.select({ id: countingSessions.id }).from(countingSessions)
        .where(eq(countingSessions.id, sessionId)).for("update");
      if (!session) return undefined;
      const [result] = await tx.update(sessionCollaborators)
        .set({ role })
        .where(and(eq(sessionCollaborators.id, id), eq(sessionCollaborators.sessionId, sessionId)))
        .returning();
      return result;
    });
  }

  async transferSessionOwnership(sessionId: number, newOwnerId: string, _newOwnerUsername: string): Promise<void> {
    const session = await this.getSession(sessionId);
    if (!session) throw new Error("Session not found");
    const oldOwnerId = session.userId;
    await db.update(countingSessions)
      .set({ userId: newOwnerId })
      .where(eq(countingSessions.id, sessionId));
    await this.removeCollaboratorBySessionAndUser(sessionId, newOwnerId);
    await db.insert(sessionCollaborators).values({
      sessionId,
      userId: oldOwnerId,
      username: null,
      role: "editor",
    });
  }

  async getSharedSessions(userId: string): Promise<(Session & { role: string; ownerUsername?: string })[]> {
    const collabs = await db.select().from(sessionCollaborators)
      .where(eq(sessionCollaborators.userId, userId));
    if (collabs.length === 0) return [];
    const sessionIds = collabs.map(c => c.sessionId);
    const sessions = await db.select().from(countingSessions)
      .where(and(inArray(countingSessions.id, sessionIds), isNull(countingSessions.deletedAt)))
      .orderBy(desc(countingSessions.lastUpdatedAt));
    const roleMap = new Map(collabs.map(c => [c.sessionId, c.role]));
    return sessions.map(s => ({ ...s, role: roleMap.get(s.id) || "editor" }));
  }

  async createInviteLink(data: InsertInviteLink): Promise<InviteLink> {
    const [result] = await db.insert(sessionInviteLinks).values(data).returning();
    return result;
  }

  async getInviteLinkById(id: number): Promise<InviteLink | undefined> {
    const [result] = await db.select().from(sessionInviteLinks)
      .where(eq(sessionInviteLinks.id, id));
    return result;
  }

  async getInviteLinkByToken(token: string): Promise<InviteLink | undefined> {
    const [result] = await db.select().from(sessionInviteLinks)
      .where(eq(sessionInviteLinks.token, token));
    return result;
  }

  async getSessionInviteLinks(sessionId: number): Promise<InviteLink[]> {
    return db.select().from(sessionInviteLinks)
      .where(eq(sessionInviteLinks.sessionId, sessionId))
      .orderBy(desc(sessionInviteLinks.createdAt));
  }

  async revokeInviteLink(id: number): Promise<void> {
    await db.update(sessionInviteLinks)
      .set({ isActive: false })
      .where(eq(sessionInviteLinks.id, id));
  }

  async incrementInviteLinkUsedCount(id: number): Promise<void> {
    await db.update(sessionInviteLinks)
      .set({ usedCount: sql`used_count + 1` })
      .where(eq(sessionInviteLinks.id, id));
  }

  async createFolder(folder: InsertFolder): Promise<Folder> {
    const [result] = await db.insert(folders).values(folder).returning();
    return result;
  }

  async getUserFolders(userId: string): Promise<Folder[]> {
    return db.select().from(folders)
      .where(and(eq(folders.userId, userId), isNull(folders.deletedAt)))
      .orderBy(asc(folders.sortOrder), asc(folders.createdAt));
  }

  async getTrashedFolders(userId: string): Promise<Folder[]> {
    return db.select().from(folders)
      .where(and(eq(folders.userId, userId), isNotNull(folders.deletedAt)))
      .orderBy(asc(folders.deletedAt));
  }

  async getFolder(id: number): Promise<Folder | undefined> {
    const [result] = await db.select().from(folders).where(eq(folders.id, id));
    return result;
  }

  async updateFolder(id: number, data: Partial<Folder>): Promise<Folder | undefined> {
    // Any explicit parent choice is a user move, even when it selects the
    // currently displayed parent. A later restore must not undo that choice.
    const updates = data.parentFolderId !== undefined
      ? { ...data, trashedFromParentFolderId: null }
      : data;
    const [result] = await db.update(folders)
      .set(updates)
      .where(eq(folders.id, id))
      .returning();
    return result;
  }

  async softDeleteFolder(id: number): Promise<void> {
    const folder = await this.getFolder(id);
    if (!folder) return;
    await db.update(folders)
      .set({ deletedAt: new Date() })
      .where(and(
        eq(folders.id, id),
        eq(folders.userId, folder.userId),
      ));
    // Keep descendants reachable while the parent is in trash. Only direct
    // children move; deeper relationships and sessions remain attached.
    await db.update(folders)
      .set({
        parentFolderId: folder.parentFolderId,
        // A descendant may already have been promoted by a trashed child.
        // Keep its original restoration target while promoting it again for
        // this ancestor; overwriting the marker would flatten the hierarchy.
        trashedFromParentFolderId: sql`COALESCE(${folders.trashedFromParentFolderId}, ${id})`,
      })
      .where(and(
        eq(folders.parentFolderId, id),
        eq(folders.userId, folder.userId),
      ));
    // Snapshot folderId → trashedFromFolderId for ALL sessions in the folder
    // before unlinking, regardless of whether the sessions are themselves
    // trashed. This means a session that was individually trashed before its
    // folder was trashed can still be relinked once the user restores both the
    // session and the folder — the restore query requires both folderId IS NULL
    // and deletedAt IS NULL, so trashed sessions are naturally skipped at
    // restore time but retain the snapshot until then.
    await db.update(countingSessions)
      .set({ folderId: null, trashedFromFolderId: id })
      .where(and(
        eq(countingSessions.folderId, id),
        eq(countingSessions.userId, folder.userId),
      ));
  }

  async restoreFolder(id: number): Promise<{ relinkedCount: number; relinkedSessionNames: string[] }> {
    const folder = await this.getFolder(id);
    if (!folder) return { relinkedCount: 0, relinkedSessionNames: [] };
    await db.update(folders)
      .set({ deletedAt: null })
      .where(and(
        eq(folders.id, id),
        eq(folders.userId, folder.userId),
      ));
    // The saved parent marker, rather than the current parent pointer, owns
    // restoration: another ancestor may have promoted the same descendant
    // since its immediate parent was trashed. Explicit moves clear this marker
    // in updateFolder and therefore survive restoration.
    await db.update(folders)
      .set({ parentFolderId: id, trashedFromParentFolderId: null })
      .where(and(
        eq(folders.trashedFromParentFolderId, id),
        eq(folders.userId, folder.userId),
      ));
    await db.update(folders)
      .set({ trashedFromParentFolderId: null })
      .where(and(
        eq(folders.trashedFromParentFolderId, id),
        eq(folders.userId, folder.userId),
      ));
    // Relink active (non-trashed) sessions that were snapshotted from this folder
    // AND that are still at root (folderId IS NULL). If folderId is non-null the
    // user explicitly moved the session to a different folder while the original
    // folder was in trash — we must not override that choice.
    const relinked = await db.update(countingSessions)
      .set({ folderId: id, trashedFromFolderId: null })
      .where(and(
        eq(countingSessions.trashedFromFolderId, id),
        isNull(countingSessions.deletedAt),
        isNull(countingSessions.folderId),
        eq(countingSessions.userId, folder.userId),
      ))
      .returning({ id: countingSessions.id, name: countingSessions.name });
    // Clear snapshots for sessions that were moved elsewhere so we don't leave
    // stale trashedFromFolderId values on rows we decided not to relink.
    await db.update(countingSessions)
      .set({ trashedFromFolderId: null })
      .where(and(
        eq(countingSessions.trashedFromFolderId, id),
        eq(countingSessions.userId, folder.userId),
      ));
    return { relinkedCount: relinked.length, relinkedSessionNames: relinked.map(r => r.name) };
  }

  async permanentDeleteFolder(id: number): Promise<void> {
    await permanentlyDeleteFolderData(db, id);
  }

  async getExpiredTrashFolders(olderThanDays: number): Promise<Folder[]> {
    const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000);
    return db.select().from(folders)
      .where(and(
        isNotNull(folders.deletedAt),
        lt(folders.deletedAt, cutoff),
      ));
  }

  async deleteFolder(id: number): Promise<void> {
    await permanentlyDeleteFolderData(db, id);
  }

  async duplicateSession(sessionId: number, userId: string, targetFolderId: number | null, name?: string, copyFileCallback?: (srcKey: string, destinationKey: string) => Promise<string>): Promise<Session> {
    const original = await this.getSession(sessionId);
    if (!original) throw new Error("Session not found");

    const originalPhotos = await this.getSessionPhotos(sessionId);
    const copyPlans = originalPhotos.map((photo) => {
      const extension = photo.objectStorageKey.match(/\.[A-Za-z0-9]{1,10}$/)?.[0] ?? ".jpg";
      return {
        photo,
        destinationKey: `/uploads/${randomUUID()}${extension}`,
        reservedBytes: photo.fileSize && photo.fileSize > 0 ? photo.fileSize : IMAGE_UPLOAD_MAX_BYTES,
      };
    });
    if (copyFileCallback && copyPlans.length > 0) {
      await this.reservePhotoUploadIntents(copyPlans.map(({ destinationKey, reservedBytes }) => ({
        objectPath: destinationKey,
        userId,
        reservedBytes,
      })));
    }

    const [newSession] = await db.insert(countingSessions).values({
      userId,
      folderId: targetFolderId,
      name: name || `${original.name} (Copy)`,
      location: original.location,
      status: "active",
    }).returning();

    const photoIdMap = new Map<number, number>();

    for (const { photo, destinationKey } of copyPlans) {
      let newKey = photo.objectStorageKey;
      if (copyFileCallback) {
        try {
          newKey = await copyFileCallback(photo.objectStorageKey, destinationKey);
        } catch (error) {
          if (error instanceof PhotoStorageQuotaExceededError) throw error;
          newKey = photo.objectStorageKey;
        }
      }
      const { id: oldPhotoId, createdAt, ...photoRest } = photo;
      const newPhotoData = {
        ...photoRest,
        sessionId: newSession.id,
        userId,
        objectStorageKey: newKey,
        intentionalUnassigned: false,
      };
      const newPhoto = copyFileCallback &&
        canonicalPhysicalObjectKey(newKey) === canonicalPhysicalObjectKey(destinationKey)
        ? await this.atomicCreatePhoto(newPhotoData, "", undefined, { preserveOriginalFilename: true })
        : (await db.insert(photos).values(newPhotoData).returning())[0];
      photoIdMap.set(oldPhotoId, newPhoto.id);
    }

    for (const [, newId] of photoIdMap) {
      const newPhoto = await this.getPhoto(newId);
      if (newPhoto && newPhoto.parentPhotoId && photoIdMap.has(newPhoto.parentPhotoId)) {
        await db.update(photos).set({ parentPhotoId: photoIdMap.get(newPhoto.parentPhotoId)! }).where(eq(photos.id, newId));
      }
    }

    const originalEntries = await this.getSessionEntries(sessionId);
    const entryIdMap = new Map<number, number>();
    for (const entry of originalEntries) {
      const { id: oldEntryId, sessionId: _, createdAt, updatedAt, ...rest } = entry;
      const newPhotoId = rest.photoId && photoIdMap.has(rest.photoId) ? photoIdMap.get(rest.photoId)! : rest.photoId;
      const [newEntry] = await db.insert(entries).values({ ...rest, photoId: newPhotoId, sessionId: newSession.id }).returning();
      entryIdMap.set(oldEntryId, newEntry.id);
    }

    const originalPins = await this.getSessionPins(sessionId);
    const pinIdMap = new Map<number, number>();
    for (const pin of originalPins) {
      const { id: oldPinId, ...pinRest } = pin;
      const newPhotoId = photoIdMap.has(pinRest.photoId) ? photoIdMap.get(pinRest.photoId)! : pinRest.photoId;
      const newEntryId = pinRest.entryId && entryIdMap.has(pinRest.entryId) ? entryIdMap.get(pinRest.entryId)! : pinRest.entryId;
      const [newPin] = await db.insert(pins).values({ ...pinRest, photoId: newPhotoId, entryId: newEntryId }).returning();
      pinIdMap.set(oldPinId, newPin.id);
    }

    const originalComments = await this.getSessionComments(sessionId);
    const commentIdMap = new Map<number, number>();
    for (const comment of originalComments) {
      const { id: oldId, createdAt, updatedAt, ...commentRest } = comment;
      const newEntryId = commentRest.entryId && entryIdMap.has(commentRest.entryId) ? entryIdMap.get(commentRest.entryId)! : commentRest.entryId;
      const newPhotoId = commentRest.photoId && photoIdMap.has(commentRest.photoId) ? photoIdMap.get(commentRest.photoId)! : commentRest.photoId;
      const [newComment] = await db.insert(comments).values({
        ...commentRest,
        sessionId: newSession.id,
        entryId: newEntryId,
        photoId: newPhotoId,
        parentCommentId: null,
      }).returning();
      commentIdMap.set(oldId, newComment.id);
    }
    for (const comment of originalComments) {
      if (comment.parentCommentId && commentIdMap.has(comment.parentCommentId)) {
        const newId = commentIdMap.get(comment.id)!;
        const newParentId = commentIdMap.get(comment.parentCommentId)!;
        await db.update(comments).set({ parentCommentId: newParentId }).where(eq(comments.id, newId));
      }
    }

    const originalScanResults = await this.getSessionScanResults(sessionId);
    for (const scan of originalScanResults) {
      const { id, createdAt, updatedAt, ...scanRest } = scan;
      const newPhotoId = photoIdMap.has(scanRest.photoId) ? photoIdMap.get(scanRest.photoId)! : scanRest.photoId;
      const newPinId = pinIdMap.has(scanRest.pinId) ? pinIdMap.get(scanRest.pinId)! : scanRest.pinId;
      await db.insert(scanResults).values({ ...scanRest, sessionId: newSession.id, photoId: newPhotoId, pinId: newPinId });
    }

    const dismissedKeys = await this.getDismissedDuplicates(sessionId);
    if (dismissedKeys.length > 0) {
      await db.insert(dismissedDuplicates).values(dismissedKeys.map(key => ({ sessionId: newSession.id, key })));
    }

    return newSession;
  }

  async resetSessionToPhotos(sessionId: number): Promise<void> {
    await db.transaction(async (tx) => {
      const sessionPhotos = await tx.select({ id: photos.id }).from(photos).where(eq(photos.sessionId, sessionId));
      if (sessionPhotos.length > 0) {
        const photoIds = sessionPhotos.map(p => p.id);
        await tx.delete(scanResults).where(eq(scanResults.sessionId, sessionId));
        await tx.delete(pins).where(inArray(pins.photoId, photoIds));
      }
      await tx.delete(comments).where(eq(comments.sessionId, sessionId));
      await tx.delete(entries).where(eq(entries.sessionId, sessionId));
      await tx.delete(dismissedDuplicates).where(eq(dismissedDuplicates.sessionId, sessionId));
      await tx.delete(reviewResponses).where(eq(reviewResponses.sessionId, sessionId));
      await tx.delete(activityLogs).where(eq(activityLogs.sessionId, sessionId));
      await tx.update(photos).set({
        pinScale: 1,
        isDetailShot: false,
        parentPhotoId: null,
        linkedPinLabel: null,
        intentionalUnassigned: false,
      }).where(eq(photos.sessionId, sessionId));
      await tx.update(countingSessions).set({ status: "active" }).where(eq(countingSessions.id, sessionId));
    });
  }

  async searchSessionEntries(sessionId: number, query: string, encodingEnabled?: boolean): Promise<{ matches: { entryId: number; field: string; preview: string }[]; encryptionActive: boolean }> {
    const pattern = `%${query}%`;
    const lowerQuery = query.toLowerCase();

    const plaintextConditions = or(
      ilike(sql`COALESCE(${entries.aisle}, '')`, pattern),
      ilike(sql`COALESCE(${entries.section}, '')`, pattern),
    );

    const allFieldConditions = or(
      ilike(sql`COALESCE(${entries.reelTag}, '')`, pattern),
      ilike(sql`COALESCE(${entries.wireType}, '')`, pattern),
      ilike(sql`COALESCE(${entries.gauge}, '')`, pattern),
      ilike(sql`COALESCE(${entries.color}, '')`, pattern),
      ilike(sql`COALESCE(${entries.manufacturer}, '')`, pattern),
      ilike(sql`COALESCE(${entries.notes}, '')`, pattern),
      ilike(sql`COALESCE(${entries.aisle}, '')`, pattern),
      ilike(sql`COALESCE(${entries.section}, '')`, pattern),
    );

    const whereConditions = encodingEnabled ? plaintextConditions : allFieldConditions;

    const matchingEntries = await db.select().from(entries)
      .where(and(eq(entries.sessionId, sessionId), whereConditions));

    const plaintextFieldOrder: { field: string; val: (e: typeof matchingEntries[0]) => string | null }[] = [
      { field: "Aisle", val: e => e.aisle },
      { field: "Section", val: e => e.section },
    ];

    const allFieldOrder: { field: string; val: (e: typeof matchingEntries[0]) => string | null }[] = [
      { field: "Reel Tag", val: e => e.reelTag },
      { field: "Wire Type", val: e => e.wireType },
      { field: "Gauge", val: e => e.gauge },
      { field: "Color", val: e => e.color },
      { field: "Manufacturer", val: e => e.manufacturer },
      { field: "Notes", val: e => e.notes },
      { field: "Aisle", val: e => e.aisle },
      { field: "Section", val: e => e.section },
    ];

    const fieldOrder = encodingEnabled ? plaintextFieldOrder : allFieldOrder;
    const results: { entryId: number; field: string; preview: string }[] = [];
    for (const entry of matchingEntries) {
      for (const { field, val } of fieldOrder) {
        const v = val(entry);
        if (v && v.toLowerCase().includes(lowerQuery)) {
          const idx = v.toLowerCase().indexOf(lowerQuery);
          const start = Math.max(0, idx - 20);
          const end = Math.min(v.length, idx + query.length + 20);
          const preview = (start > 0 ? "…" : "") + v.slice(start, end) + (end < v.length ? "…" : "");
          results.push({ entryId: entry.id, field, preview });
          break;
        }
      }
    }
    return { matches: results, encryptionActive: !!encodingEnabled };
  }

  async searchUserSessions(userId: string, query: string, searchInside: boolean, filters?: {
    status?: string;
    collaborator?: string;
    minFootage?: number;
    dateMonth?: number;
    dateYear?: number;
    wireType?: string;
  }): Promise<{
    ownedIds: number[];
    sharedIds: number[];
    reasons: Record<number, string[]>;
    entrySnippets?: Record<number, { field: string; preview: string }[]>;
    encryptionActive?: boolean;
    wireTypeFilterDisabled?: boolean;
  }> {
    const lowerQuery = query.trim().toLowerCase();
    const pattern = `%${query}%`;
    const userSettings = await this.getUserSettings(userId);
    const encryptionActive = !!(userSettings?.encodingEnabled);
    const reasons: Record<number, string[]> = {};
    const addReason = (id: number, reason: string) => {
      if (!reasons[id]) reasons[id] = [];
      if (!reasons[id].includes(reason)) reasons[id].push(reason);
    };

    const monthNames: Record<string, number> = {
      january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
      july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
      jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
    };

    let dateMonth: number | null = filters?.dateMonth ?? null;
    let dateYear: number | null = filters?.dateYear ?? null;
    if (!dateMonth && !dateYear) {
      const mmyyyyMatch = lowerQuery.match(/^(\d{1,2})[\/\-](\d{4})$/);
      if (mmyyyyMatch) {
        const parsedMonth = parseInt(mmyyyyMatch[1]);
        const parsedYear = parseInt(mmyyyyMatch[2]);
        if (parsedMonth >= 1 && parsedMonth <= 12 && parsedYear >= 2000 && parsedYear <= 2100) {
          dateMonth = parsedMonth;
          dateYear = parsedYear;
        }
      } else {
        const parts = lowerQuery.split(/[\s,/\-]+/);
        for (const part of parts) {
          if (monthNames[part] !== undefined) dateMonth = monthNames[part];
          else if (/^\d{4}$/.test(part)) {
            const parsedYear = parseInt(part);
            if (parsedYear >= 2000 && parsedYear <= 2100) dateYear = parsedYear;
          }
        }
      }
    }

    let statusFilter: string | null = filters?.status ?? null;
    if (!statusFilter && (lowerQuery === "active" || lowerQuery === "completed")) {
      statusFilter = lowerQuery;
    }

    let footageMin: number | null = filters?.minFootage ?? null;
    if (footageMin === null) {
      const footageMatch = lowerQuery.match(/^[>]?\s*(\d+)\+?\s*(ft|feet|footage)?$/);
      if (footageMatch && parseInt(footageMatch[1]) >= 100) {
        footageMin = parseInt(footageMatch[1]);
      }
    }

    let reelMin: number | null = null;
    const reelMatch = lowerQuery.match(/^[>]?\s*(\d+)\+?\s*reels?$/);
    if (reelMatch) {
      reelMin = parseInt(reelMatch[1]);
    }

    const collaboratorFilter = filters?.collaborator?.trim().toLowerCase() ?? null;
    const wireTypeFilter = filters?.wireType?.trim().toLowerCase() ?? null;

    const hasStructuredFilters = !!(statusFilter || dateMonth || dateYear || footageMin || collaboratorFilter || wireTypeFilter);

    const matchesStructuredFilters = async (sessionIds: number[], sessionList: (typeof countingSessions.$inferSelect)[]): Promise<Set<number>> => {
      if (!hasStructuredFilters) return new Set(sessionIds);

      let eligible = new Set(sessionIds);

      if (statusFilter) {
        eligible = new Set([...eligible].filter(id => {
          const s = sessionList.find(s => s.id === id);
          return s && s.status === statusFilter;
        }));
      }

      if (dateMonth || dateYear) {
        eligible = new Set([...eligible].filter(id => {
          const s = sessionList.find(s => s.id === id);
          if (!s) return false;
          const d = new Date(s.startedAt);
          const mMatch = dateMonth ? d.getMonth() + 1 === dateMonth : true;
          const yMatch = dateYear ? d.getFullYear() === dateYear : true;
          return mMatch && yMatch;
        }));
      }

      if ((footageMin !== null || reelMin !== null) && eligible.size > 0) {
        const eligibleArr = Array.from(eligible);
        const stats = await this.getSessionStats(eligibleArr);
        if (footageMin !== null) {
          eligible = new Set([...eligible].filter(id => {
            const stat = stats.get(id);
            return stat && stat.totalFootage >= footageMin!;
          }));
        }
        if (reelMin !== null) {
          eligible = new Set([...eligible].filter(id => {
            const stat = stats.get(id);
            return stat && stat.entryCount >= reelMin!;
          }));
        }
      }

      if (collaboratorFilter && eligible.size > 0) {
        const eligibleArr = Array.from(eligible);
        const collabPattern = `%${collaboratorFilter}%`;
        const collabMatches = await db.select({ sessionId: sessionCollaborators.sessionId })
          .from(sessionCollaborators)
          .where(and(
            inArray(sessionCollaborators.sessionId, eligibleArr),
            ilike(sql`COALESCE(${sessionCollaborators.username}, '')`, collabPattern),
          ))
          .groupBy(sessionCollaborators.sessionId);
        const withCollab = new Set(collabMatches.map(m => m.sessionId));
        eligible = new Set([...eligible].filter(id => withCollab.has(id)));
      }

      if (wireTypeFilter && eligible.size > 0) {
        if (!encryptionActive) {
          const eligibleArr = Array.from(eligible);
          const wirePattern = `%${wireTypeFilter}%`;
          const wireMatches = await db.select({ sessionId: entries.sessionId })
            .from(entries)
            .where(and(
              inArray(entries.sessionId, eligibleArr),
              ilike(sql`COALESCE(${entries.wireType}, '')`, wirePattern),
            ))
            .groupBy(entries.sessionId);
          const withWire = new Set(wireMatches.map(m => m.sessionId));
          eligible = new Set([...eligible].filter(id => withWire.has(id)));
        }
        // When encryptionActive, skip the ILIKE — ciphertext cannot be matched
      }

      return eligible;
    };

    const buildSnippets = (matchingEntries: (typeof entries.$inferSelect)[], targetSet: Set<number>) => {
      const snippets: Record<number, { field: string; preview: string }[]> = {};
      const sessionSnippetCount: Record<number, number> = {};
      for (const entry of matchingEntries) {
        if (!targetSet.has(entry.sessionId)) continue;
        const count = sessionSnippetCount[entry.sessionId] ?? 0;
        if (count >= 2) continue;
        const fieldValues: { field: string; val: string | null }[] = encryptionActive
          ? [
              { field: "Aisle", val: entry.aisle },
              { field: "Section", val: entry.section },
            ]
          : [
              { field: "Notes", val: entry.notes },
              { field: "Wire Type", val: entry.wireType },
              { field: "Reel Tag", val: entry.reelTag },
              { field: "Gauge", val: entry.gauge },
              { field: "Color", val: entry.color },
              { field: "Manufacturer", val: entry.manufacturer },
              { field: "Aisle", val: entry.aisle },
              { field: "Section", val: entry.section },
            ];
        for (const { field, val } of fieldValues) {
          if (val && val.toLowerCase().includes(lowerQuery)) {
            const idx = val.toLowerCase().indexOf(lowerQuery);
            const start = Math.max(0, idx - 20);
            const end = Math.min(val.length, idx + query.length + 20);
            const preview = (start > 0 ? "…" : "") + val.slice(start, end) + (end < val.length ? "…" : "");
            if (!snippets[entry.sessionId]) snippets[entry.sessionId] = [];
            snippets[entry.sessionId].push({ field, preview });
            sessionSnippetCount[entry.sessionId] = count + 1;
            break;
          }
        }
      }
      return snippets;
    };

    const allUserSessions = await db.select().from(countingSessions)
      .where(and(eq(countingSessions.userId, userId), isNull(countingSessions.deletedAt)));
    const allSessionIds = allUserSessions.map(s => s.id);

    const textMatchedOwned = new Set<number>();
    if (lowerQuery) {
      for (const s of allUserSessions) {
        if (s.name.toLowerCase().includes(lowerQuery)) { textMatchedOwned.add(s.id); addReason(s.id, "name"); }
        if (s.location && s.location.toLowerCase().includes(lowerQuery)) { textMatchedOwned.add(s.id); addReason(s.id, "location"); }
      }
    }

    if (allSessionIds.length > 0 && lowerQuery) {
      const collabMatches = await db.select({ sessionId: sessionCollaborators.sessionId })
        .from(sessionCollaborators)
        .where(and(
          inArray(sessionCollaborators.sessionId, allSessionIds),
          ilike(sql`COALESCE(${sessionCollaborators.username}, '')`, pattern),
        ))
        .groupBy(sessionCollaborators.sessionId);
      for (const m of collabMatches) { textMatchedOwned.add(m.sessionId); addReason(m.sessionId, "collaborator"); }
    }

    let entryMatchedOwned = new Set<number>();
    let ownedEntryMatches: (typeof entries.$inferSelect)[] = [];
    if (searchInside && allSessionIds.length > 0 && lowerQuery) {
      const entrySearchConditions = encryptionActive
        ? or(
            ilike(sql`COALESCE(${entries.aisle}, '')`, pattern),
            ilike(sql`COALESCE(${entries.section}, '')`, pattern),
          )
        : or(
            ilike(sql`COALESCE(${entries.reelTag}, '')`, pattern),
            ilike(sql`COALESCE(${entries.wireType}, '')`, pattern),
            ilike(sql`COALESCE(${entries.gauge}, '')`, pattern),
            ilike(sql`COALESCE(${entries.color}, '')`, pattern),
            ilike(sql`COALESCE(${entries.manufacturer}, '')`, pattern),
            ilike(sql`COALESCE(${entries.notes}, '')`, pattern),
            ilike(sql`COALESCE(${entries.aisle}, '')`, pattern),
            ilike(sql`COALESCE(${entries.section}, '')`, pattern),
          );
      ownedEntryMatches = await db.select().from(entries)
        .where(and(inArray(entries.sessionId, allSessionIds), entrySearchConditions));
      for (const entry of ownedEntryMatches) { entryMatchedOwned.add(entry.sessionId); addReason(entry.sessionId, "entries"); }
    }

    const textMatched = new Set([...textMatchedOwned, ...entryMatchedOwned]);

    let eligibleOwned: Set<number>;
    if (hasStructuredFilters) {
      eligibleOwned = await matchesStructuredFilters(allSessionIds, allUserSessions);
      if (lowerQuery) {
        eligibleOwned = new Set([...eligibleOwned].filter(id => textMatched.has(id)));
      }
    } else {
      eligibleOwned = textMatched;
    }

    for (const s of allUserSessions) {
      if (!eligibleOwned.has(s.id)) {
        delete reasons[s.id];
      } else if (!reasons[s.id] || reasons[s.id].length === 0) {
        if (statusFilter) addReason(s.id, "status");
        if (dateMonth || dateYear) addReason(s.id, "date");
        if (footageMin !== null) addReason(s.id, "footage");
        if (collaboratorFilter) addReason(s.id, "collaborator");
        if (wireTypeFilter && !encryptionActive) addReason(s.id, "wire_type");
      }
    }

    const entrySnippets: Record<number, { field: string; preview: string }[]> = {};
    if (searchInside && ownedEntryMatches.length > 0) {
      const snippets = buildSnippets(ownedEntryMatches, eligibleOwned);
      Object.assign(entrySnippets, snippets);
    }

    const ownedMatched = eligibleOwned;

    const sharedMatched = new Set<number>();
    const collabs = await db.select().from(sessionCollaborators)
      .where(eq(sessionCollaborators.userId, userId));
    if (collabs.length > 0) {
      const collaboratorSessionIds = collabs.map(c => c.sessionId);
      const sharedSessions = await db.select().from(countingSessions)
        .where(and(
          inArray(countingSessions.id, collaboratorSessionIds),
          isNull(countingSessions.deletedAt),
        ));
      // Use this active-only candidate set for every shared search path,
      // including entry matching and the snippets derived from those entries.
      const sharedSessionIds = sharedSessions.map(session => session.id);

      const textMatchedShared = new Set<number>();
      if (lowerQuery) {
        for (const s of sharedSessions) {
          if (s.name.toLowerCase().includes(lowerQuery)) { textMatchedShared.add(s.id); addReason(s.id, "name"); }
          if (s.location && s.location.toLowerCase().includes(lowerQuery)) { textMatchedShared.add(s.id); addReason(s.id, "location"); }
        }
      }

      let sharedEntryMatches: (typeof entries.$inferSelect)[] = [];
      const entryMatchedShared = new Set<number>();
      if (searchInside && sharedSessionIds.length > 0 && lowerQuery) {
        const sharedEntrySearchConditions = encryptionActive
          ? or(
              ilike(sql`COALESCE(${entries.aisle}, '')`, pattern),
              ilike(sql`COALESCE(${entries.section}, '')`, pattern),
            )
          : or(
              ilike(sql`COALESCE(${entries.reelTag}, '')`, pattern),
              ilike(sql`COALESCE(${entries.wireType}, '')`, pattern),
              ilike(sql`COALESCE(${entries.gauge}, '')`, pattern),
              ilike(sql`COALESCE(${entries.color}, '')`, pattern),
              ilike(sql`COALESCE(${entries.manufacturer}, '')`, pattern),
              ilike(sql`COALESCE(${entries.notes}, '')`, pattern),
              ilike(sql`COALESCE(${entries.aisle}, '')`, pattern),
              ilike(sql`COALESCE(${entries.section}, '')`, pattern),
            );
        sharedEntryMatches = await db.select().from(entries)
          .where(and(inArray(entries.sessionId, sharedSessionIds), sharedEntrySearchConditions));
        for (const entry of sharedEntryMatches) { entryMatchedShared.add(entry.sessionId); addReason(entry.sessionId, "entries"); }
      }

      const textMatchedSharedAll = new Set([...textMatchedShared, ...entryMatchedShared]);

      let eligibleShared: Set<number>;
      if (hasStructuredFilters) {
        eligibleShared = await matchesStructuredFilters(sharedSessionIds, sharedSessions);
        if (lowerQuery) {
          eligibleShared = new Set([...eligibleShared].filter(id => textMatchedSharedAll.has(id)));
        }
      } else {
        eligibleShared = textMatchedSharedAll;
      }

      for (const s of sharedSessions) {
        if (!eligibleShared.has(s.id)) {
          delete reasons[s.id];
        } else if (!reasons[s.id] || reasons[s.id].length === 0) {
          if (statusFilter) addReason(s.id, "status");
          if (dateMonth || dateYear) addReason(s.id, "date");
          if (footageMin !== null) addReason(s.id, "footage");
          if (collaboratorFilter) addReason(s.id, "collaborator");
          if (wireTypeFilter && !encryptionActive) addReason(s.id, "wire_type");
        }
      }

      for (const id of eligibleShared) sharedMatched.add(id);

      if (searchInside && sharedEntryMatches.length > 0) {
        const snippets = buildSnippets(sharedEntryMatches, eligibleShared);
        Object.assign(entrySnippets, snippets);
      }
    }

    return {
      ownedIds: Array.from(ownedMatched),
      sharedIds: Array.from(sharedMatched),
      reasons,
      entrySnippets,
      encryptionActive,
      wireTypeFilterDisabled: encryptionActive && !!wireTypeFilter,
    };
  }

  async createActivityLog(log: InsertActivityLog): Promise<ActivityLog> {
    const [result] = await db.insert(activityLogs).values(log).returning();
    return result;
  }

  async getSessionActivityLogs(sessionId: number, limit = 50, offset = 0, userId?: string): Promise<{ logs: ActivityLog[]; total: number }> {
    const conditions = [eq(activityLogs.sessionId, sessionId)];
    if (userId) conditions.push(eq(activityLogs.userId, userId));
    const [totalResult] = await db.select({ count: count() }).from(activityLogs).where(and(...conditions));
    const total = totalResult?.count ?? 0;
    const logs = await db.select().from(activityLogs)
      .where(and(...conditions))
      .orderBy(desc(activityLogs.createdAt))
      .limit(limit)
      .offset(offset);
    return { logs, total };
  }

  async getSessionActivityUsers(sessionId: number): Promise<Array<{ userId: string; username: string | null }>> {
    const rows = await db.selectDistinctOn([activityLogs.userId], {
      userId: activityLogs.userId,
      username: activityLogs.username,
    }).from(activityLogs)
      .where(eq(activityLogs.sessionId, sessionId))
      .orderBy(activityLogs.userId);
    return rows;
  }

  async createCommentWithCurrentAccess(
    comment: InsertComment,
    onCreated: (comment: Comment) => void,
  ): Promise<CommentCreateResult> {
    return db.transaction(async (tx) => {
      // Keep comment creation serialized with collaborator revocation and role
      // changes, then authorize against the membership that won the lock.
      const [session] = await tx.select({
        id: countingSessions.id,
        userId: countingSessions.userId,
        deletedAt: countingSessions.deletedAt,
        isLocked: countingSessions.isLocked,
      }).from(countingSessions)
        .where(eq(countingSessions.id, comment.sessionId)).for("update");
      if (!session || session.deletedAt) return { kind: "session_not_found" };

      let role: string | null = null;
      if (session.userId === comment.userId) {
        role = "owner";
      } else {
        const [collaborator] = await tx.select({ role: sessionCollaborators.role })
          .from(sessionCollaborators)
          .where(and(
            eq(sessionCollaborators.sessionId, session.id),
            eq(sessionCollaborators.userId, comment.userId),
          ));
        role = collaborator?.role ?? null;
      }
      if (!role) return { kind: "session_not_found" };
      if (session.isLocked && role !== "owner") return { kind: "locked" };
      if (role !== "owner" && role !== "editor") {
        return { kind: "forbidden", reason: "view_only" };
      }

      const [created] = await tx.insert(comments).values(comment).returning();
      onCreated(created);
      return { kind: "created", comment: created };
    });
  }

  async getSessionComments(sessionId: number): Promise<Comment[]> {
    return db.select().from(comments)
      .where(eq(comments.sessionId, sessionId))
      .orderBy(asc(comments.createdAt));
  }

  async getComment(id: number): Promise<Comment | undefined> {
    const [result] = await db.select().from(comments).where(eq(comments.id, id));
    return result;
  }

  async updateCommentWithCurrentAccess(
    id: number,
    userId: string,
    text: string,
    onUpdated: (comment: Comment) => void,
  ): Promise<CommentUpdateResult> {
    const [initial] = await db.select({ sessionId: comments.sessionId }).from(comments)
      .where(eq(comments.id, id));
    if (!initial) return { kind: "comment_not_found" };

    return db.transaction(async (tx) => {
      // Comment edits and collaborator access reductions lock the same session
      // row. An edit that locks first is broadcast before revocation can commit;
      // an edit that locks afterward performs its access check after revocation.
      const [session] = await tx.select({
        id: countingSessions.id,
        userId: countingSessions.userId,
        deletedAt: countingSessions.deletedAt,
        isLocked: countingSessions.isLocked,
      }).from(countingSessions)
        .where(eq(countingSessions.id, initial.sessionId)).for("update");
      if (!session || session.deletedAt) return { kind: "session_not_found" };

      const [comment] = await tx.select().from(comments).where(eq(comments.id, id));
      if (!comment) return { kind: "comment_not_found" };

      let role: string | null = null;
      if (session.userId === userId) {
        role = "owner";
      } else {
        const [collaborator] = await tx.select({ role: sessionCollaborators.role })
          .from(sessionCollaborators)
          .where(and(
            eq(sessionCollaborators.sessionId, session.id),
            eq(sessionCollaborators.userId, userId),
          ));
        role = collaborator?.role ?? null;
      }
      if (!role) return { kind: "session_not_found" };
      if (session.isLocked && role !== "owner") return { kind: "locked" };
      if (role !== "owner" && role !== "editor") {
        return { kind: "forbidden", reason: "view_only" };
      }
      if (comment.userId !== userId) return { kind: "forbidden", reason: "not_author" };

      const [updated] = await tx.update(comments)
        .set({ text, updatedAt: new Date() })
        .where(eq(comments.id, id))
        .returning();
      if (!updated) return { kind: "comment_not_found" };

      // Keep the room event within the serialized section so it cannot arrive
      // after a later access revocation has committed.
      onUpdated(updated);
      return { kind: "updated", comment: updated };
    });
  }

  async deleteCommentWithCurrentAccess(
    id: number,
    userId: string,
    onDeleted: (sessionId: number, commentId: number) => void,
  ): Promise<CommentDeleteResult> {
    const [initial] = await db.select({ sessionId: comments.sessionId }).from(comments)
      .where(eq(comments.id, id));
    if (!initial) return { kind: "comment_not_found" };

    return db.transaction(async (tx) => {
      // Match collaborator access changes on the session row, then re-read the
      // comment and membership so stale route-level checks cannot authorize it.
      const [session] = await tx.select({
        id: countingSessions.id,
        userId: countingSessions.userId,
        deletedAt: countingSessions.deletedAt,
        isLocked: countingSessions.isLocked,
      }).from(countingSessions)
        .where(eq(countingSessions.id, initial.sessionId)).for("update");
      if (!session || session.deletedAt) return { kind: "session_not_found" };

      const [comment] = await tx.select().from(comments).where(eq(comments.id, id));
      if (!comment) return { kind: "comment_not_found" };

      let role: string | null = null;
      if (session.userId === userId) {
        role = "owner";
      } else {
        const [collaborator] = await tx.select({ role: sessionCollaborators.role })
          .from(sessionCollaborators)
          .where(and(
            eq(sessionCollaborators.sessionId, session.id),
            eq(sessionCollaborators.userId, userId),
          ));
        role = collaborator?.role ?? null;
      }
      if (!role) return { kind: "session_not_found" };
      if (session.isLocked && role !== "owner") return { kind: "locked" };
      if (comment.userId !== userId && role !== "owner") {
        return { kind: "forbidden", reason: "not_author" };
      }

      await tx.delete(comments).where(eq(comments.parentCommentId, id));
      await tx.delete(comments).where(eq(comments.id, id));
      // Publish while holding the same lock; a later revocation cannot commit
      // before this event has been emitted.
      onDeleted(comment.sessionId, id);
      return { kind: "deleted" };
    });
  }

  async getUserStats(userId: string, timezone = "UTC"): Promise<{
    totalSessions: number;
    activeSessions: number;
    completedSessions: number;
    totalEntries: number;
    totalReels: number;
    totalFootage: number;
    totalPhotos: number;
    topCatalogs: { catalog: string; count: number; footage: number }[];
    topManufacturers: { manufacturer: string; count: number }[];
    weeklyStats: { week: string; entries: number; footage: number }[];
    bestSessionFootage: number;
    currentStreak: number;
    longestStreak: number;
    busiestDay: string | null;
  }> {
    const userSessions = await db.select({ id: countingSessions.id, status: countingSessions.status })
      .from(countingSessions)
      .where(eq(countingSessions.userId, userId));

    const sessionIds = userSessions.map(s => s.id);
    const totalSessions = userSessions.length;
    const activeSessions = userSessions.filter(s => s.status === "active").length;
    const completedSessions = userSessions.filter(s => s.status === "completed").length;

    if (sessionIds.length === 0) {
      return {
        totalSessions: 0, activeSessions: 0, completedSessions: 0,
        totalEntries: 0, totalReels: 0, totalFootage: 0, totalPhotos: 0,
        topCatalogs: [], topManufacturers: [], weeklyStats: [],
        bestSessionFootage: 0, currentStreak: 0, longestStreak: 0, busiestDay: null,
      };
    }

    const [entryStats] = await db.select({
      totalEntries: count(),
      totalReels: sum(entries.reelCount),
      totalFootage: sql<string>`COALESCE(SUM(${entries.footage}), 0)`,
    }).from(entries).where(inArray(entries.sessionId, sessionIds));

    const [photoStats] = await db.select({
      totalPhotos: count(),
    }).from(photos).where(inArray(photos.sessionId, sessionIds));

    const topCatalogsRaw = await db.select({
      catalog: entries.reelTag,
      count: count(),
      footage: sql<string>`COALESCE(SUM(${entries.footage}), 0)`,
    }).from(entries)
      .where(and(inArray(entries.sessionId, sessionIds), sql`${entries.reelTag} IS NOT NULL AND ${entries.reelTag} != ''`))
      .groupBy(entries.reelTag)
      .orderBy(desc(count()))
      .limit(10);

    const topManufacturersRaw = await db.select({
      manufacturer: entries.manufacturer,
      count: count(),
    }).from(entries)
      .where(and(inArray(entries.sessionId, sessionIds), sql`${entries.manufacturer} IS NOT NULL AND ${entries.manufacturer} != ''`))
      .groupBy(entries.manufacturer)
      .orderBy(desc(count()))
      .limit(10);

    const localTimestamp = localActivityTimestamp(entries.createdAt, timezone);
    const localDay = localActivityDate(entries.createdAt, timezone);

    const weeklyStatsRaw = await db.select({
      week: sql<string>`to_char(date_trunc('week', ${localTimestamp}), 'YYYY-MM-DD')`,
      entries: count(),
      footage: sql<string>`COALESCE(SUM(${entries.footage}), 0)`,
    }).from(entries)
      .where(inArray(entries.sessionId, sessionIds))
      .groupBy(sql`date_trunc('week', ${localTimestamp})`)
      .orderBy(sql`date_trunc('week', ${localTimestamp})`)
      .limit(12);

    const bestSessionRows = await db.select({
      totalFootage: sql<string>`COALESCE(SUM(${entries.footage}), 0)`,
    }).from(entries)
      .where(inArray(entries.sessionId, sessionIds))
      .groupBy(entries.sessionId)
      .orderBy(desc(sql<string>`COALESCE(SUM(${entries.footage}), 0)`))
      .limit(1);
    const bestSessionFootage = bestSessionRows.length > 0 ? Number(bestSessionRows[0].totalFootage) : 0;

    const entryDatesRaw = await db.select({
      day: sql<string>`to_char(${localDay}, 'YYYY-MM-DD')`,
    }).from(entries)
      .where(inArray(entries.sessionId, sessionIds))
      .groupBy(localDay)
      .orderBy(desc(localDay));
    const { currentStreak, longestStreak } = calculateActivityStreaks(
      entryDatesRaw.map(({ day }) => day),
      dateKeyInTimezone(new Date(), timezone),
    );

    const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const busiestDayRaw = await db.select({
      dow: sql<number>`EXTRACT(dow FROM ${localTimestamp})`,
      cnt: count(),
    }).from(entries)
      .where(inArray(entries.sessionId, sessionIds))
      .groupBy(sql`EXTRACT(dow FROM ${localTimestamp})`)
      .orderBy(desc(count()))
      .limit(1);
    const busiestDay = busiestDayRaw.length > 0 ? dayNames[Number(busiestDayRaw[0].dow)] || null : null;

    return {
      totalSessions,
      activeSessions,
      completedSessions,
      totalEntries: Number(entryStats.totalEntries) || 0,
      totalReels: Number(entryStats.totalReels) || 0,
      totalFootage: Number(entryStats.totalFootage),
      totalPhotos: Number(photoStats.totalPhotos) || 0,
      topCatalogs: topCatalogsRaw.map(c => ({
        catalog: c.catalog!,
        count: Number(c.count),
        footage: Number(c.footage),
      })),
      topManufacturers: topManufacturersRaw.map(m => ({
        manufacturer: m.manufacturer!,
        count: Number(m.count),
      })),
      weeklyStats: weeklyStatsRaw.map(w => ({
        week: w.week,
        entries: Number(w.entries),
        footage: Number(w.footage),
      })),
      bestSessionFootage,
      currentStreak,
      longestStreak,
      busiestDay,
    };
  }

  async getEnhancedStats(_userId: string, sessionIds: number[], timezone = "UTC"): Promise<{
    dataQuality: {
      totalFlaggedPins: number;
      totalPins: number;
      flagRate: number;
      totalReviewResponses: number;
      approvedCount: number;
      flaggedCount: number;
      dismissedDuplicateCount: number;
    };
    aiScanner: {
      totalScans: number;
      readableCount: number;
      unreadableCount: number;
    } | null;
    photoInsights: {
      totalDetailShots: number;
      totalRegularPhotos: number;
      avgPhotosPerSession: number;
      photosWithLinkedPins: number;
    };
    wireBreakdown: {
      topWireTypes: { wireType: string; count: number; footage: number }[];
      topGauges: { gauge: string; count: number; footage: number }[];
    };
    dailyActivity: { date: string; count: number }[];
  }> {
    if (sessionIds.length === 0) {
      return {
        dataQuality: { totalFlaggedPins: 0, totalPins: 0, flagRate: 0, totalReviewResponses: 0, approvedCount: 0, flaggedCount: 0, dismissedDuplicateCount: 0 },
        aiScanner: null,
        photoInsights: { totalDetailShots: 0, totalRegularPhotos: 0, avgPhotosPerSession: 0, photosWithLinkedPins: 0 },
        wireBreakdown: { topWireTypes: [], topGauges: [] },
        dailyActivity: [],
      };
    }

    const sessionPhotoIds = db.select({ id: photos.id }).from(photos).where(inArray(photos.sessionId, sessionIds));

    const [pinStats] = await db.select({
      totalPins: count(),
      flaggedPins: sql<number>`count(*) filter (where ${pins.flagged} = true)`,
    }).from(pins).where(inArray(pins.photoId, sessionPhotoIds));

    const totalPins = Number(pinStats.totalPins) || 0;
    const totalFlaggedPins = Number(pinStats.flaggedPins) || 0;
    const flagRate = totalPins > 0 ? Math.round((totalFlaggedPins / totalPins) * 1000) / 10 : 0;

    const [reviewStats] = await db.select({
      total: count(),
      approved: sql<number>`count(*) filter (where ${reviewResponses.verdict} = 'approved')`,
      flagged: sql<number>`count(*) filter (where ${reviewResponses.verdict} = 'flagged')`,
    }).from(reviewResponses).where(inArray(reviewResponses.sessionId, sessionIds));

    const [dismissedStats] = await db.select({
      total: count(),
    }).from(dismissedDuplicates).where(inArray(dismissedDuplicates.sessionId, sessionIds));

    const [scanStats] = await db.select({
      total: count(),
      readable: sql<number>`count(*) filter (where ${scanResults.readable} = true)`,
    }).from(scanResults).where(inArray(scanResults.sessionId, sessionIds));

    const totalScans = Number(scanStats.total) || 0;
    const aiScanner = totalScans > 0 ? {
      totalScans,
      readableCount: Number(scanStats.readable) || 0,
      unreadableCount: totalScans - (Number(scanStats.readable) || 0),
    } : null;

    const [photoInsightsRaw] = await db.select({
      totalDetailShots: sql<number>`count(*) filter (where ${photos.isDetailShot} = true)`,
      totalRegularPhotos: sql<number>`count(*) filter (where ${photos.isDetailShot} = false or ${photos.isDetailShot} is null)`,
      totalPhotos: count(),
    }).from(photos).where(inArray(photos.sessionId, sessionIds));

    const totalPhotosCount = Number(photoInsightsRaw.totalPhotos) || 0;
    const avgPhotosPerSession = sessionIds.length > 0 ? Math.round((totalPhotosCount / sessionIds.length) * 10) / 10 : 0;

    const [linkedPinPhotos] = await db.select({
      count: sql<number>`count(distinct ${pins.photoId})`,
    }).from(pins)
      .innerJoin(photos, eq(pins.photoId, photos.id))
      .where(and(inArray(photos.sessionId, sessionIds), isNotNull(pins.entryId)));

    const topWireTypesRaw = await db.select({
      wireType: entries.wireType,
      count: count(),
      footage: sql<string>`COALESCE(SUM(${entries.footage}), 0)`,
    }).from(entries)
      .where(and(inArray(entries.sessionId, sessionIds), sql`${entries.wireType} IS NOT NULL AND ${entries.wireType} != ''`))
      .groupBy(entries.wireType)
      .orderBy(desc(count()))
      .limit(10);

    const topGaugesRaw = await db.select({
      gauge: entries.gauge,
      count: count(),
      footage: sql<string>`COALESCE(SUM(${entries.footage}), 0)`,
    }).from(entries)
      .where(and(inArray(entries.sessionId, sessionIds), sql`${entries.gauge} IS NOT NULL AND ${entries.gauge} != ''`))
      .groupBy(entries.gauge)
      .orderBy(desc(count()))
      .limit(10);

    // Entry timestamps are stored as UTC values in timestamp-without-time-zone
    // columns. Convert them to the user's local calendar before grouping so the
    // API dates use the same definition as the stats page heatmap.
    const activityDay = sql`((${entries.createdAt} AT TIME ZONE 'UTC') AT TIME ZONE ${timezone})::date`;
    const dailyActivityRaw = await db.select({
      date: sql<string>`to_char(${activityDay}, 'YYYY-MM-DD')`,
      count: count(),
    }).from(entries)
      .where(and(
        inArray(entries.sessionId, sessionIds),
        sql`${activityDay} >= ((CURRENT_TIMESTAMP AT TIME ZONE ${timezone})::date - INTERVAL '29 days')`,
      ))
      .groupBy(activityDay)
      .orderBy(activityDay);

    return {
      dataQuality: {
        totalFlaggedPins,
        totalPins,
        flagRate,
        totalReviewResponses: Number(reviewStats.total) || 0,
        approvedCount: Number(reviewStats.approved) || 0,
        flaggedCount: Number(reviewStats.flagged) || 0,
        dismissedDuplicateCount: Number(dismissedStats.total) || 0,
      },
      aiScanner,
      photoInsights: {
        totalDetailShots: Number(photoInsightsRaw.totalDetailShots) || 0,
        totalRegularPhotos: Number(photoInsightsRaw.totalRegularPhotos) || 0,
        avgPhotosPerSession,
        photosWithLinkedPins: Number(linkedPinPhotos.count) || 0,
      },
      wireBreakdown: {
        topWireTypes: topWireTypesRaw.map(w => ({
          wireType: w.wireType!,
          count: Number(w.count),
          footage: Number(w.footage),
        })),
        topGauges: topGaugesRaw.map(g => ({
          gauge: g.gauge!,
          count: Number(g.count),
          footage: Number(g.footage),
        })),
      },
      dailyActivity: dailyActivityRaw.map(d => ({
        date: d.date,
        count: Number(d.count),
      })),
    };
  }

  async getSharedSessionPerformance(userId: string): Promise<{
    sessionId: number;
    sessionName: string;
    contributors: {
      userId: string;
      username: string;
      entryCount: number;
      photoCount: number;
      reelCount: number;
      footage: number;
    }[];
  }[]> {
    const ownedSessions = await db.select({ id: countingSessions.id, name: countingSessions.name, ownerId: countingSessions.userId })
      .from(countingSessions)
      .where(and(eq(countingSessions.userId, userId), isNull(countingSessions.deletedAt)));

    const collabRows = await db.select({
      sessionId: sessionCollaborators.sessionId,
    }).from(sessionCollaborators)
      .where(eq(sessionCollaborators.userId, userId));

    const collabSessionIds = collabRows.map(c => c.sessionId);
    let collabSessions: { id: number; name: string; ownerId: string }[] = [];
    if (collabSessionIds.length > 0) {
      const rows = await db.select({ id: countingSessions.id, name: countingSessions.name, ownerId: countingSessions.userId })
        .from(countingSessions)
        .where(and(inArray(countingSessions.id, collabSessionIds), isNull(countingSessions.deletedAt)));
      collabSessions = rows;
    }

    const allSessionMap = new Map<number, { id: number; name: string; ownerId: string }>();
    for (const s of ownedSessions) allSessionMap.set(s.id, s);
    for (const s of collabSessions) allSessionMap.set(s.id, s);

    const allSessionIds = Array.from(allSessionMap.keys());
    if (allSessionIds.length === 0) return [];

    const collabCountRows = await db.select({
      sessionId: sessionCollaborators.sessionId,
      cnt: count(),
    }).from(sessionCollaborators)
      .where(inArray(sessionCollaborators.sessionId, allSessionIds))
      .groupBy(sessionCollaborators.sessionId);

    const sharedSessionIds = collabCountRows
      .filter(r => Number(r.cnt) > 0)
      .map(r => r.sessionId);

    if (sharedSessionIds.length === 0) return [];

    const allCollabs = await db.select().from(sessionCollaborators)
      .where(inArray(sessionCollaborators.sessionId, sharedSessionIds));

    const usernameMap = new Map<string, string>();
    for (const c of allCollabs) {
      if (c.username && !usernameMap.has(c.userId)) {
        usernameMap.set(c.userId, c.username);
      }
    }

    const ownerIds = Array.from(allSessionMap.values())
      .filter(s => sharedSessionIds.includes(s.id))
      .map(s => s.ownerId)
      .filter(uid => !usernameMap.has(uid));
    if (ownerIds.length > 0) {
      const uniqueOwnerIds = [...new Set(ownerIds)];
      const ownerPhotos = await db.select({ userId: photos.userId, uploadedBy: photos.uploadedBy })
        .from(photos)
        .where(and(inArray(photos.userId, uniqueOwnerIds), sql`${photos.uploadedBy} IS NOT NULL AND ${photos.uploadedBy} != ''`))
        .limit(uniqueOwnerIds.length);
      for (const p of ownerPhotos) {
        if (p.uploadedBy && !usernameMap.has(p.userId)) {
          usernameMap.set(p.userId, p.uploadedBy);
        }
      }
    }

    const entryContribs = await db.select({
      sessionId: entries.sessionId,
      eUserId: entries.userId,
      entryCount: count(),
      reelCount: sum(entries.reelCount),
      footage: sql<string>`COALESCE(SUM(${entries.footage}), 0)`,
    }).from(entries)
      .where(inArray(entries.sessionId, sharedSessionIds))
      .groupBy(entries.sessionId, entries.userId);

    const photoContribs = await db.select({
      sessionId: photos.sessionId,
      pUserId: photos.userId,
      photoCount: count(),
    }).from(photos)
      .where(inArray(photos.sessionId, sharedSessionIds))
      .groupBy(photos.sessionId, photos.userId);

    const results: {
      sessionId: number;
      sessionName: string;
      contributors: {
        userId: string;
        username: string;
        entryCount: number;
        photoCount: number;
        reelCount: number;
        footage: number;
      }[];
    }[] = [];

    for (const sId of sharedSessionIds) {
      const session = allSessionMap.get(sId);
      if (!session) continue;

      const contribMap = new Map<string, { userId: string; entryCount: number; photoCount: number; reelCount: number; footage: number }>();

      const addUser = (uid: string) => {
        if (!contribMap.has(uid)) {
          contribMap.set(uid, { userId: uid, entryCount: 0, photoCount: 0, reelCount: 0, footage: 0 });
        }
        return contribMap.get(uid)!;
      };

      addUser(session.ownerId);
      for (const c of allCollabs) {
        if (c.sessionId === sId) addUser(c.userId);
      }

      for (const e of entryContribs) {
        if (e.sessionId === sId) {
          const u = addUser(e.eUserId);
          u.entryCount = Number(e.entryCount);
          u.reelCount = Number(e.reelCount) || 0;
          u.footage = Number(e.footage);
        }
      }

      for (const p of photoContribs) {
        if (p.sessionId === sId) {
          const u = addUser(p.pUserId);
          u.photoCount = Number(p.photoCount);
        }
      }

      const contributors = Array.from(contribMap.values())
        .map(c => ({
          ...c,
          username: usernameMap.get(c.userId) || c.userId.slice(0, 8),
        }))
        .sort((a, b) => b.entryCount - a.entryCount || b.footage - a.footage);

      results.push({
        sessionId: sId,
        sessionName: session.name,
        contributors,
      });
    }

    return results;
  }

  async getRoleComparisonStats(userId: string): Promise<{
    Owner: { entries: number; footage: number; reels: number; photos: number };
    Editor: { entries: number; footage: number; reels: number; photos: number };
    Viewer: { entries: number; footage: number; reels: number; photos: number };
    currentUserRoles: string[];
  }> {
    const emptyResult = {
      Owner: { entries: 0, footage: 0, reels: 0, photos: 0 },
      Editor: { entries: 0, footage: 0, reels: 0, photos: 0 },
      Viewer: { entries: 0, footage: 0, reels: 0, photos: 0 },
      currentUserRoles: [] as string[],
    };

    const ownedSessions = await db.select({ id: countingSessions.id, ownerId: countingSessions.userId })
      .from(countingSessions)
      .where(and(eq(countingSessions.userId, userId), isNull(countingSessions.deletedAt)));

    const collabRows = await db.select({ sessionId: sessionCollaborators.sessionId })
      .from(sessionCollaborators)
      .where(eq(sessionCollaborators.userId, userId));

    const collabSessionIds = collabRows.map(c => c.sessionId);
    let collabSessions: { id: number; ownerId: string }[] = [];
    if (collabSessionIds.length > 0) {
      collabSessions = await db.select({ id: countingSessions.id, ownerId: countingSessions.userId })
        .from(countingSessions)
        .where(and(inArray(countingSessions.id, collabSessionIds), isNull(countingSessions.deletedAt)));
    }

    const allSessionMap = new Map<number, { id: number; ownerId: string }>();
    for (const s of ownedSessions) allSessionMap.set(s.id, s);
    for (const s of collabSessions) allSessionMap.set(s.id, s);

    const allSessionIds = Array.from(allSessionMap.keys());
    if (allSessionIds.length === 0) return emptyResult;

    const allCollabs = await db.select({
      sessionId: sessionCollaborators.sessionId,
      odUserId: sessionCollaborators.userId,
      role: sessionCollaborators.role,
    }).from(sessionCollaborators)
      .where(inArray(sessionCollaborators.sessionId, allSessionIds));

    const collabRoleMap = new Map<string, string>();
    for (const c of allCollabs) {
      collabRoleMap.set(`${c.sessionId}:${c.odUserId}`, c.role);
    }

    const determineRole = (contributorUserId: string, sessionId: number): "Owner" | "Editor" | "Viewer" => {
      const session = allSessionMap.get(sessionId);
      if (session && contributorUserId === session.ownerId) return "Owner";
      const collabRole = collabRoleMap.get(`${sessionId}:${contributorUserId}`);
      if (collabRole === "viewer") return "Viewer";
      return "Editor";
    };

    const currentUserRolesSet = new Set<string>();
    for (const sId of allSessionIds) {
      currentUserRolesSet.add(determineRole(userId, sId));
    }

    const result = {
      Owner: { entries: 0, footage: 0, reels: 0, photos: 0 },
      Editor: { entries: 0, footage: 0, reels: 0, photos: 0 },
      Viewer: { entries: 0, footage: 0, reels: 0, photos: 0 },
      currentUserRoles: Array.from(currentUserRolesSet),
    };

    const entryAgg = await db.select({
      sessionId: entries.sessionId,
      eUserId: entries.userId,
      entryCount: count(),
      reelCount: sum(entries.reelCount),
      footage: sql<string>`COALESCE(SUM(${entries.footage}), 0)`,
    }).from(entries)
      .where(inArray(entries.sessionId, allSessionIds))
      .groupBy(entries.sessionId, entries.userId);

    for (const e of entryAgg) {
      const role = determineRole(e.eUserId, e.sessionId);
      result[role].entries += Number(e.entryCount) || 0;
      result[role].reels += Number(e.reelCount) || 0;
      result[role].footage += Number(e.footage);
    }

    const photoAgg = await db.select({
      sessionId: photos.sessionId,
      pUserId: photos.userId,
      photoCount: count(),
    }).from(photos)
      .where(inArray(photos.sessionId, allSessionIds))
      .groupBy(photos.sessionId, photos.userId);

    for (const p of photoAgg) {
      const role = determineRole(p.pUserId, p.sessionId);
      result[role].photos += Number(p.photoCount) || 0;
    }

    return result;
  }

  async createFeedback(data: InsertFeedback): Promise<Feedback> {
    const [result] = await db.insert(feedback).values(data).returning();
    return result;
  }

  async listFeedback(): Promise<Feedback[]> {
    return db.select().from(feedback).orderBy(desc(feedback.createdAt));
  }

  async upsertScanResults(results: InsertScanResult[]): Promise<ScanResult[]> {
    if (!results.length) return [];
    return db.transaction(async (tx) => {
      const inserted: ScanResult[] = [];
      for (const r of results) {
        // Recheck ownership after the potentially long AI call. Hold both
        // records stable until commit so a concurrent move/delete cannot
        // invalidate the relationship between this check and the write.
        const [scope] = await tx.select({ pinId: pins.id, stickerGeometry: pins.stickerGeometry })
          .from(pins)
          .innerJoin(photos, eq(pins.photoId, photos.id))
          .where(and(eq(pins.id, r.pinId), eq(pins.photoId, r.photoId),
            eq(photos.sessionId, r.sessionId)))
          .for("share");
        if (!scope) throw new Error("Scan result ownership mismatch");
        if (r.geometryRevision !== null && r.geometryRevision !== undefined &&
            scope.stickerGeometry?.revision !== r.geometryRevision) {
          throw new Error("Sticker region changed while scan was running");
        }
        const [row] = await tx.insert(scanResults)
          .values(r)
          .onConflictDoUpdate({
            target: scanResults.pinId,
            setWhere: and(eq(scanResults.photoId, r.photoId), eq(scanResults.sessionId, r.sessionId)),
            set: {
              rawText: r.rawText,
              readable: r.readable,
              pinLabel: r.pinLabel,
              scannedBy: r.scannedBy,
              geometryRevision: r.geometryRevision,
              updatedAt: new Date(),
            },
          })
          .returning();
        if (!row) throw new Error("Scan result ownership mismatch");
        inserted.push(row);
      }
      return inserted;
    });
  }

  async getSessionScanResults(sessionId: number): Promise<ScanResult[]> {
    return db.select().from(scanResults)
      .where(eq(scanResults.sessionId, sessionId))
      .orderBy(desc(scanResults.createdAt));
  }

  async getPhotoScanResults(photoId: number): Promise<ScanResult[]> {
    return db.select().from(scanResults)
      .where(eq(scanResults.photoId, photoId))
      .orderBy(desc(scanResults.createdAt));
  }

  async deleteSessionScanResults(sessionId: number): Promise<void> {
    await db.delete(scanResults).where(eq(scanResults.sessionId, sessionId));
  }

  async getStorageUsageForUser(userId: string): Promise<{
    userBytes: number;
    userPhotoCount: number;
    userSessionCount: number;
    unknownSizeCount: number;
    pendingIntentCount: number;
    oldestIntentAgeMinutes: number | null;
  }> {
    const userSessionRows = await db.select({ id: countingSessions.id })
      .from(countingSessions)
      .where(eq(countingSessions.userId, userId));
    const userSessionIds = userSessionRows.map(r => r.id);

    let userBytes = 0;
    let userPhotoCount = 0;
    let unknownSizeCount = 0;
    if (userSessionIds.length > 0) {
      const userResult = await db.select({
        totalSize: sql<string>`coalesce(sum(${photos.fileSize}), 0)`,
        photoCount: sql<string>`count(*)`,
        unknownCount: sql<string>`count(*) filter (where ${photos.fileSize} is null)`,
      })
        .from(photos)
        .where(inArray(photos.sessionId, userSessionIds));
      userBytes = parseInt(userResult[0]?.totalSize || "0", 10);
      userPhotoCount = parseInt(userResult[0]?.photoCount || "0", 10);
      unknownSizeCount = parseInt(userResult[0]?.unknownCount || "0", 10);
    }

    const intentResult = await db.select({
      intentCount: sql<string>`count(*)`,
      oldestCreatedAt: sql<string | null>`min(${uploadIntents.createdAt})`,
    })
      .from(uploadIntents)
      .where(eq(uploadIntents.userId, userId));

    const pendingIntentCount = parseInt(intentResult[0]?.intentCount || "0", 10);
    const oldestRaw = intentResult[0]?.oldestCreatedAt ?? null;
    const oldestIntentAgeMinutes = oldestRaw
      ? Math.floor((Date.now() - new Date(oldestRaw).getTime()) / 60_000)
      : null;

    return {
      userBytes,
      userPhotoCount,
      userSessionCount: userSessionIds.length,
      unknownSizeCount,
      pendingIntentCount,
      oldestIntentAgeMinutes,
    };
  }

  async getGlobalStorageUsage(): Promise<{
    totalBytes: number;
    totalPhotoCount: number;
    distinctUserCount: number;
    stalledIntentCount: number;
    stalledIntentsByUser: Array<{
      userId: string;
      displayName: string;
      count: number;
      oldestAgeMinutes: number;
    }>;
  }> {
    const result = await db.select({
      totalSize: sql<string>`coalesce(sum(${photos.fileSize}), 0)`,
      photoCount: sql<string>`count(*)`,
      userCount: sql<string>`count(distinct ${countingSessions.userId})`,
    })
      .from(photos)
      .innerJoin(countingSessions, eq(photos.sessionId, countingSessions.id));

    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    const stalledResult = await db.select({
      stalledCount: sql<string>`count(*)`,
    })
      .from(uploadIntents)
      .where(lt(uploadIntents.createdAt, oneHourAgo));

    const perUserRows = await db.select({
      userId: uploadIntents.userId,
      firstName: users.firstName,
      lastName: users.lastName,
      email: users.email,
      intentCount: sql<string>`count(*)`,
      oldestCreatedAt: sql<string>`min(${uploadIntents.createdAt})`,
    })
      .from(uploadIntents)
      .leftJoin(users, eq(users.id, uploadIntents.userId))
      .where(lt(uploadIntents.createdAt, oneHourAgo))
      .groupBy(uploadIntents.userId, users.firstName, users.lastName, users.email)
      .orderBy(sql`count(*) desc`);

    const now = Date.now();
    const stalledIntentsByUser = perUserRows.map((row) => {
      const parts = [row.firstName, row.lastName].filter(Boolean);
      const displayName = parts.length > 0 ? parts.join(" ") : (row.email ?? row.userId);
      const oldestMs = row.oldestCreatedAt ? new Date(row.oldestCreatedAt).getTime() : now;
      return {
        userId: row.userId,
        displayName,
        count: parseInt(row.intentCount, 10),
        oldestAgeMinutes: Math.floor((now - oldestMs) / 60_000),
      };
    });

    return {
      totalBytes: parseInt(result[0]?.totalSize || "0", 10),
      totalPhotoCount: parseInt(result[0]?.photoCount || "0", 10),
      distinctUserCount: parseInt(result[0]?.userCount || "0", 10),
      stalledIntentCount: parseInt(stalledResult[0]?.stalledCount || "0", 10),
      stalledIntentsByUser,
    };
  }

  async clearStalledIntentsForUser(userId: string): Promise<number> {
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    const result = await db
      .delete(uploadIntents)
      .where(and(eq(uploadIntents.userId, userId), lt(uploadIntents.createdAt, oneHourAgo)));
    return result.rowCount ?? 0;
  }

  async createUserWireCatalog(data: InsertUserWireCatalog): Promise<UserWireCatalog> {
    const [result] = await db.insert(userWireCatalogs).values(data).returning();
    return result;
  }

  async createUserWireCatalogsBulk(data: InsertUserWireCatalog[]): Promise<UserWireCatalog[]> {
    if (data.length === 0) return [];
    return db.insert(userWireCatalogs).values(data).returning();
  }

  async getUserWireCatalogs(userId: string): Promise<UserWireCatalog[]> {
    return db.select().from(userWireCatalogs).where(eq(userWireCatalogs.userId, userId));
  }

  async deleteUserWireCatalog(id: number, userId: string): Promise<void> {
    await db.delete(userWireCatalogs).where(and(eq(userWireCatalogs.id, id), eq(userWireCatalogs.userId, userId)));
  }

  async getDismissedDuplicates(sessionId: number): Promise<string[]> {
    const rows = await db.select({ id: dismissedDuplicates.id, key: dismissedDuplicates.key })
      .from(dismissedDuplicates)
      .where(eq(dismissedDuplicates.sessionId, sessionId));

    // Lazy-migrate: normalize label||... keys that were stored before the aisle/section/label
    // upper-case+trim normalisation was applied in detectDuplicatePins (key format v1).
    const normalizedKeys = new Set<string>();
    const rowsToDelete: number[] = [];

    for (const row of rows) {
      const normalized = normalizeDismissedKey(row.key);
      if (normalized !== row.key) {
        if (normalizedKeys.has(normalized)) {
          // A row with the normalized key was already processed — this stale row is a duplicate.
          rowsToDelete.push(row.id);
        } else {
          try {
            await db.update(dismissedDuplicates).set({ key: normalized }).where(eq(dismissedDuplicates.id, row.id));
            normalizedKeys.add(normalized);
          } catch {
            // Update failed unexpectedly. Only drop this row if the normalized key is
            // already occupied in the DB (key-collision), so we never silently lose a
            // dismissal due to an unrelated DB error.
            const collision = await db.select({ id: dismissedDuplicates.id })
              .from(dismissedDuplicates)
              .where(and(eq(dismissedDuplicates.sessionId, sessionId), eq(dismissedDuplicates.key, normalized)))
              .limit(1)
              .catch(() => [] as { id: number }[]);
            if (collision.length > 0) {
              rowsToDelete.push(row.id);
            }
          }
        }
      } else {
        normalizedKeys.add(row.key);
      }
    }

    if (rowsToDelete.length > 0) {
      await db.delete(dismissedDuplicates).where(inArray(dismissedDuplicates.id, rowsToDelete));
    }

    return [...normalizedKeys];
  }

  async addDismissedDuplicate(sessionId: number, key: string): Promise<DismissedDuplicate> {
    const [result] = await db.insert(dismissedDuplicates)
      .values({ sessionId, key })
      .onConflictDoNothing()
      .returning();
    if (result) return result;
    // Row already existed — fetch and return the existing record.
    const [existing] = await db.select().from(dismissedDuplicates)
      .where(and(eq(dismissedDuplicates.sessionId, sessionId), eq(dismissedDuplicates.key, key)));
    return existing;
  }

  async addDismissedDuplicatesBulk(sessionId: number, keys: string[]): Promise<void> {
    if (keys.length === 0) return;
    await db.insert(dismissedDuplicates)
      .values(keys.map(key => ({ sessionId, key })))
      .onConflictDoNothing();
  }

  async removeDismissedDuplicate(sessionId: number, key: string): Promise<void> {
    await db.delete(dismissedDuplicates)
      .where(and(eq(dismissedDuplicates.sessionId, sessionId), eq(dismissedDuplicates.key, key)));
  }

  async getSessionReviewResponses(sessionId: number): Promise<ReviewResponse[]> {
    return db.select().from(reviewResponses)
      .where(eq(reviewResponses.sessionId, sessionId))
      .orderBy(desc(reviewResponses.createdAt));
  }

  async upsertReviewResponse(data: InsertReviewResponse): Promise<ReviewResponse> {
    // Fast path: atomic INSERT … ON CONFLICT DO UPDATE using the unique index
    // on (session_id, entry_id, user_id) defined in the schema.
    // Falls back to a serializable transaction when that index is absent in
    // the target DB (e.g. production where pre-existing duplicate rows
    // prevented the index from being applied via db:push).
    try {
      const [result] = await db.insert(reviewResponses)
        .values(data)
        .onConflictDoUpdate({
          target: [reviewResponses.sessionId, reviewResponses.entryId, reviewResponses.userId],
          set: { verdict: data.verdict, flagReason: data.flagReason ?? null, username: data.username ?? null },
        })
        .returning();
      return result;
    } catch (err: unknown) {
      // Detect the specific PostgreSQL error raised when ON CONFLICT specifies a
      // target that has no matching unique/exclusion constraint in the DB.
      // node-postgres surfaces the SQLSTATE as err.code; the relevant class is
      // "42xxx" (syntax/access-rule violations). We check the code first and
      // fall back to message text for drivers that don't expose a numeric code.
      const message = err instanceof Error ? err.message : String(err);
      const pgCode = (err as { code?: string }).code;
      const isConstraintMissing =
        (pgCode !== undefined ? /^42/.test(pgCode) : true) &&
        message.includes("no unique or exclusion constraint");
      if (!isConstraintMissing) throw err;
      // Unique index not yet present — fall back to a serializable transaction
      // so concurrent submissions for the same (session, entry, user) triple
      // cannot both observe "no row" and race to insert a duplicate.
      return db.transaction(async (tx) => {
        const existing = await tx.select().from(reviewResponses)
          .where(and(
            eq(reviewResponses.sessionId, data.sessionId),
            eq(reviewResponses.entryId, data.entryId),
            eq(reviewResponses.userId, data.userId),
          ));
        if (existing.length > 0) {
          const [result] = await tx.update(reviewResponses)
            .set({ verdict: data.verdict, flagReason: data.flagReason ?? null, username: data.username ?? null })
            .where(eq(reviewResponses.id, existing[0].id))
            .returning();
          return result;
        }
        const [result] = await tx.insert(reviewResponses).values(data).returning();
        return result;
      }, { isolationLevel: "serializable" });
    }
  }

  async deleteReviewResponse(sessionId: number, entryId: number, userId: string): Promise<void> {
    await db.delete(reviewResponses)
      .where(and(
        eq(reviewResponses.sessionId, sessionId),
        eq(reviewResponses.entryId, entryId),
        eq(reviewResponses.userId, userId),
      ));
  }

  async resolveReviewResponsesByEntry(sessionId: number, entryId: number): Promise<void> {
    await db.update(reviewResponses)
      .set({ verdict: "approved", flagReason: null })
      .where(and(
        eq(reviewResponses.sessionId, sessionId),
        eq(reviewResponses.entryId, entryId),
      ));
  }

  async createUploadIntent(objectPath: string, userId: string): Promise<void> {
    await db.insert(uploadIntents)
      .values({ objectPath: canonicalPhysicalObjectKey(objectPath), userId })
      .onConflictDoNothing();
  }

  async reservePhotoUploadIntent(objectPath: string, userId: string, reservedBytes: number): Promise<void> {
    await this.reservePhotoUploadIntents([{ objectPath, userId, reservedBytes }]);
  }

  async reservePhotoUploadIntents(reservations: PhotoUploadReservation[]): Promise<void> {
    if (reservations.length === 0) return;
    const userId = reservations[0].userId;
    if (reservations.some((item) =>
      item.userId !== userId ||
      !Number.isSafeInteger(item.reservedBytes) ||
      item.reservedBytes <= 0 ||
      item.reservedBytes > PHOTO_STORAGE_QUOTA_BYTES
    )) throw new Error("Invalid photo upload reservation");
    await db.transaction(async (tx) => {
      await assertPhotoStorageQuota(
        tx,
        userId,
        reservations.reduce((total, item) => total + item.reservedBytes, 0),
      );
      const intents = await tx.insert(uploadIntents)
        .values(reservations.map((item) => ({
          objectPath: canonicalPhysicalObjectKey(item.objectPath),
          userId,
          reservedBytes: item.reservedBytes,
        })))
        .onConflictDoNothing()
        .returning({ id: uploadIntents.id });
      if (intents.length !== reservations.length) throw new Error("Photo upload intent already exists");
    });
  }

  async assertPhotoStorageQuota(
    tx: PhotoQuotaTransaction,
    userId: string,
    additionalBytes: number,
    excludePhotoId?: number,
  ): Promise<void> {
    return assertPhotoStorageQuota(tx, userId, additionalBytes, excludePhotoId);
  }

  async resolveUploadIntent(objectPath: string): Promise<void> {
    await db.delete(uploadIntents).where(
      inArray(uploadIntents.objectPath, physicalObjectKeyAliases(objectPath)),
    );
  }

  async beginProfileImageReplacement(userId: string, imageType: ProfileImageType): Promise<number> {
    const [row] = await db.insert(profileImageRevisions)
      .values({ userId, imageType, revision: 1 })
      .onConflictDoUpdate({
        target: [profileImageRevisions.userId, profileImageRevisions.imageType],
        set: {
          revision: sql`${profileImageRevisions.revision} + 1`,
          updatedAt: new Date(),
        },
      })
      .returning({ revision: profileImageRevisions.revision });
    if (!row) throw new Error("Could not begin profile image replacement");
    return row.revision;
  }

  async completeProfileImageReplacement(
    userId: string,
    imageType: ProfileImageType,
    revision: number,
    objectPath: string,
  ): Promise<ProfileImageReplacementResult> {
    const physicalKey = canonicalPhysicalObjectKey(objectPath);
    return db.transaction(async (tx) => {
      const [version] = await tx.select()
        .from(profileImageRevisions)
        .where(and(
          eq(profileImageRevisions.userId, userId),
          eq(profileImageRevisions.imageType, imageType),
        ))
        .for("update");
      if (!version) throw new Error("Profile image replacement revision is missing");

      if (imageType === "avatar") {
        const [current] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
        if (!current) throw new Error("Profile image owner was not found");
        if (version.revision !== revision) {
          return { kind: "stale", currentKey: current.customAvatarKey ?? null, user: current };
        }
        const previousKey = current.customAvatarKey ?? null;
        const [user] = await tx.update(users)
          .set({ customAvatarKey: physicalKey, updatedAt: new Date() })
          .where(eq(users.id, userId))
          .returning();
        if (previousKey && canonicalPhysicalObjectKey(previousKey) !== physicalKey) {
          await tx.insert(profileImageCleanupJobs)
            .values({ objectPath: canonicalPhysicalObjectKey(previousKey), nextAttemptAt: new Date() })
            .onConflictDoNothing();
        }
        return { kind: "applied", currentKey: physicalKey, previousKey, user };
      }

      const [current] = await tx.select().from(userSettings).where(eq(userSettings.userId, userId)).for("update");
      const currentKey = current?.companyLogoKey ?? null;
      if (version.revision !== revision) {
        return { kind: "stale", currentKey, settings: current };
      }
      const [settings] = await tx.insert(userSettings)
        .values({ userId, companyLogoKey: physicalKey })
        .onConflictDoUpdate({
          target: userSettings.userId,
          set: { companyLogoKey: physicalKey, updatedAt: new Date() },
        })
        .returning();
      if (currentKey && canonicalPhysicalObjectKey(currentKey) !== physicalKey) {
        await tx.insert(profileImageCleanupJobs)
          .values({ objectPath: canonicalPhysicalObjectKey(currentKey), nextAttemptAt: new Date() })
          .onConflictDoNothing();
      }
      return { kind: "applied", currentKey: physicalKey, previousKey: currentKey, settings };
    });
  }

  async enqueueProfileImageCleanup(objectPath: string): Promise<void> {
    await db.insert(profileImageCleanupJobs)
      .values({
        objectPath: canonicalPhysicalObjectKey(objectPath),
        nextAttemptAt: new Date(),
      })
      .onConflictDoNothing();
  }

  async getDueProfileImageCleanupJobs(now = new Date()): Promise<ProfileImageCleanupJob[]> {
    return db.select()
      .from(profileImageCleanupJobs)
      .where(and(
        isNotNull(profileImageCleanupJobs.nextAttemptAt),
        lt(profileImageCleanupJobs.nextAttemptAt, new Date(now.getTime() + 1)),
      ))
      .orderBy(asc(profileImageCleanupJobs.nextAttemptAt), asc(profileImageCleanupJobs.id))
      .limit(PROFILE_IMAGE_CLEANUP_BATCH_SIZE);
  }

  async recordProfileImageCleanupFailure(job: ProfileImageCleanupJob, now = new Date()): Promise<void> {
    const retryCount = Math.min(PROFILE_IMAGE_CLEANUP_MAX_RETRIES, job.retryCount + 1);
    const delayMs = Math.min(60 * 60 * 1000, 60 * 1000 * 2 ** (retryCount - 1));
    await db.update(profileImageCleanupJobs)
      .set({
        retryCount,
        nextAttemptAt: retryCount >= PROFILE_IMAGE_CLEANUP_MAX_RETRIES
          ? null
          : new Date(now.getTime() + delayMs),
      })
      .where(and(
        eq(profileImageCleanupJobs.id, job.id),
        eq(profileImageCleanupJobs.retryCount, job.retryCount),
      ));
  }

  async deleteProfileImageCleanupJob(id: number): Promise<void> {
    await db.delete(profileImageCleanupJobs).where(eq(profileImageCleanupJobs.id, id));
  }

  async deleteProfileImageCleanupJobForKey(objectPath: string): Promise<void> {
    await db.delete(profileImageCleanupJobs).where(
      inArray(profileImageCleanupJobs.objectPath, physicalObjectKeyAliases(objectPath)),
    );
  }

  async getAllKnownStorageKeys(): Promise<Set<string>> {
    const keys = new Set<string>();
    const photoRows = await db
      .select({ key: photos.objectStorageKey })
      .from(photos)
      .where(isNotNull(photos.objectStorageKey));
    for (const row of photoRows) if (row.key) keys.add(canonicalPhysicalObjectKey(row.key));
    const logoRows = await db
      .select({ key: userSettings.companyLogoKey })
      .from(userSettings)
      .where(isNotNull(userSettings.companyLogoKey));
    for (const row of logoRows) if (row.key) keys.add(canonicalPhysicalObjectKey(row.key));
    const inventoryFiles = await db.select({ key: sessionInventoryFiles.objectPath })
      .from(sessionInventoryFiles);
    for (const row of inventoryFiles) if (row.key) keys.add(canonicalPhysicalObjectKey(row.key));
    return keys;
  }

  async isStorageKeyReferenced(key: string): Promise<boolean> {
    const aliases = physicalObjectKeyAliases(key);
    const [photoRows, logoRows, avatarRows, intentRows, inventoryRows] = await Promise.all([
      db.select({ id: photos.id })
        .from(photos)
        .where(inArray(photos.objectStorageKey, aliases))
        .limit(1),
      db.select({ userId: userSettings.userId })
        .from(userSettings)
        .where(inArray(userSettings.companyLogoKey, aliases))
        .limit(1),
      db.select({ id: users.id })
        .from(users)
        .where(inArray(users.customAvatarKey, aliases))
        .limit(1),
      db.select({ id: uploadIntents.id })
        .from(uploadIntents)
        .where(inArray(uploadIntents.objectPath, aliases))
        .limit(1),
      db.select({ sessionId: sessionInventoryFiles.sessionId })
        .from(sessionInventoryFiles)
        .where(inArray(sessionInventoryFiles.objectPath, aliases))
        .limit(1),
    ]);
    return photoRows.length > 0 || logoRows.length > 0 || avatarRows.length > 0 ||
      intentRows.length > 0 || inventoryRows.length > 0;
  }

  async getExpiredUploadIntents(olderThanMs: number): Promise<Pick<UploadIntent, "id" | "objectPath" | "userId" | "createdAt">[]> {
    const cutoff = new Date(Date.now() - olderThanMs);
    return db.select({ id: uploadIntents.id, objectPath: uploadIntents.objectPath, userId: uploadIntents.userId, createdAt: uploadIntents.createdAt })
      .from(uploadIntents)
      .where(and(
        lt(uploadIntents.createdAt, cutoff),
        sql`NOT EXISTS (
          SELECT 1 FROM ${photos}
          WHERE ${photos.objectStorageKey} = ${uploadIntents.objectPath}
             OR ${photos.objectStorageKey} = CASE
               WHEN ${uploadIntents.objectPath} LIKE '/objects/%'
                 THEN substring(${uploadIntents.objectPath} FROM 9)
               ELSE '/objects' || ${uploadIntents.objectPath}
             END
        )`,
      ));
  }

  async deleteUploadIntents(ids: number[]): Promise<void> {
    if (ids.length === 0) return;
    await db.delete(uploadIntents).where(inArray(uploadIntents.id, ids));
  }

  async getAiModelSettings(): Promise<{
    scanModelId: string;
    helpChatModelId: string;
    updatedBy: string | null;
    updatedAt: Date | null;
  }> {
    const [row] = await db.select()
      .from(aiModelSettings)
      .where(eq(aiModelSettings.id, 1))
      .limit(1);
    if (row) {
      return {
        scanModelId: row.scanModelId,
        helpChatModelId: row.helpChatModelId,
        updatedBy: row.updatedBy ?? null,
        updatedAt: row.updatedAt ?? null,
      };
    }
    const defaults = getDefaultAiModelSelections();
    return {
      scanModelId: defaults.scanModelId,
      helpChatModelId: defaults.helpChatModelId,
      updatedBy: null,
      updatedAt: null,
    };
  }

  async upsertAiModelSettings(data: {
    scanModelId: string;
    helpChatModelId: string;
    updatedBy?: string | null;
  }): Promise<AiModelSettings> {
    const now = new Date();
    const [row] = await db.insert(aiModelSettings)
      .values({
        id: 1,
        scanModelId: data.scanModelId,
        helpChatModelId: data.helpChatModelId,
        updatedBy: data.updatedBy ?? null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: aiModelSettings.id,
        set: {
          scanModelId: data.scanModelId,
          helpChatModelId: data.helpChatModelId,
          updatedBy: data.updatedBy ?? null,
          updatedAt: now,
        },
      })
      .returning();
    return row;
  }
}

export const storage = new DatabaseStorage();

// In-process observability for atomicCreatePin retry events.
// Per-minute rolling buckets (up to 60 kept) let operators spot contention
// trends without parsing raw server logs. Lifetime totals let them see the
// overall picture since the last restart or manual reset.

interface PinRetryBucket {
  minute: number; // Unix ms, floored to the minute boundary
  commitRetries: number;
  draftRetries: number;
}

const PIN_RETRY_BUCKETS: PinRetryBucket[] = [];
const MAX_PIN_RETRY_BUCKETS = 60; // 1 hour of per-minute history

export const pinRetryStats = {
  commitRetries: 0,
  draftRetries: 0,
  since: new Date().toISOString(),
};

function recordPinRetry(path: "commit" | "draft"): void {
  const now = Date.now();
  const minute = Math.floor(now / 60_000) * 60_000;

  // Prune buckets outside the rolling 1-hour window.
  const cutoff = now - 60 * 60_000;
  while (PIN_RETRY_BUCKETS.length > 0 && PIN_RETRY_BUCKETS[0].minute < cutoff) {
    PIN_RETRY_BUCKETS.shift();
  }

  // Find or create the current-minute bucket.
  let bucket = PIN_RETRY_BUCKETS[PIN_RETRY_BUCKETS.length - 1];
  if (!bucket || bucket.minute !== minute) {
    bucket = { minute, commitRetries: 0, draftRetries: 0 };
    PIN_RETRY_BUCKETS.push(bucket);
    if (PIN_RETRY_BUCKETS.length > MAX_PIN_RETRY_BUCKETS) {
      PIN_RETRY_BUCKETS.shift();
    }
  }

  if (path === "commit") {
    bucket.commitRetries++;
    pinRetryStats.commitRetries++;
  } else {
    bucket.draftRetries++;
    pinRetryStats.draftRetries++;
  }
}

export function getPinRetryBuckets(): PinRetryBucket[] {
  const cutoff = Date.now() - 60 * 60_000;
  return PIN_RETRY_BUCKETS.filter(b => b.minute >= cutoff);
}

export function resetPinRetryStats(): void {
  PIN_RETRY_BUCKETS.length = 0;
  pinRetryStats.commitRetries = 0;
  pinRetryStats.draftRetries = 0;
  pinRetryStats.since = new Date().toISOString();
}
