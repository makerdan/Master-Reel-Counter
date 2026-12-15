export { accountRoleEnum, users } from "./models/auth";
import { users as authUsers } from "./models/auth";
import { sql } from "drizzle-orm";
import {
  pgTable,
  text,
  varchar,
  serial,
  integer,
  real,
  doublePrecision,
  bigint,
  jsonb,
  timestamp,
  boolean,
  uniqueIndex,
  index,
  foreignKey,
  check,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";
import type { GreenStickerGeometry } from "./greenStickerGeometry";
import type { ScannerApplyJobItem } from "./scannerApply";

// ─── Table relationships overview ────────────────────────────────────────────
//
// folders
//   └─ countingSessions (folderId → folders.id, SET NULL on delete)
//        ├─ sessionCollaborators (sessionId → countingSessions.id, CASCADE)
//        ├─ sessionInviteLinks   (sessionId → countingSessions.id, CASCADE)
//        ├─ activityLogs         (sessionId → countingSessions.id, CASCADE)
//        ├─ comments             (sessionId → countingSessions.id, CASCADE)
//        ├─ scanResults          (sessionId → countingSessions.id, CASCADE)
//        ├─ dismissedDuplicates  (sessionId → countingSessions.id, CASCADE)
//        ├─ reviewResponses      (sessionId → countingSessions.id, CASCADE)
//        └─ photos (sessionId → countingSessions.id, CASCADE)
//             ├─ photos.parentPhotoId → photos.id (SET NULL) — detail-shot link (see below)
//             ├─ pins  (photoId → photos.id, CASCADE)
//             │    └─ pins.entryId → entries.id (SET NULL) — pin committed once entry saved
//             └─ entries (photoId → photos.id, SET NULL)
//
// Detail-shot pattern: a "detail shot" is a close-up photo taken to clarify a
// specific reel on a wider overview photo. photos.isDetailShot = true on the
// close-up; photos.parentPhotoId points back to the overview photo it belongs
// to; photos.linkedPinLabel names the pin on the overview that this detail
// shot resolves. When an entry is saved for a detail shot, storage
// automatically finds the matching pin on the parent photo and sets its
// entryId (resolveParentPinForDetailShot), completing the pin-entry link.
//
// ─────────────────────────────────────────────────────────────────────────────

export const folders = pgTable("folders", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").notNull(),
  name: text("name").notNull(),
  parentFolderId: integer("parent_folder_id"),
  trashedFromParentFolderId: integer("trashed_from_parent_folder_id"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  deletedAt: timestamp("deleted_at"),
}, (table) => [
  index("folders_user_id_idx").on(table.userId),
]);

// status: "active" | "completed" — toggled by the user; drives badge display
//   and stats bucketing. Enforced by a DB CHECK constraint.
// isLocked: prevents entry edits when true; the owner can still unlock.
// deletedAt: soft-delete timestamp. NULL = live session; non-NULL = in trash.
//   Sessions with deletedAt older than the configured retention window are
//   permanently purged by a scheduled job (getExpiredTrashSessions).
// lastPhotoIndex: monotonically increasing counter used to generate sequential
//   "Photo #N" labels; incremented on each photo upload, never decremented.
export const countingSessions = pgTable("counting_sessions", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").notNull(),
  folderId: integer("folder_id").references(() => folders.id, { onDelete: "set null" }),
  name: text("name").notNull(),
  location: text("location"),
  description: text("description"),
  status: text("status").notNull().default("active"),
  isLocked: boolean("is_locked").default(false).notNull(),
  startedAt: timestamp("started_at").defaultNow().notNull(),
  lastUpdatedAt: timestamp("last_updated_at").defaultNow().notNull(),
  completedAt: timestamp("completed_at"),
  lastPhotoIndex: integer("last_photo_index").default(0),
  deletedAt: timestamp("deleted_at"),
  // trashedFromFolderId: snapshot of the folderId at the moment a folder was
  // soft-deleted. Set on sessions when their parent folder is trashed (before
  // folderId is nulled out). Cleared and folderId restored when the folder is
  // un-trashed. No FK — the folder row may itself be permanently deleted later.
  trashedFromFolderId: integer("trashed_from_folder_id"),
  // reviewCohort: JSON-encoded sorted array of { userId, username } objects.
  // Set once (server-side) when the first review response is submitted for this
  // session. All clients read this value so every reviewer computes identical
  // entry→reviewer mappings regardless of join timing.
  reviewCohort: text("review_cohort"),
}, (table) => [
  index("counting_sessions_user_id_idx").on(table.userId),
  check("counting_sessions_status_check", sql`${table.status} IN ('active', 'completed')`),
]);

// isDetailShot / parentPhotoId / linkedPinLabel:
//   These three fields together implement the detail-shot feature. See the
//   table relationships overview at the top of this file for the full pattern.
//   parentPhotoId is a self-referential FK (SET NULL on delete) so removing the
//   overview photo demotes the detail shot to a standalone photo rather than
//   cascading a delete.
// pinScale: user-controlled zoom factor for the pin overlay canvas (default 1×).
// rotation: degrees clockwise applied in the UI (0, 90, 180, 270).
export const photos = pgTable("photos", {
  id: serial("id").primaryKey(),
  sessionId: integer("session_id").notNull().references(() => countingSessions.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull(),
  registrationKey: varchar("registration_key", { length: 128 }),
  uploadedBy: text("uploaded_by"),
  objectStorageKey: text("object_storage_key").notNull(),
  originalFilename: text("original_filename"),
  mimeType: text("mime_type"),
  width: integer("width"),
  height: integer("height"),
  exifTimestamp: timestamp("exif_timestamp"),
  exifGps: text("exif_gps"),
  rotation: integer("rotation").default(0),
  aisle: text("aisle"),
  section: text("section"),
  notes: text("notes"),
  isDetailShot: boolean("is_detail_shot").default(false),
  isAlternateViewpoint: boolean("is_alternate_viewpoint").notNull().default(false),
  parentPhotoId: integer("parent_photo_id"),
  linkReason: text("link_reason"),
  linkedPinLabel: text("linked_pin_label"),
  intentionalUnassigned: boolean("intentional_unassigned").notNull().default(false),
  pinScale: real("pin_scale").default(1),
  fileSize: integer("file_size"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("photos_session_id_idx").on(table.sessionId),
  index("photos_parent_photo_id_idx").on(table.parentPhotoId),
  index("photos_object_storage_key_idx").on(table.objectStorageKey),
  uniqueIndex("photos_session_registration_key_unique").on(table.sessionId, table.registrationKey),
  foreignKey({ columns: [table.parentPhotoId], foreignColumns: [table.id] }).onDelete("set null"),
]);

export const entries = pgTable("entries", {
  id: serial("id").primaryKey(),
  sessionId: integer("session_id").notNull().references(() => countingSessions.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull(),
  photoId: integer("photo_id").references(() => photos.id, { onDelete: "set null" }),
  aisle: text("aisle").notNull(),
  section: text("section").notNull(),
  position: text("position"),
  clientOperationId: varchar("client_operation_id", { length: 128 }),
  palletId: text("pallet_id"),
  reelTag: text("reel_tag"),
  wireType: text("wire_type"),
  gauge: text("gauge"),
  footage: integer("footage"),
  reelCount: integer("reel_count").default(1),
  color: text("color"),
  manufacturer: text("manufacturer"),
  notes: text("notes"),
  conductors: text("conductors"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  index("entries_session_id_idx").on(table.sessionId),
  index("entries_photo_id_idx").on(table.photoId),
  uniqueIndex("entries_session_user_operation_id_unique").on(
    table.sessionId,
    table.userId,
    table.clientOperationId,
  ),
]);

// Pins are positioned markers overlaid on a photo (xPercent/yPercent are 0–100
// relative to the image dimensions). A pin starts "uncommitted" (entryId IS
// NULL) and becomes committed once the user saves an inventory entry for it.
// Uncommitted pins appear in the "incomplete pins" count and alert badge.
// flagged / flagReason: a reviewer can flag a pin for follow-up; flagged pins
//   with no entryId are surfaced in the data-quality stats dashboard.
export const pins = pgTable("pins", {
  id: serial("id").primaryKey(),
  photoId: integer("photo_id").notNull().references(() => photos.id, { onDelete: "cascade" }),
  entryId: integer("entry_id").references(() => entries.id, { onDelete: "set null" }),
  parentPinId: integer("parent_pin_id"),
  xPercent: real("x_percent").notNull(),
  yPercent: real("y_percent").notNull(),
  label: text("label"),
  reelCount: integer("reel_count").default(1),
  wireDetails: text("wire_details"),
  vendorCode: text("vendor_code"),
  // Per-reel base feet; entry totals need not divide evenly by the reel count.
  footage: doublePrecision("footage"),
  flagged: boolean("flagged").default(false),
  flagReason: text("flag_reason"),
  draftClientId: text("draft_client_id"),
  stickerGeometry: jsonb("sticker_geometry").$type<GreenStickerGeometry>(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  index("pins_photo_id_idx").on(table.photoId),
  index("pins_entry_id_idx").on(table.entryId),
  index("pins_parent_pin_id_idx").on(table.parentPinId),
  index("pins_label_idx").on(table.label),
  foreignKey({ columns: [table.parentPinId], foreignColumns: [table.id] }).onDelete("set null"),
  // Prevents duplicate labels on the same photo. NULL labels (draft pins) are
  // considered distinct in PostgreSQL unique indexes so multiple draft pins per
  // photo are still allowed.
  uniqueIndex("pins_photo_label_unique").on(table.photoId, table.label),
  // Stable per-row upsert key for draft pins. PostgreSQL unique indexes treat
  // NULLs as distinct, so rows with draftClientId=NULL are never constrained.
  uniqueIndex("pins_photo_draft_client_id_unique").on(table.photoId, table.draftClientId),
]);


export const sessionCollaborators = pgTable("session_collaborators", {
  id: serial("id").primaryKey(),
  sessionId: integer("session_id").notNull().references(() => countingSessions.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull(),
  username: text("username"),
  role: text("role").notNull().default("editor"),
  addedAt: timestamp("added_at").defaultNow().notNull(),
}, (table) => [
  index("session_collaborators_session_id_idx").on(table.sessionId),
  check("session_collaborators_role_check", sql`${table.role} IN ('owner', 'editor', 'viewer')`),
]);

export const sessionInviteLinks = pgTable("session_invite_links", {
  id: serial("id").primaryKey(),
  sessionId: integer("session_id").notNull().references(() => countingSessions.id, { onDelete: "cascade" }),
  token: varchar("token").notNull().unique(),
  createdBy: varchar("created_by").notNull(),
  isActive: boolean("is_active").notNull().default(true),
  usedCount: integer("used_count").default(0).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  expiresAt: timestamp("expires_at"),
}, (table) => [
  index("session_invite_links_session_id_idx").on(table.sessionId),
]);

// A guest is never an account. Keep attribution after its browser secret expires.
export const sessionGuests = pgTable("session_guests", {
  id: varchar("id").primaryKey(),
  sessionId: integer("session_id").notNull().references(() => countingSessions.id, { onDelete: "cascade" }),
  inviteId: integer("invite_id").notNull().references(() => sessionInviteLinks.id, { onDelete: "cascade" }),
  displayName: varchar("display_name", { length: 80 }).notNull(),
  credentialHash: varchar("credential_hash", { length: 64 }).unique(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("session_guests_session_idx").on(table.sessionId),
]);

export const userSettingsColumns = () => ({
  id: serial("id").primaryKey(),
  userId: varchar("user_id").notNull().unique(),
  encodingEnabled: boolean("encoding_enabled").notNull().default(false),
  encryptionKey: text("encryption_key"),
  encryptionSalt: text("encryption_salt"),
  defaultExportFormat: varchar("default_export_format", { length: 10 }).notNull().default("pdf"),
  companyName: text("company_name"),
  companyLogoKey: text("company_logo_key"),
  exportFooterText: text("export_footer_text"),
  photoQuality: integer("photo_quality").notNull().default(95),
  useReceivingQuality: boolean("use_receiving_quality").notNull().default(true),
  receivingPhotoQuality: integer("receiving_photo_quality").notNull().default(40),
  useOnFloorQuality: boolean("use_on_floor_quality").notNull().default(true),
  onFloorPhotoQuality: integer("on_floor_photo_quality").notNull().default(40),
  defaultAislePrefix: text("default_aisle_prefix"),
  sectionAdvanceStep: integer("section_advance_step").notNull().default(1),
  defaultUnit: varchar("default_unit", { length: 10 }).notNull().default("feet"),
  defaultTheme: varchar("default_theme", { length: 10 }).notNull().default("system"),
  thumbnailSize: varchar("thumbnail_size", { length: 10 }).notNull().default("medium"),
  largerTouchTargets: boolean("larger_touch_targets").notNull().default(false),
  textSize: varchar("text_size", { length: 20 }).notNull().default("default"),
  timezone: varchar("timezone", { length: 50 }).notNull().default("America/Chicago"),
  customVendorCodes: text("custom_vendor_codes").array().notNull().default(sql`'{}'::text[]`),
  autoLinkChildPins: boolean("auto_link_child_pins").notNull().default(false),
  helpGuideVersion: integer("help_guide_revision").notNull().default(0),
  helpGuideCompletedAt: timestamp("help_guide_completed_at"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const userSettings = pgTable("user_settings", userSettingsColumns(), (table) => [
  index("user_settings_user_id_idx").on(table.userId),
]);

export const activityLogs = pgTable("activity_logs", {
  id: serial("id").primaryKey(),
  sessionId: integer("session_id").notNull().references(() => countingSessions.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull(),
  username: text("username"),
  action: text("action").notNull(),
  entityType: text("entity_type"),
  entityId: integer("entity_id"),
  details: text("details"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("activity_logs_session_id_idx").on(table.sessionId),
  index("activity_logs_user_id_idx").on(table.userId),
]);

export const comments = pgTable("comments", {
  id: serial("id").primaryKey(),
  sessionId: integer("session_id").notNull().references(() => countingSessions.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull(),
  username: text("username"),
  entryId: integer("entry_id").references(() => entries.id, { onDelete: "cascade" }),
  photoId: integer("photo_id").references(() => photos.id, { onDelete: "cascade" }),
  parentCommentId: integer("parent_comment_id"),
  text: text("text").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  index("comments_session_id_idx").on(table.sessionId),
  index("comments_entry_id_idx").on(table.entryId),
  index("comments_photo_id_idx").on(table.photoId),
  foreignKey({ columns: [table.parentCommentId], foreignColumns: [table.id] }).onDelete("cascade"),
]);

export const insertFolderSchema = createInsertSchema(folders).omit({
  id: true,
  createdAt: true,
  deletedAt: true,
});

export const insertSessionSchema = createInsertSchema(countingSessions).omit({
  id: true,
  startedAt: true,
  lastUpdatedAt: true,
  completedAt: true,
  deletedAt: true,
}).extend({
  name: z.string()
    .trim()
    .min(1, "Session name is required")
    .max(500, "Session name must be 500 characters or fewer"),
});

export const SESSION_VALIDATION_ERROR_CODE = "SESSION_VALIDATION_ERROR";

export const insertPhotoSchema = createInsertSchema(photos).omit({
  id: true,
  createdAt: true,
});

export const insertPhotoBodySchema = insertPhotoSchema.pick({
  registrationKey: true,
  objectStorageKey: true,
  originalFilename: true,
  mimeType: true,
  fileSize: true,
  aisle: true,
  section: true,
  notes: true,
  isDetailShot: true,
  isAlternateViewpoint: true,
  parentPhotoId: true,
  linkedPinLabel: true,
  linkReason: true,
  rotation: true,
  pinScale: true,
  width: true,
  height: true,
  exifTimestamp: true,
  exifGps: true,
}).extend({
  objectStorageKey: z.string().regex(
    /^\/uploads\/[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/,
    "Must be a direct-upload path within /uploads",
  ),
  autoSection: z.boolean().optional(),
  autoSectionStep: z.number().int().min(1).max(100).optional(),
});

export const insertEntrySchema = createInsertSchema(entries).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertPinSchema = createInsertSchema(pins).omit({
  id: true,
  updatedAt: true,
});


export const insertCollaboratorSchema = createInsertSchema(sessionCollaborators).omit({
  id: true,
  addedAt: true,
});

export const insertInviteLinkSchema = createInsertSchema(sessionInviteLinks).omit({
  id: true,
  createdAt: true,
});

export type InsertFolder = z.infer<typeof insertFolderSchema>;
export type Folder = typeof folders.$inferSelect;
export type InsertSession = z.infer<typeof insertSessionSchema>;
export type Session = typeof countingSessions.$inferSelect;
export type InsertPhoto = z.infer<typeof insertPhotoSchema>;
export type Photo = typeof photos.$inferSelect;
export type InsertEntry = z.infer<typeof insertEntrySchema>;
export type Entry = typeof entries.$inferSelect;
export type InsertPin = z.infer<typeof insertPinSchema>;
export type Pin = typeof pins.$inferSelect;

export type InsertCollaborator = z.infer<typeof insertCollaboratorSchema>;
export type Collaborator = typeof sessionCollaborators.$inferSelect;
export type InsertInviteLink = z.infer<typeof insertInviteLinkSchema>;
export type InviteLink = typeof sessionInviteLinks.$inferSelect;

export const insertActivityLogSchema = createInsertSchema(activityLogs).omit({
  id: true,
  createdAt: true,
});

export const insertCommentSchema = createInsertSchema(comments).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type UserSettings = typeof userSettings.$inferSelect;
export type InsertActivityLog = z.infer<typeof insertActivityLogSchema>;
export type ActivityLog = typeof activityLogs.$inferSelect;
export type InsertComment = z.infer<typeof insertCommentSchema>;
export type Comment = typeof comments.$inferSelect;

export const feedback = pgTable("feedback", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").notNull(),
  topic: text("topic").notNull(),
  message: text("message").notNull(),
  page: text("page"),
  status: text("status").notNull().default("PENDING"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  check("feedback_status_check", sql`${table.status} IN ('PENDING', 'REVIEWED', 'RESOLVED')`),
]);

export const insertFeedbackSchema = createInsertSchema(feedback).omit({
  id: true,
  createdAt: true,
  status: true,
});

export type Feedback = typeof feedback.$inferSelect;
export type InsertFeedback = z.infer<typeof insertFeedbackSchema>;

export const scanResults = pgTable("scan_results", {
  id: serial("id").primaryKey(),
  sessionId: integer("session_id").notNull().references(() => countingSessions.id, { onDelete: "cascade" }),
  photoId: integer("photo_id").notNull().references(() => photos.id, { onDelete: "cascade" }),
  pinId: integer("pin_id").notNull().unique().references(() => pins.id, { onDelete: "cascade" }),
  pinLabel: text("pin_label"),
  rawText: text("raw_text"),
  readable: boolean("readable").default(false),
  scannedBy: varchar("scanned_by"),
  geometryRevision: text("geometry_revision"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  index("scan_results_session_id_idx").on(table.sessionId),
  index("scan_results_photo_id_idx").on(table.photoId),
]);

export const insertScanResultSchema = createInsertSchema(scanResults).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export type ScanResult = typeof scanResults.$inferSelect;
export type InsertScanResult = z.infer<typeof insertScanResultSchema>;

export const dismissedDuplicates = pgTable("dismissed_duplicates", {
  id: serial("id").primaryKey(),
  sessionId: integer("session_id").notNull().references(() => countingSessions.id, { onDelete: "cascade" }),
  key: text("key").notNull(),
  dismissedAt: timestamp("dismissed_at").defaultNow().notNull(),
}, (table) => [
  index("dismissed_duplicates_session_id_idx").on(table.sessionId),
  index("dismissed_duplicates_key_idx").on(table.key),
  uniqueIndex("dismissed_duplicates_session_key_uniq").on(table.sessionId, table.key),
]);

export type DismissedDuplicate = typeof dismissedDuplicates.$inferSelect;

export const userWireCatalogs = pgTable("user_wire_categories", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").notNull(),
  catalog: text("catalog").notNull(),
  vendor: text("vendor").notNull(),
  reelLength: integer("reel_length").notNull(),
  description: text("description"),
  color: text("color"),
  jacketType: text("jacket_type"),
  conductors: text("conductors"),
  groundSize: text("ground_size"),
  wireType: text("wire_type"),
}, (table) => [
  index("user_wire_categories_user_id_idx").on(table.userId),
]);

export const insertUserWireCatalogSchema = createInsertSchema(userWireCatalogs).omit({
  id: true,
});

export type UserWireCatalog = typeof userWireCatalogs.$inferSelect;
export type InsertUserWireCatalog = z.infer<typeof insertUserWireCatalogSchema>;

export const sharedWireCatalogs = pgTable("shared_wire_catalogs", {
  id: serial("id").primaryKey(),
  catalog: text("catalog").notNull(),
  vendor: text("vendor").notNull(),
  reelLength: integer("reel_length").notNull(),
  description: text("description"),
  color: text("color"),
  jacketType: text("jacket_type"),
  conductors: text("conductors"),
  groundSize: text("ground_size"),
  wireType: text("wire_type"),
  createdBy: varchar("created_by").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("shared_wire_catalogs_identity_unique").on(table.vendor, table.catalog),
  check("shared_wire_catalogs_codes_check", sql`${table.vendor} ~ '^[A-Z0-9]{1,32}$' AND ${table.catalog} ~ '^[A-Z0-9]{1,128}$'`),
  check("shared_wire_catalogs_length_check", sql`${table.reelLength} > 0`),
  check("shared_wire_catalogs_fields_check", sql`char_length(${table.description}) <= 1000 AND char_length(${table.color}) <= 64 AND char_length(${table.jacketType}) <= 128 AND char_length(${table.conductors}) <= 64 AND char_length(${table.groundSize}) <= 64 AND char_length(${table.wireType}) <= 128`),
]);

const sharedOptionalText = (max: number) => z.string().trim().max(max).nullable().optional();
export const insertSharedWireCatalogBodySchema = z.object({
  catalog: z.string().trim().min(1).max(128),
  vendor: z.string().trim().min(1).max(32),
  reelLength: z.number().finite().int().positive().max(2147483647),
  description: sharedOptionalText(1000),
  color: sharedOptionalText(64),
  jacketType: sharedOptionalText(128),
  conductors: sharedOptionalText(64),
  groundSize: sharedOptionalText(64),
  wireType: sharedOptionalText(128),
}).strict();
export type SharedWireCatalog = typeof sharedWireCatalogs.$inferSelect;
export type InsertSharedWireCatalog = typeof sharedWireCatalogs.$inferInsert;

export const reviewResponses = pgTable("review_responses", {
  id: serial("id").primaryKey(),
  sessionId: integer("session_id").notNull().references(() => countingSessions.id, { onDelete: "cascade" }),
  entryId: integer("entry_id").notNull().references(() => entries.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull(),
  username: text("username"),
  verdict: text("verdict").notNull(),
  flagReason: text("flag_reason"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("review_responses_session_entry_user_idx").on(table.sessionId, table.entryId, table.userId),
  index("review_responses_session_id_idx").on(table.sessionId),
  index("review_responses_entry_id_idx").on(table.entryId),
  check("review_responses_verdict_check", sql`${table.verdict} IN ('approved', 'flagged')`),
]);

export const insertReviewResponseSchema = createInsertSchema(reviewResponses).omit({
  id: true,
  createdAt: true,
});

export type ReviewResponse = typeof reviewResponses.$inferSelect;
export type InsertReviewResponse = z.infer<typeof insertReviewResponseSchema>;

export type PhotoUndoRestoreMetadata = {
  version: 1;
  deletedPhotoId: number;
  sessionId: number;
  detailPhotoIds: number[];
};

// upload_intents: records each file written to object storage by
// POST /api/uploads/direct. The row is deleted when the corresponding
// POST /api/sessions/:id/photos creates the photo DB record (via
// atomicCreatePhoto). Any row older than 24 h with no matching photos row
// is treated as orphaned and cleaned up by the hourly purge job.
export const uploadIntents = pgTable("upload_intents", {
  id: serial("id").primaryKey(),
  objectPath: text("object_path").notNull().unique(),
  userId: varchar("user_id").notNull(),
  guestId: varchar("guest_id"),
  sessionId: integer("session_id"),
  reservedBytes: integer("reserved_bytes"),
  expiresAt: timestamp("expires_at"),
  restoreMetadata: jsonb("restore_metadata").$type<PhotoUndoRestoreMetadata | null>(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("upload_intents_created_at_idx").on(table.createdAt),
  index("upload_intents_user_id_idx").on(table.userId),
]);

export type UploadIntent = typeof uploadIntents.$inferSelect;

export const storageCleanupRetries = pgTable("storage_cleanup_retries", {
  objectPath: text("object_path").primaryKey(),
  attemptCount: integer("attempt_count").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at").defaultNow().notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  index("storage_cleanup_retries_next_attempt_at_idx").on(table.nextAttemptAt),
]);

export type StorageCleanupRetry = typeof storageCleanupRetries.$inferSelect;

export const sessionInventoryFiles = pgTable("session_inventory_files", {
  sessionId: integer("session_id").primaryKey().references(() => countingSessions.id, { onDelete: "cascade" }),
  objectPath: text("object_path").notNull().unique(),
  originalFilename: text("original_filename").notNull(),
  fileSize: integer("file_size").notNull(),
  updatedByUserId: varchar("updated_by_user_id"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export type SessionInventoryFile = typeof sessionInventoryFiles.$inferSelect;

// Export bytes stay in private object storage, never in this metadata table.
export const pdfExportJobs = pgTable("pdf_export_jobs", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  sessionId: integer("session_id").notNull(),
  state: text("state").notNull().default("queued"),
  runner: text("runner"),
  objectPath: text("object_path"),
  storedBytes: bigint("stored_bytes", { mode: "number" }).notNull().default(0),
  reservedBytes: bigint("reserved_bytes", { mode: "number" }).notNull().default(0),
  payload: jsonb("payload").notNull().default({}),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  expiresAt: timestamp("expires_at").notNull(),
  completedAt: timestamp("completed_at"),
  cleanupPending: boolean("cleanup_pending").notNull().default(false),
  cleanupAttemptCount: integer("cleanup_attempt_count").notNull().default(0),
  cleanupNextAttemptAt: timestamp("cleanup_next_attempt_at").notNull().defaultNow(),
}, table => [
  index("pdf_export_jobs_expiry_idx").on(table.expiresAt),
  index("pdf_export_jobs_owner_idx").on(table.userId),
]);

export const scannerApplyJobs = pgTable("scanner_apply_jobs", {
  id: text("id").primaryKey(),
  sessionId: integer("session_id").notNull().references(() => countingSessions.id, { onDelete: "cascade" }),
  userId: varchar("user_id").notNull(),
  username: text("username"),
  idempotencyKey: varchar("idempotency_key", { length: 128 }),
  status: text("status").notNull().default("queued"),
  totalItems: integer("total_items").notNull().default(0),
  processedItems: integer("processed_items").notNull().default(0),
  successCount: integer("success_count").notNull().default(0),
  items: jsonb("items").$type<ScannerApplyJobItem[]>().notNull().default([]),
  succeededPinIds: jsonb("succeeded_pin_ids").$type<number[]>().notNull().default([]),
  failures: jsonb("failures").$type<string[]>().notNull().default([]),
  blocked: jsonb("blocked").$type<string[]>().notNull().default([]),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  startedAt: timestamp("started_at"),
  completedAt: timestamp("completed_at"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
  expiresAt: timestamp("expires_at").notNull(),
}, (table) => [
  index("scanner_apply_jobs_session_created_idx").on(table.sessionId, table.createdAt),
  index("scanner_apply_jobs_expires_at_idx").on(table.expiresAt),
  uniqueIndex("scanner_apply_jobs_session_user_idempotency_unique").on(
    table.sessionId,
    table.userId,
    table.idempotencyKey,
  ),
  check("scanner_apply_jobs_status_check", sql`${table.status} IN ('queued', 'running', 'completed', 'failed')`),
]);

export type ScannerApplyJob = typeof scannerApplyJobs.$inferSelect;

export const profileImageRevisions = pgTable("profile_image_revisions", {
  userId: varchar("user_id").notNull().references(() => authUsers.id, { onDelete: "cascade" }),
  imageType: varchar("image_type", { length: 16 }).notNull(),
  revision: integer("revision").notNull().default(0),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  uniqueIndex("profile_image_revisions_user_type_unique").on(table.userId, table.imageType),
  check("profile_image_revisions_type_check", sql`${table.imageType} IN ('avatar', 'logo')`),
  check("profile_image_revisions_revision_check", sql`${table.revision} >= 0`),
]);

export const profileImageCleanupJobs = pgTable("profile_image_cleanup_jobs", {
  id: serial("id").primaryKey(),
  objectPath: text("object_path").notNull().unique(),
  retryCount: integer("retry_count").notNull().default(0),
  nextAttemptAt: timestamp("next_attempt_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("profile_image_cleanup_jobs_due_idx").on(table.nextAttemptAt, table.id),
  check("profile_image_cleanup_jobs_retry_count_check", sql`${table.retryCount} >= 0`),
]);

export type ProfileImageCleanupJob = typeof profileImageCleanupJobs.$inferSelect;

export const conversations = pgTable("conversations", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id").notNull(),
  title: text("title").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("conversations_user_id_idx").on(table.userId),
]);

export const messages = pgTable("messages", {
  id: serial("id").primaryKey(),
  conversationId: integer("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
  role: text("role").notNull(),
  content: text("content").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("messages_conversation_id_idx").on(table.conversationId),
]);

export type Conversation = typeof conversations.$inferSelect;
export type Message = typeof messages.$inferSelect;

// ─── AI Usage Tracking ────────────────────────────────────────────────────────
export const aiModelSettings = pgTable("ai_model_settings", {
  id: integer("id").primaryKey(),
  scanModelId: text("scan_model_id").notNull(),
  helpChatModelId: text("help_chat_model_id").notNull(),
  updatedBy: varchar("updated_by"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (table) => [
  check("ai_model_settings_singleton_check", sql`${table.id} = 1`),
]);

export type AiModelSettings = typeof aiModelSettings.$inferSelect;

export const aiUsageLogs = pgTable("ai_usage_logs", {
  id: serial("id").primaryKey(),
  userId: varchar("user_id"),
  feature: text("feature").notNull(),
  model: text("model").notNull(),
  promptTokens: integer("prompt_tokens").notNull().default(0),
  completionTokens: integer("completion_tokens").notNull().default(0),
  provider: text("provider").notNull().default("replit-openai-compatible"),
  endpoint: text("endpoint"),
  route: text("route"),
  status: text("status").notNull().default("success"),
  latencyMs: integer("latency_ms"),
  retryCount: integer("retry_count").notNull().default(0),
  fallbackState: text("fallback_state").notNull().default("none"),
  cacheState: text("cache_state").notNull().default("not-applicable"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("ai_usage_logs_user_id_idx").on(table.userId),
  index("ai_usage_logs_created_at_idx").on(table.createdAt),
  index("ai_usage_logs_feature_idx").on(table.feature),
  index("ai_usage_logs_provider_idx").on(table.provider),
]);

// ─── Page Views ───────────────────────────────────────────────────────────────
export const pageViews = pgTable("page_views", {
  id: serial("id").primaryKey(),
  path: text("path").notNull(),
  visitorHash: text("visitor_hash").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (table) => [
  index("page_views_created_at_idx").on(table.createdAt),
  index("page_views_path_idx").on(table.path),
]);
