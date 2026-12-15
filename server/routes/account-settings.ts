import type { Express, RequestHandler } from "express";
import { randomUUID } from "crypto";
import fs from "fs/promises";
import path from "path";
import sharp from "sharp";
import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import { db } from "../db";
import { storage } from "../storage";
import { getTimezoneConsistentStats } from "../activity-statistics";
import {
  countingSessions,
  entries,
  insertFeedbackSchema,
  insertUserWireCatalogSchema,
  photos,
  pins,
  userSettings,
} from "@shared/schema";
import {
  deriveAdvisoryLockKeys,
  encodingToggleInProgress,
  isAuthenticated,
  resolveUserId,
} from "./context";
import { isOwnerIdentity, ownerOnly } from "../replit_integrations/auth/routes";
import { backfillProtection } from "./rate-limiters";
import { type AuthenticatedRequest } from "./request-types";
import { selectBackfillBatch, RESOURCE_WORK_LIMITS } from "../lib/boundedResourceWork";
import { cleanupSupersededProfileImage } from "../lib/profileImageCleanup";
import {
  createImageUpload,
  getImageUploadSignal,
  IMAGE_DECODE_MAX_PIXELS,
  IMAGE_DECODE_TIMEOUT_SECONDS,
  INVALID_IMAGE_CONTENT_MESSAGE,
  InvalidImageContentError,
  releaseImageUploadAdmission,
  validateImageContent,
  withImageUploadAdmission,
} from "../lib/imageUpload";
import {
  deriveKEK,
  decryptEntry,
  encryptEntry,
  generateDataKey,
  generateSalt,
  unwrapKey,
  wrapKey,
} from "../encryption";
import { objectStorageClient } from "../replit_integrations/object_storage";

type PutToObjectStorage = (
  bucketName: string,
  objectName: string,
  buffer: Buffer,
  contentType: string,
  localFallbackPath?: string,
  requestSignal?: AbortSignal,
) => Promise<void>;

export interface AccountSettingsRouteContext {
  uploadsDir: string;
  bucketName: string;
  toStorageObjectName: (key: string) => string;
  toAvatarObjectName: (filename: string) => string;
  deleteProfileImageObject: (key: string) => Promise<void>;
  putToObjectStorage: PutToObjectStorage;
  upload: ReturnType<typeof createImageUpload>;
}

const MAX_HELP_GUIDE_VERSION = 2_147_483_647;
const isoDatetimeSchema = z.iso.datetime({ offset: true });

export interface HelpGuideStatePayload {
  helpGuideVersion: number;
  helpGuideCompletedAt: Date | null;
}

export type HelpGuideStateUpdateResult =
  | { ok: true; updates: { helpGuideVersion?: number; helpGuideCompletedAt?: Date | null } }
  | { ok: false; message: string };

export function parseHelpGuideStateUpdate(
  body: unknown,
  now: () => Date = () => new Date(),
): HelpGuideStateUpdateResult {
  const record = body && typeof body === "object" && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
  const updates: { helpGuideVersion?: number; helpGuideCompletedAt?: Date | null } = {};

  if (record.helpGuideVersion !== undefined) {
    const rawVersion = record.helpGuideVersion;
    if (
      typeof rawVersion !== "number"
      || !Number.isInteger(rawVersion)
      || rawVersion < 0
      || rawVersion > MAX_HELP_GUIDE_VERSION
    ) {
      return { ok: false, message: "helpGuideVersion must be a non-negative integer" };
    }
    updates.helpGuideVersion = rawVersion;
  }

  if (record.helpGuideCompletedAt !== undefined) {
    const rawCompletedAt = record.helpGuideCompletedAt;
    if (rawCompletedAt === null) {
      updates.helpGuideCompletedAt = null;
    } else if (typeof rawCompletedAt === "string" && isoDatetimeSchema.safeParse(rawCompletedAt).success) {
      const parsed = new Date(rawCompletedAt);
      if (Number.isNaN(parsed.getTime())) {
        return { ok: false, message: "helpGuideCompletedAt must be a valid ISO timestamp or null" };
      }
      updates.helpGuideCompletedAt = parsed;
    } else {
      return { ok: false, message: "helpGuideCompletedAt must be a valid ISO timestamp or null" };
    }
  } else if (updates.helpGuideVersion !== undefined) {
    updates.helpGuideCompletedAt = updates.helpGuideVersion > 0 ? now() : null;
  }

  return { ok: true, updates };
}

export interface HelpGuideStateDeps {
  getUserSettings: typeof storage.getUserSettings;
  upsertUserSettings: typeof storage.upsertUserSettings;
  now?: () => Date;
}

export function createHelpGuideStateGetHandler(
  deps: HelpGuideStateDeps = {
    getUserSettings: (userId) => storage.getUserSettings(userId),
    upsertUserSettings: (userId, data) => storage.upsertUserSettings(userId, data),
  },
): RequestHandler {
  return async (req: any, res) => {
    try {
      if (req.guest) {
        return res.status(403).json({
          code: "guest_scope_denied",
          message: "Guest access is limited to the invited session.",
        });
      }
      const userId = resolveUserId(req as AuthenticatedRequest);
      const settings = await deps.getUserSettings(userId);
      res.json({
        helpGuideVersion: settings?.helpGuideVersion ?? 0,
        helpGuideCompletedAt: settings?.helpGuideCompletedAt ?? null,
      });
    } catch (error) {
      console.error("Error fetching help guide state:", error);
      res.status(500).json({ message: "Failed to fetch help guide state" });
    }
  };
}

export function createHelpGuideStatePatchHandler(
  deps: HelpGuideStateDeps = {
    getUserSettings: (userId) => storage.getUserSettings(userId),
    upsertUserSettings: (userId, data) => storage.upsertUserSettings(userId, data),
  },
): RequestHandler {
  return async (req: any, res) => {
    try {
      if (req.guest) {
        return res.status(403).json({
          code: "guest_scope_denied",
          message: "Guest access is limited to the invited session.",
        });
      }
      const userId = resolveUserId(req as AuthenticatedRequest);
      const parsed = parseHelpGuideStateUpdate(req.body, deps.now);
      if (!parsed.ok) {
        return res.status(400).json({ message: parsed.message });
      }
      if (Object.keys(parsed.updates).length === 0) {
        return res.status(400).json({ message: "No valid fields to update" });
      }
      const result = await deps.upsertUserSettings(userId, parsed.updates);
      res.json({
        helpGuideVersion: result.helpGuideVersion,
        helpGuideCompletedAt: result.helpGuideCompletedAt,
      });
    } catch (error) {
      console.error("Error updating help guide state:", error);
      res.status(500).json({ message: "Failed to update help guide state" });
    }
  };
}

export function registerProfileStorageSettingsRoutes(app: Express, context: AccountSettingsRouteContext): void {
  const {
    uploadsDir: UPLOADS_DIR,
    bucketName: BUCKET_NAME,
    toStorageObjectName,
    toAvatarObjectName,
    deleteProfileImageObject,
    putToObjectStorage,
    upload,
  } = context;
  // Update user profile name
  app.patch("/api/user/profile", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const { firstName, lastName } = (req.body ?? {}) as any;
      if (typeof firstName !== "string" || typeof lastName !== "string") {
        return res.status(400).json({ message: "firstName and lastName are required strings" });
      }
      const { authStorage } = await import("../replit_integrations/auth/storage");
      const user = await authStorage.upsertUser({ id: userId, firstName: firstName.trim(), lastName: lastName.trim() });
      res.json(user);
    } catch (error) {
      res.status(500).json({ message: "Failed to update profile" });
    }
  });

  // Upload user avatar
  app.post("/api/user/profile/avatar", isAuthenticated, withImageUploadAdmission(upload.single("file")), async (req: any, res) => {
    let replacementKey: string | undefined;
    let replacementPersisted = false;
    try {
      if (!req.file) return res.status(400).json({ message: req._rejectedMimetype ? INVALID_IMAGE_CONTENT_MESSAGE : "No file provided" });
      await validateImageContent(req.file.buffer, req.file.mimetype);
      const userId = resolveUserId(req as AuthenticatedRequest);
      const revision = await storage.beginProfileImageReplacement(userId, "avatar");
      const resizedBuffer = await sharp(req.file.buffer, {
        failOn: "warning",
        limitInputPixels: IMAGE_DECODE_MAX_PIXELS,
      })
        .rotate()
        .resize(256, 256, { fit: "cover", position: "center" })
        .jpeg({ quality: 85 })
        .timeout({ seconds: IMAGE_DECODE_TIMEOUT_SECONDS })
        .toBuffer();
      const filename = `avatar-${randomUUID()}.jpg`;
      const avatarKey = `/uploads/${filename}`;
      replacementKey = avatarKey;
      const objName = toAvatarObjectName(filename);
      const avatarLocalFallback = path.join(UPLOADS_DIR, filename);
      await putToObjectStorage(
        BUCKET_NAME,
        objName,
        resizedBuffer,
        "image/jpeg",
        avatarLocalFallback,
        getImageUploadSignal(req),
      );
      const result = await storage.completeProfileImageReplacement(userId, "avatar", revision, avatarKey);
      replacementPersisted = true;
      if (result.kind === "stale") {
        await cleanupSupersededProfileImage(avatarKey, {
          store: storage,
          deleteObject: deleteProfileImageObject,
          logError: (message, error) => console.warn(message, error),
        });
        return res.json(result.user);
      }
      await cleanupSupersededProfileImage(result.previousKey, {
        store: storage,
        deleteObject: deleteProfileImageObject,
        logError: (message, error) => console.warn(message, error),
      });
      res.json(result.user);
    } catch (error) {
      if (replacementKey && !replacementPersisted) {
        await cleanupSupersededProfileImage(replacementKey, {
          store: storage,
          deleteObject: deleteProfileImageObject,
          logError: (message, cleanupError) => console.warn(message, cleanupError),
        });
      }
      if (error instanceof InvalidImageContentError) {
        return res.status(400).json({ message: INVALID_IMAGE_CONTENT_MESSAGE });
      }
      console.error("Avatar upload error:", error);
      res.status(500).json({ message: "Failed to upload avatar" });
    } finally {
      releaseImageUploadAdmission(req);
    }
  });

  // Delete user avatar (revert to Replit avatar)
  app.delete("/api/user/profile/avatar", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const { authStorage } = await import("../replit_integrations/auth/storage");
      const user = await authStorage.getUser(userId);
      if (user?.customAvatarKey) {
        const objName = toStorageObjectName(user.customAvatarKey);
        await objectStorageClient.bucket(BUCKET_NAME).file(objName).delete({ ignoreNotFound: true }).catch(() => {});
      }
      const updated = await authStorage.updateUserAvatar(userId, null);
      res.json(updated);
    } catch (error) {
      res.status(500).json({ message: "Failed to remove avatar" });
    }
  });

  app.post("/api/settings/logo", isAuthenticated, withImageUploadAdmission(upload.single("file")), async (req: any, res) => {
    let replacementKey: string | undefined;
    let replacementPersisted = false;
    try {
      if (!req.file) return res.status(400).json({ message: req._rejectedMimetype ? INVALID_IMAGE_CONTENT_MESSAGE : "No file provided" });
      await validateImageContent(req.file.buffer, req.file.mimetype);
      const userId = resolveUserId(req as AuthenticatedRequest);
      const revision = await storage.beginProfileImageReplacement(userId, "logo");
      const resizedBuffer = await sharp(req.file.buffer, {
        failOn: "warning",
        limitInputPixels: IMAGE_DECODE_MAX_PIXELS,
      })
        .rotate()
        .resize(300, 80, { fit: "inside", withoutEnlargement: true })
        .png()
        .timeout({ seconds: IMAGE_DECODE_TIMEOUT_SECONDS })
        .toBuffer();
      const filename = `logo-${randomUUID()}.png`;
      const logoKey = `/uploads/${filename}`;
      replacementKey = logoKey;
      const objName = toStorageObjectName(logoKey);
      const localFallback = path.join(UPLOADS_DIR, filename);
      await putToObjectStorage(
        BUCKET_NAME,
        objName,
        resizedBuffer,
        "image/png",
        localFallback,
        getImageUploadSignal(req),
      );
      const result = await storage.completeProfileImageReplacement(userId, "logo", revision, logoKey);
      replacementPersisted = true;
      if (result.kind === "stale") {
        await cleanupSupersededProfileImage(logoKey, {
          store: storage,
          deleteObject: deleteProfileImageObject,
          logError: (message, error) => console.warn(message, error),
        });
        return res.json(result.settings);
      }
      await cleanupSupersededProfileImage(result.previousKey, {
        store: storage,
        deleteObject: deleteProfileImageObject,
        logError: (message, error) => console.warn(message, error),
      });
      res.json(result.settings);
    } catch (error) {
      if (replacementKey && !replacementPersisted) {
        await cleanupSupersededProfileImage(replacementKey, {
          store: storage,
          deleteObject: deleteProfileImageObject,
          logError: (message, cleanupError) => console.warn(message, cleanupError),
        });
      }
      if (error instanceof InvalidImageContentError) {
        return res.status(400).json({ message: INVALID_IMAGE_CONTENT_MESSAGE });
      }
      console.error("Logo upload error:", error);
      res.status(500).json({ message: "Failed to upload logo" });
    } finally {
      releaseImageUploadAdmission(req);
    }
  });

  app.delete("/api/settings/logo", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const existing = await storage.getUserSettings(userId);
      if (existing?.companyLogoKey) {
        const objName = toStorageObjectName(existing.companyLogoKey);
        await objectStorageClient.bucket(BUCKET_NAME).file(objName).delete({ ignoreNotFound: true }).catch(() => {});
        const oldFilename = existing.companyLogoKey.startsWith("/uploads/") ? existing.companyLogoKey.slice("/uploads/".length) : existing.companyLogoKey;
        await fs.unlink(path.join(UPLOADS_DIR, oldFilename)).catch(() => {});
      }
      const result = await storage.upsertUserSettings(userId, { companyLogoKey: null });
      res.json(result);
    } catch (error) {
      res.status(500).json({ message: "Failed to remove logo" });
    }
  });

  app.get("/api/storage/usage", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const usage = await storage.getStorageUsageForUser(userId);
      res.json(usage);
    } catch (error) {
      console.error("Error getting storage usage:", error);
      res.status(500).json({ message: "Failed to get storage usage" });
    }
  });

  app.get("/api/storage/global-usage", isAuthenticated, async (req: any, res) => {
    try {
      if (!isOwnerIdentity((req as AuthenticatedRequest).user)) {
        return res.status(403).json({ message: "Forbidden" });
      }
      const usage = await storage.getGlobalStorageUsage();
      res.json(usage);
    } catch (error) {
      console.error("Error getting global storage usage:", error);
      res.status(500).json({ message: "Failed to get global storage usage" });
    }
  });

  app.post("/api/storage/backfill-sizes", isAuthenticated, backfillProtection.limiter, backfillProtection.wrap(async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const afterPhotoId = req.body?.afterPhotoId ?? 0;
      if (!Number.isSafeInteger(afterPhotoId) || afterPhotoId < 0 || afterPhotoId > 2_147_483_647) {
        return res.status(400).json({ message: "afterPhotoId must be a non-negative photo ID." });
      }
      const photosWithoutSize = await selectBackfillBatch(db, userId, afterPhotoId);

      let updated = 0;
      let failed = 0;
      let processed = 0;
      let lastPhotoId = afterPhotoId;
      const deadline = Date.now() + RESOURCE_WORK_LIMITS.backfillBudgetMs;
      for (const photo of photosWithoutSize.slice(0, RESOURCE_WORK_LIMITS.backfillPhotos)) {
        if (Date.now() >= deadline || req.aborted || res.destroyed) break;
        processed++;
        // Advance even on failure. A new pass from zero can retry failures,
        // while this pass must reach later valid photos.
        lastPhotoId = photo.id;
        try {
          const objectName = toStorageObjectName(photo.objectStorageKey);
          const gcsFile = objectStorageClient.bucket(BUCKET_NAME).file(objectName);
          // File-local request options: bound actual HTTP work and disable
          // automatic retries without changing the shared client's policy.
          gcsFile.interceptors.push({
            request: options => ({
              ...options,
              uri: "uri" in options ? options.uri : options.url,
              timeout: RESOURCE_WORK_LIMITS.metadataTimeoutMs, maxRetries: 0,
            }),
          });
          const [metadata] = await gcsFile.getMetadata();
          const size = parseInt(String(metadata.size || "0"), 10);
          if (size > 0) {
            await db.update(photos).set({ fileSize: size }).where(eq(photos.id, photo.id));
            updated++;
          } else {
            failed++;
          }
        } catch {
          const localPath = path.join(UPLOADS_DIR, path.basename(photo.objectStorageKey));
          try {
            const stat = await fs.stat(localPath);
            await db.update(photos).set({ fileSize: Math.round(stat.size) }).where(eq(photos.id, photo.id));
            updated++;
          } catch {
            failed++;
          }
        }
      }
      const hasMore = photosWithoutSize.length > processed;
      res.json({
        total: processed, updated, failed, hasMore,
        nextCursor: hasMore ? lastPhotoId : null,
      });
    } catch (error) {
      console.error("Error backfilling photo sizes:", error);
      res.status(500).json({ message: "Failed to backfill photo sizes" });
    }
  }));

  // One-time cleanup: remove duplicate pins created by network-retry double-submission.
  // Keeps the lowest-id pin for each (photo_id, label) pair within sessions the
  // requesting user owns.  Safe to call multiple times (idempotent).
  app.post("/api/storage/dedupe-pins", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const { sessions: userSessions } = await storage.getUserSessions(userId);
      const userSessionIds = userSessions.map(s => s.id);
      if (userSessionIds.length === 0) return res.json({ removed: 0 });

      // Find all (photo_id, label) pairs that have more than one pin, restricted to
      // photos that belong to the requesting user's sessions.
      const dupes = await db
        .select({
          photoId: pins.photoId,
          label: pins.label,
          minId: sql<number>`MIN(${pins.id})`,
        })
        .from(pins)
        .innerJoin(photos, eq(photos.id, pins.photoId))
        .where(
          sql`${photos.sessionId} IN (${sql.join(userSessionIds.map(id => sql`${id}`), sql`, `)})
              AND ${pins.label} IS NOT NULL`
        )
        .groupBy(pins.photoId, pins.label)
        .having(sql`COUNT(*) > 1`);

      let removed = 0;
      for (const dupe of dupes) {
        // Delete all pins with the same (photo_id, label) except the one with the lowest id.
        const result = await db
          .delete(pins)
          .where(
            sql`${pins.photoId} = ${dupe.photoId}
                AND ${pins.label} = ${dupe.label}
                AND ${pins.id} != ${dupe.minId}`
          );
        removed += (result as any).rowCount ?? 0;
      }

      res.json({ dupeGroups: dupes.length, removed });
    } catch (error) {
      console.error("Error deduplicating pins:", error);
      res.status(500).json({ message: "Failed to deduplicate pins" });
    }
  });

  // Per-account Welcome / Help Guide state (available to all approved accounts
  // without requiring the account_settings capability).
  app.get("/api/help-guide-state", isAuthenticated, createHelpGuideStateGetHandler());
  app.patch("/api/help-guide-state", isAuthenticated, createHelpGuideStatePatchHandler());

  // User Settings
  app.get("/api/settings", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const settings = await storage.getUserSettings(userId);
      const response = settings
        ? { ...settings, defaultExportFormat: settings.defaultExportFormat === "csv" ? "pdf" : settings.defaultExportFormat }
        : {
          userId,
          encodingEnabled: false,
          defaultExportFormat: "pdf",
          companyName: null,
          companyLogoKey: null,
          exportFooterText: null,
          photoQuality: 95,
          useReceivingQuality: true,
          receivingPhotoQuality: 40,
          useOnFloorQuality: true,
          onFloorPhotoQuality: 40,
          defaultAislePrefix: null,
          sectionAdvanceStep: 1,
          defaultUnit: "feet",
          defaultTheme: "system",
          thumbnailSize: "medium",
          largerTouchTargets: false,
          textSize: "default",
          customVendorCodes: [],
          autoLinkChildPins: false,
          helpGuideVersion: 0,
          helpGuideCompletedAt: null,
        };
      res.json(response);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch settings" });
    }
  });

  app.patch("/api/settings", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const allowedFields = [
        "defaultExportFormat", "companyName", "exportFooterText",
        "photoQuality", "useReceivingQuality", "receivingPhotoQuality",
        "useOnFloorQuality", "onFloorPhotoQuality",
        "defaultAislePrefix", "sectionAdvanceStep", "defaultUnit",
        "defaultTheme", "thumbnailSize", "largerTouchTargets", "textSize", "timezone",
        "customVendorCodes", "autoLinkChildPins",
      ];
      const updates: Record<string, any> = {};
      const settingsBody = (req.body ?? {}) as any;
      for (const field of allowedFields) {
        if (settingsBody[field] !== undefined) {
          updates[field] = settingsBody[field];
        }
      }
      if (updates.autoLinkChildPins !== undefined && typeof updates.autoLinkChildPins !== "boolean") {
        return res.status(400).json({ message: "autoLinkChildPins must be a boolean" });
      }
      if (settingsBody.helpGuideVersion !== undefined || settingsBody.helpGuideCompletedAt !== undefined) {
        const parsedHelpGuide = parseHelpGuideStateUpdate(settingsBody);
        if (!parsedHelpGuide.ok) {
          return res.status(400).json({ message: parsedHelpGuide.message });
        }
        Object.assign(updates, parsedHelpGuide.updates);
      }
      if (updates.customVendorCodes) {
        if (!Array.isArray(updates.customVendorCodes)) {
          return res.status(400).json({ message: "customVendorCodes must be an array" });
        }
        const rawCodes = updates.customVendorCodes as unknown[];
        const incomingCodes = rawCodes
          .filter((c): c is string => typeof c === "string" && c.trim().length > 0)
          .map((c) => c.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 3))
          .filter((c) => c.length === 3);
        const existing = await storage.getUserSettings(userId);
        const existingCodes = existing?.customVendorCodes ?? [];
        updates.customVendorCodes = [...new Set([...existingCodes, ...incomingCodes])];
      }
      if (Object.keys(updates).length === 0) {
        return res.status(400).json({ message: "No valid fields to update" });
      }
      const result = await storage.upsertUserSettings(userId, updates);
      res.json(result);
    } catch (error) {
      console.error("Error updating settings:", error);
      res.status(500).json({ message: "Failed to update settings" });
    }
  });

  app.get("/api/settings/encoding-status", isAuthenticated, (req: any, res) => {
    const userId = resolveUserId(req as AuthenticatedRequest);
    res.json({ inProgress: encodingToggleInProgress.has(userId) });
  });

  app.post("/api/settings/encoding", isAuthenticated, async (req: any, res) => {
    const userId = resolveUserId(req as AuthenticatedRequest);

    if (encodingToggleInProgress.has(userId)) {
      return res.status(409).json({
        success: false,
        error: "toggle_in_progress",
        message: "An encryption toggle is already in progress for your account. Please wait for it to complete.",
      });
    }

    encodingToggleInProgress.add(userId);
    try {
      const { enabled } = (req.body ?? {}) as any;

      const [lockKey1, lockKey2] = deriveAdvisoryLockKeys(userId);

      const encPrefixCondition = sql`(
        ${entries.reelTag}      LIKE 'enc:%' OR
        ${entries.wireType}     LIKE 'enc:%' OR
        ${entries.gauge}        LIKE 'enc:%' OR
        ${entries.color}        LIKE 'enc:%' OR
        ${entries.manufacturer} LIKE 'enc:%' OR
        ${entries.notes}        LIKE 'enc:%' OR
        ${entries.palletId}     LIKE 'enc:%' OR
        ${entries.position}     LIKE 'enc:%' OR
        ${entries.conductors}   LIKE 'enc:%'
      )`;

      // LENGTH > 0 guards against empty strings (encryptEntry skips them).
      const plainPresentCondition = sql`(
        (${entries.reelTag}      IS NOT NULL AND LENGTH(${entries.reelTag})      > 0 AND ${entries.reelTag}      NOT LIKE 'enc:%') OR
        (${entries.wireType}     IS NOT NULL AND LENGTH(${entries.wireType})     > 0 AND ${entries.wireType}     NOT LIKE 'enc:%') OR
        (${entries.gauge}        IS NOT NULL AND LENGTH(${entries.gauge})        > 0 AND ${entries.gauge}        NOT LIKE 'enc:%') OR
        (${entries.color}        IS NOT NULL AND LENGTH(${entries.color})        > 0 AND ${entries.color}        NOT LIKE 'enc:%') OR
        (${entries.manufacturer} IS NOT NULL AND LENGTH(${entries.manufacturer}) > 0 AND ${entries.manufacturer} NOT LIKE 'enc:%') OR
        (${entries.notes}        IS NOT NULL AND LENGTH(${entries.notes})        > 0 AND ${entries.notes}        NOT LIKE 'enc:%') OR
        (${entries.palletId}     IS NOT NULL AND LENGTH(${entries.palletId})     > 0 AND ${entries.palletId}     NOT LIKE 'enc:%') OR
        (${entries.position}     IS NOT NULL AND LENGTH(${entries.position})     > 0 AND ${entries.position}     NOT LIKE 'enc:%') OR
        (${entries.conductors}   IS NOT NULL AND LENGTH(${entries.conductors})   > 0 AND ${entries.conductors}   NOT LIKE 'enc:%')
      )`;

      let entriesProcessed = 0;

      if (enabled) {
        await db.transaction(async (tx) => {
          // Acquire cross-process advisory lock FIRST — all state reads and key decisions
          // happen after this point, preventing races across multiple app instances.
          await tx.execute(sql`SELECT pg_advisory_xact_lock(${lockKey1}, ${lockKey2})`);

          // Read settings and entry snapshot inside the lock.
          const lockedSettings = await tx
            .select()
            .from(userSettings)
            .where(eq(userSettings.userId, userId))
            .limit(1)
            .then(r => r[0] ?? null);
          const allEntries = await tx.select().from(entries).where(eq(entries.userId, userId));
          entriesProcessed = allEntries.length;

          // Decide which key to use — entirely inside the lock:
          // - If settings already show enabled+key: re-use that key (idempotent retry /
          //   "catch stragglers" call). encryptEntry skips already-encrypted fields.
          // - If settings show disabled but entries have enc: fields: a partial prior run
          //   left entries encrypted with an unknown key. Reject with MIXED_KEY_STATE.
          // - Otherwise (clean first-time enable): generate a fresh key.
          let salt: string;
          let dataKey: Buffer;
          let wrappedKey: string;

          const alreadyFullyEnabled =
            !!lockedSettings?.encodingEnabled &&
            !!lockedSettings.encryptionKey &&
            !!lockedSettings.encryptionSalt;

          if (alreadyFullyEnabled) {
            salt = lockedSettings!.encryptionSalt!;
            const kek = deriveKEK(salt);
            dataKey = unwrapKey(lockedSettings!.encryptionKey!, kek);
            wrappedKey = lockedSettings!.encryptionKey!;
          } else {
            // Check for enc: fields left by a partial prior run.
            const alreadyEncrypted = allEntries.filter(e =>
              [e.reelTag, e.wireType, e.gauge, e.color, e.manufacturer, e.notes, e.palletId, e.position, e.conductors]
                .some(v => typeof v === "string" && v.startsWith("enc:"))
            );
            if (alreadyEncrypted.length > 0) {
              const err = new Error("MIXED_KEY_STATE") as Error & { count: number };
              err.count = alreadyEncrypted.length;
              throw err;
            }
            salt = generateSalt();
            dataKey = generateDataKey();
            const kek = deriveKEK(salt);
            wrappedKey = wrapKey(dataKey, kek);
          }

          // Encrypt all entries in the same tx — fully atomic with verification below.
          for (const entry of allEntries) {
            const encrypted = encryptEntry({
              reelTag: entry.reelTag, wireType: entry.wireType, gauge: entry.gauge,
              color: entry.color, manufacturer: entry.manufacturer, notes: entry.notes,
              palletId: entry.palletId, position: entry.position, conductors: entry.conductors,
            }, dataKey);
            await tx.update(entries).set(encrypted).where(eq(entries.id, entry.id));
          }

          // Verification: no non-null non-empty encodable field may remain in plaintext.
          const unprotected = await tx
            .select({ id: entries.id })
            .from(entries)
            .where(sql`${entries.userId} = ${userId} AND ${plainPresentCondition}`);
          if (unprotected.length > 0) {
            const err = new Error("VERIFICATION_FAILED") as Error & { remaining: number };
            err.remaining = unprotected.length;
            throw err;
          }

          // Settings update atomically paired with the bulk encrypt.
          await tx.insert(userSettings)
            .values({ userId, encodingEnabled: true, encryptionKey: wrappedKey, encryptionSalt: salt })
            .onConflictDoUpdate({
              target: userSettings.userId,
              set: { encodingEnabled: true, encryptionKey: wrappedKey, encryptionSalt: salt, updatedAt: new Date() },
            });
        });

        res.json({ success: true, encodingEnabled: true, entriesEncoded: entriesProcessed });
      } else {
        await db.transaction(async (tx) => {
          // Acquire cross-process advisory lock FIRST.
          await tx.execute(sql`SELECT pg_advisory_xact_lock(${lockKey1}, ${lockKey2})`);

          // Read settings and entry snapshot inside the lock.
          const lockedSettings = await tx
            .select()
            .from(userSettings)
            .where(eq(userSettings.userId, userId))
            .limit(1)
            .then(r => r[0] ?? null);
          const allEntries = await tx.select().from(entries).where(eq(entries.userId, userId));
          entriesProcessed = allEntries.length;

          // Always check for enc: fields inside the lock — even if settings already say
          // disabled. This catches the mixed-state where a prior run encrypted entries
          // but failed to update settings.
          const encryptedRows = await tx
            .select({ id: entries.id })
            .from(entries)
            .where(sql`${entries.userId} = ${userId} AND ${encPrefixCondition}`);

          if (encryptedRows.length > 0) {
            if (!lockedSettings?.encodingEnabled || !lockedSettings.encryptionKey || !lockedSettings.encryptionSalt) {
              // Entries are encrypted but we have no key to decrypt them.
              const err = new Error("MIXED_KEY_STATE") as Error & { count: number };
              err.count = encryptedRows.length;
              throw err;
            }

            const kek = deriveKEK(lockedSettings.encryptionSalt);
            const dataKey = unwrapKey(lockedSettings.encryptionKey, kek);

            // Decrypt all entries in the same tx — fully atomic with verification below.
            // decryptEntry is idempotent: plaintext fields (no 'enc:' prefix) are left as-is.
            for (const entry of allEntries) {
              const decrypted = decryptEntry({
                reelTag: entry.reelTag, wireType: entry.wireType, gauge: entry.gauge,
                color: entry.color, manufacturer: entry.manufacturer, notes: entry.notes,
                palletId: entry.palletId, position: entry.position, conductors: entry.conductors,
              }, dataKey);
              await tx.update(entries).set(decrypted).where(eq(entries.id, entry.id));
            }

            // Verification: no enc:-prefixed values may remain.
            const stillEncrypted = await tx
              .select({ id: entries.id })
              .from(entries)
              .where(sql`${entries.userId} = ${userId} AND ${encPrefixCondition}`);
            if (stillEncrypted.length > 0) {
              const err = new Error("VERIFICATION_FAILED") as Error & { remaining: number };
              err.remaining = stillEncrypted.length;
              throw err;
            }
          }

          // Settings update atomically paired with the bulk decrypt.
          await tx.insert(userSettings)
            .values({ userId, encodingEnabled: false, encryptionKey: null, encryptionSalt: null })
            .onConflictDoUpdate({
              target: userSettings.userId,
              set: { encodingEnabled: false, encryptionKey: null, encryptionSalt: null, updatedAt: new Date() },
            });
        });

        res.json({ success: true, encodingEnabled: false, entriesDecoded: entriesProcessed });
      }
    } catch (error) {
      if (error instanceof Error && error.message === "MIXED_KEY_STATE") {
        const count = (error as Error & { count?: number }).count ?? 0;
        console.error(`[encoding toggle] mixed key state: ${count} entries already encrypted with a different key`);
        return res.status(409).json({
          success: false,
          error: "mixed_key_state",
          message: `${count} ${count === 1 ? "entry appears" : "entries appear"} to have been partially encrypted from a prior attempt. Please disable encryption first to clear the mixed state, then re-enable.`,
          encryptedCount: count,
        });
      }
      if (error instanceof Error && error.message === "VERIFICATION_FAILED") {
        const remaining = (error as Error & { remaining?: number }).remaining ?? 0;
        console.error(`[encoding toggle] verification failed: ${remaining} entries not fully converted`);
        return res.status(500).json({
          success: false,
          error: "verification_failed",
          message: `Encryption toggle failed: ${remaining} ${remaining === 1 ? "entry" : "entries"} could not be fully converted. No data was changed — please try again.`,
          remainingCount: remaining,
        });
      }
      console.error("Error toggling encoding:", error);
      res.status(500).json({ message: "Failed to toggle encoding" });
    } finally {
      encodingToggleInProgress.delete(userId);
    }
  });

}

export function registerAccountStatsRoute(app: Express): void {
  // Stats
  app.get("/api/stats", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const [userSettings, sharedPerformance, roleComparison, userSessions] = await Promise.all([
        storage.getUserSettings(userId),
        storage.getSharedSessionPerformance(userId),
        storage.getRoleComparisonStats(userId),
        db.select({ id: countingSessions.id })
          .from(countingSessions)
          .where(eq(countingSessions.userId, userId)),
      ]);
      const sessionIds = userSessions.map(s => s.id);
      const timezone = userSettings?.timezone || "UTC";
      const { stats, enhancedStats } = await getTimezoneConsistentStats(
        userId,
        sessionIds,
        timezone,
        storage,
      );

      res.json({ ...stats, sharedPerformance, roleComparison, currentUserId: userId, ...enhancedStats });
    } catch (error) {
      res.status(500).json({ message: "Failed to get stats" });
    }
  });

}

export function registerPersonalCatalogFeedbackRoutes(app: Express): void {
  // Feedback
  app.get("/api/wire-catalogs", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const catalogs = await storage.getUserWireCatalogs(userId);
      res.json(catalogs);
    } catch (error) {
      console.error("Error fetching wire catalogs:", error);
      res.status(500).json({ message: "Failed to fetch wire catalogs" });
    }
  });

  app.post("/api/wire-catalogs", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const parsed = insertUserWireCatalogSchema.safeParse({ ...req.body, userId });
      if (!parsed.success) {
        return res.status(400).json({ error: "Invalid wire catalog data", details: parsed.error.flatten() });
      }
      const entry = await storage.createUserWireCatalog(parsed.data);
      res.status(201).json(entry);
    } catch (error) {
      console.error("Error creating wire catalog:", error);
      res.status(500).json({ message: "Failed to create wire catalog" });
    }
  });

  app.post("/api/wire-catalogs/bulk", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const { catalogs } = (req.body ?? {}) as any;
      if (!Array.isArray(catalogs) || catalogs.length === 0) {
        return res.status(400).json({ error: "catalogs must be a non-empty array" });
      }
      if (catalogs.length > 500) {
        return res.status(400).json({ error: "Maximum 500 catalogs per import" });
      }
      const validated: any[] = [];
      const errors: { index: number; errors: any }[] = [];
      for (let i = 0; i < catalogs.length; i++) {
        const parsed = insertUserWireCatalogSchema.safeParse({ ...catalogs[i], userId });
        if (parsed.success) {
          validated.push(parsed.data);
        } else {
          errors.push({ index: i, errors: parsed.error.flatten() });
        }
      }
      if (errors.length > 0) {
        return res.status(400).json({ error: "Some catalogs failed validation", errors, validCount: validated.length });
      }
      const results = await storage.createUserWireCatalogsBulk(validated);
      res.status(201).json(results);
    } catch (error) {
      console.error("Error bulk creating wire catalogs:", error);
      res.status(500).json({ message: "Failed to bulk import wire catalogs" });
    }
  });

  app.delete("/api/wire-catalogs/:id", isAuthenticated, async (req: any, res) => {
    try {
      const id = parseInt(req.params.id);
      if (isNaN(id)) return res.status(400).json({ error: "Invalid id" });
      const userId = resolveUserId(req as AuthenticatedRequest);
      await storage.deleteUserWireCatalog(id, userId);
      res.json({ success: true });
    } catch (error) {
      console.error("Error deleting wire catalog:", error);
      res.status(500).json({ message: "Failed to delete wire catalog" });
    }
  });

  app.post("/api/feedback", isAuthenticated, async (req: any, res) => {
    try {
      const parsed = insertFeedbackSchema.safeParse({ ...req.body, userId: (req as AuthenticatedRequest).user.claims.sub });
      if (!parsed.success) {
        return res.status(400).json({ error: "Invalid feedback data", details: parsed.error.flatten() });
      }
      const row = await storage.createFeedback(parsed.data);
      return res.status(201).json(row);
    } catch (error) {
      console.error("Error creating feedback:", error);
      return res.status(500).json({ error: "Failed to submit feedback" });
    }
  });

  app.get("/api/feedback", isAuthenticated, ownerOnly, async (_req: any, res) => {
    try {
      const rows = await storage.listFeedback();
      const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
      return res.json(rows
        .filter((row) => new Date(row.createdAt).getTime() >= cutoff)
        .slice(0, 100)
        .map(({ userId: _userId, ...row }) => row));
    } catch (error) {
      console.error("Error listing feedback:", error);
      return res.status(500).json({ error: "Failed to list feedback" });
    }
  });

}
