import { randomUUID } from "crypto";
import fs from "fs/promises";
import path from "path";
import type { Express, RequestHandler } from "express";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "../db";
import {
  authStorage,
} from "../replit_integrations/auth/storage";
import {
  canonicalPhysicalObjectKey,
  objectStorageClient,
} from "../replit_integrations/object_storage";
import {
  InvalidPhotoUploadIntentError,
  PhotoStorageQuotaExceededError,
  PhotoRegistrationAccessError,
  consumePhotoUploadIntent,
  storage,
} from "../storage";
import {
  entries,
  insertEntrySchema,
  insertPhotoBodySchema,
  photos,
  pins,
} from "@shared/schema";
import {
  findLiveGuest,
  GuestAccessError,
  reserveGuestUpload,
} from "../guest-sessions";
import {
  createImageUpload,
  getImageUploadSignal,
  IMAGE_UPLOAD_MAX_BYTES,
  INVALID_IMAGE_CONTENT_MESSAGE,
  InvalidImageContentError,
  releaseImageUploadAdmission,
  validateImageContent,
  withImageUploadAdmission,
} from "../lib/imageUpload";
import { taskTracker } from "../lib/taskTracker";
import { encryptEntry } from "../encryption";
import {
  acquireSharedEncodingLock,
  canEdit,
  checkLocked,
  deriveAdvisoryLockKeys,
  getEncryptionKey,
  getTesterOwner,
  isAuthenticated,
  isApproved,
  logActivity,
  resolveUserId,
  verifySessionAccess,
} from "./context";
import { photoUploadRateLimiter } from "./rate-limiters";
import { broadcastToSession } from "./realtime";
import { patchPhotoSchema, typed } from "./schemas";
import type {
  AuthenticatedRequest,
  PhotoCreateBody,
  UploadBody,
} from "./request-types";
import {
  executePhotoDeletion,
  resolveLocalUploadPath,
} from "./cleanup";

type PutToObjectStorage = (
  bucketName: string,
  objectName: string,
  buffer: Buffer,
  contentType: string,
  localFallbackPath?: string,
  requestSignal?: AbortSignal,
) => Promise<void>;

export type PhotoUploadRouteContext = {
  uploadsDir: string;
  bucketName: string;
  toStorageObjectName: (key: string) => string;
  useLocalBrowserTestImageStorage: boolean;
  putToObjectStorage: PutToObjectStorage;
  upload: ReturnType<typeof createImageUpload>;
};

export type PhotoRouteContext = Pick<
  PhotoUploadRouteContext,
  "uploadsDir" | "bucketName" | "toStorageObjectName" | "useLocalBrowserTestImageStorage"
>;

export function createPhotoRestoreHandler(
  uploadsDir: string,
): RequestHandler {
  return async (req: any, res) => {
    try {
      const userId = (req as AuthenticatedRequest).user.claims.sub;
      const access = await verifySessionAccess(parseInt(req.params.id), userId, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to restore photos" });
      const lockMsg = checkLocked(access.session, access.role);
      if (lockMsg) return res.status(403).json({ message: lockMsg });

      const body = req.body;
      if (!body.objectStorageKey || typeof body.objectStorageKey !== "string") {
        return res.status(400).json({ message: "objectStorageKey is required" });
      }
      if (!resolveLocalUploadPath(uploadsDir, body.objectStorageKey)) {
        return res.status(400).json({ message: "objectStorageKey must identify a file in /uploads" });
      }
      const safePhotoData: any = {
        sessionId: access.session.id,
        userId,
        objectStorageKey: canonicalPhysicalObjectKey(body.objectStorageKey),
      };
      const allowedFields = [
        "uploadedBy", "originalFilename", "mimeType", "width", "height",
        "exifTimestamp", "exifGps", "rotation", "aisle", "section", "notes",
        "isDetailShot", "isAlternateViewpoint", "parentPhotoId", "linkReason", "linkedPinLabel",
        "pinScale", "fileSize",
      ];
      for (const field of allowedFields) {
        if (body[field] !== undefined) safePhotoData[field] = body[field];
      }

      const oldPhotoId = body.oldPhotoId ? parseInt(body.oldPhotoId) : null;
      const [lk1, lk2] = deriveAdvisoryLockKeys(access.session.userId);
      const { photo } = await db.transaction(async (tx) => {
        if (req.guest) {
          await tx.execute(sql`SELECT id FROM counting_sessions WHERE id=${access.session.id} FOR UPDATE`);
          const live = await findLiveGuest({ id: req.guest.id }, tx, true);
          if (!live || live.role !== "editor" || live.sessionId !== access.session.id) throw new GuestAccessError();
          safePhotoData.uploadedBy = live.displayName;
          if (safePhotoData.parentPhotoId) {
            const parent = await tx.select({ id: photos.id }).from(photos).where(and(
              eq(photos.id, safePhotoData.parentPhotoId), eq(photos.sessionId, access.session.id),
            )).limit(1);
            if (!parent.length) throw new GuestAccessError("guest_scope_denied");
          }
        }
        await acquireSharedEncodingLock(tx, lk1, lk2);
        const consumedIntent = await consumePhotoUploadIntent(tx, body.objectStorageKey, userId, access.session.id);
        const reservedBytes = consumedIntent.reservedBytes && consumedIntent.reservedBytes > 0
          ? consumedIntent.reservedBytes
          : IMAGE_UPLOAD_MAX_BYTES;
        safePhotoData.fileSize = reservedBytes;
        await storage.assertPhotoStorageQuota(tx, access.session.userId, reservedBytes);
        const encKey = await getEncryptionKey(access.session.userId);
        const [insertedPhoto] = await tx.insert(photos).values(safePhotoData).returning();
        const restoreMetadata = consumedIntent.restoreMetadata;
        if (restoreMetadata?.version === 1 &&
            restoreMetadata.sessionId === access.session.id &&
            Array.isArray(restoreMetadata.detailPhotoIds) &&
            restoreMetadata.detailPhotoIds.length > 0 &&
            restoreMetadata.detailPhotoIds.every((id) => Number.isSafeInteger(id) && id > 0)) {
          await tx.update(photos).set({
            isDetailShot: true,
            parentPhotoId: insertedPhoto.id,
            intentionalUnassigned: false,
          }).where(and(
            inArray(photos.id, restoreMetadata.detailPhotoIds),
            eq(photos.sessionId, access.session.id),
            isNull(photos.parentPhotoId),
            eq(photos.isDetailShot, false),
            eq(photos.intentionalUnassigned, false),
          ));
        }
        const idMap = new Map<number, number>();
        if (body.entries && Array.isArray(body.entries)) {
          for (const entryData of body.entries) {
            const { id: oldId, createdAt: _ca, updatedAt: _ua, ...entryFields } = entryData;
            let safeEntryData: any = {
              ...entryFields,
              sessionId: access.session.id,
              userId,
              photoId: req.guest ? insertedPhoto.id : (oldPhotoId && entryFields.photoId === oldPhotoId) ? insertedPhoto.id : (entryFields.photoId || null),
            };
            if (encKey) safeEntryData = encryptEntry(safeEntryData, encKey) as any;
            const parsed = insertEntrySchema.parse(safeEntryData);
            const [newEntry] = await tx.insert(entries).values(parsed).returning();
            if (oldId) idMap.set(oldId, newEntry.id);
          }
        }
        if (body.pins && Array.isArray(body.pins)) {
          for (const pinData of body.pins) {
            const { id: _id, createdAt: _ca, updatedAt: _ua, ...pinFields } = pinData;
            const restoredEntryId = pinFields.entryId ? (idMap.get(pinFields.entryId) ?? null) : null;
            await tx.insert(pins).values({ ...pinFields, photoId: insertedPhoto.id, entryId: restoredEntryId });
          }
        }
        return { photo: insertedPhoto };
      });
      res.json(photo);
    } catch (error) {
      if (error instanceof GuestAccessError) return res.status(error.status).json({ code: error.code, message: error.message });
      if (error instanceof InvalidPhotoUploadIntentError) {
        return res.status(400).json({ message: "Photo upload is invalid or has already been registered" });
      }
      if (error instanceof PhotoStorageQuotaExceededError) {
        return res.status(413).json({ message: error.message });
      }
      if (error instanceof Error && error.message === "ENCODING_TOGGLE_IN_PROGRESS") {
        return res.status(503).json({ message: "Encryption is being reconfigured — please retry in a moment." });
      }
      res.status(500).json({ message: "Failed to restore photo" });
    }
  };
}

export function registerUploadRoutes(app: Express, context: PhotoUploadRouteContext): void {
  const {
    uploadsDir: UPLOADS_DIR,
    bucketName: BUCKET_NAME,
    toStorageObjectName,
    useLocalBrowserTestImageStorage,
    putToObjectStorage,
    upload,
  } = context;

  app.post("/api/uploads/direct", isAuthenticated, photoUploadRateLimiter, withImageUploadAdmission(async (req: any, res, next) => {
    try {
      if (req.guest) {
        req.guestUploadPath = await reserveGuestUpload(req.guest);
        // Also covers parser rejection and disconnection before the handler.
        const cleanupReservation = () => {
          if (!req.guestUploadHandlerStarted && req.guestUploadPath) {
            void storage.resolveUploadIntent(req.guestUploadPath).catch(() => {});
          }
        };
        res.once("finish", cleanupReservation);
        res.once("close", cleanupReservation);
      }
      upload.single("file")(req, res, next);
    } catch (error) {
      if (error instanceof GuestAccessError) return res.status(error.status).json({ code: error.code, message: error.message });
      next(error);
    }
  }), async (req: any, res) => {
    req.guestUploadHandlerStarted = true;
    const authedReq = req as AuthenticatedRequest<UploadBody> & { file?: Express.Multer.File; _rejectedMimetype?: string };
    taskTracker.increment();
    try {
      if (!authedReq.file) {
        if (authedReq._rejectedMimetype) {
          return res.status(400).json({ error: INVALID_IMAGE_CONTENT_MESSAGE });
        }
        return res.status(400).json({ error: "No file provided" });
      }

      const verifiedImage = await validateImageContent(authedReq.file.buffer, authedReq.file.mimetype);
      const objectId = `${randomUUID()}${verifiedImage.extension}`;
      const objectPath = `/uploads/${objectId}`;
      if (req.guest) {
        const live = await findLiveGuest({ id: req.guest.id });
        if (!live || live.role !== "editor") throw new GuestAccessError();
        const reserved = await db.execute(sql`UPDATE upload_intents SET object_path = ${objectPath}, reserved_bytes = ${authedReq.file.size}
          WHERE object_path = ${req.guestUploadPath} AND guest_id = ${req.guest.id}
            AND expires_at > now() RETURNING id`);
        if (!reserved.rows.length) throw new GuestAccessError("guest_upload_expired");
        req.guestUploadPath = objectPath;
      } else {
        const uploadUserId = resolveUserId(authedReq);
        await storage.reservePhotoUploadIntent(objectPath, uploadUserId, authedReq.file.size);
        req.photoUploadIntentPath = objectPath;
      }
      const objectName = toStorageObjectName(objectPath);
      const localFallback = path.join(UPLOADS_DIR, objectId);
      req.guestUploadWriteStarted = !!req.guest;
      req.photoUploadWriteStarted = !req.guest;
      await putToObjectStorage(
        BUCKET_NAME,
        objectName,
        authedReq.file.buffer,
        verifiedImage.contentType,
        localFallback,
        getImageUploadSignal(req),
      );
      console.log(`Upload success: file="${objectId}", size=${authedReq.file.size}, type=${verifiedImage.contentType}`);

      // Guest uploads use a pre-existing, session-scoped reservation. Recheck
      // it before returning the object key; account uploads reserved bytes
      // before the storage write above.
      if (req.guest) {
        const live = await findLiveGuest({ id: req.guest.id });
        const intent = await db.execute(sql`SELECT id FROM upload_intents
          WHERE object_path=${objectPath} AND guest_id=${req.guest.id} AND expires_at > now()`);
        if (!live || live.role !== "editor" || !intent.rows.length) throw new GuestAccessError();
        req.guestUploadComplete = true;
      }

      res.json({
        objectPath,
        metadata: {
          name: authedReq.file.originalname,
          size: authedReq.file.size,
          contentType: verifiedImage.contentType,
        },
      });
    } catch (error: any) {
      if (error instanceof GuestAccessError) return res.status(error.status).json({ code: error.code, message: error.message });
      if (error instanceof InvalidImageContentError) {
        return res.status(400).json({ error: INVALID_IMAGE_CONTENT_MESSAGE });
      }
      if (error instanceof PhotoStorageQuotaExceededError) {
        return res.status(413).json({ error: error.message });
      }
      console.error("Error uploading file:", error?.message || error, error?.stack);
      res.status(500).json({ error: "Failed to upload file" });
    } finally {
      if (req.guestUploadPath && !req.guestUploadComplete) {
        // Once a write may have started, keep its durable intent and charged
        // bytes until bounded orphan maintenance confirms removal. Deleting
        // the row before best-effort blob deletion could strand untracked data.
        if (!req.guestUploadWriteStarted) {
          await storage.resolveUploadIntent(req.guestUploadPath).catch(() => {});
        }
      }
      if (req.photoUploadIntentPath && !req.photoUploadWriteStarted) {
        await storage.resolveUploadIntent(req.photoUploadIntentPath).catch(() => {});
      }
      releaseImageUploadAdmission(authedReq);
      taskTracker.decrement();
    }
  });

  app.get("/uploads/:filename", isAuthenticated, isApproved, async (req: any, res) => {
    try {
      const filename = req.params.filename;
      if (typeof filename !== "string" || !/^[A-Za-z0-9._-]+$/.test(filename) || filename.length > 255 || filename === "." || filename === "..") {
        return res.status(400).json({ error: "Invalid filename" });
      }

      const storageKey = `/uploads/${filename}`;
      const requestingUserId = (req as AuthenticatedRequest).user.claims.sub;
      const photo = await storage.getPhotoByStorageKey(storageKey);
      if (photo) {
        const access = await verifySessionAccess(photo.sessionId, requestingUserId);
        if (!access) {
          return res.status(403).json({ error: "Access denied" });
        }
      } else {
        const ownerUserId = requestingUserId;
        const [userRecord, userSettingsRecord] = await Promise.all([
          authStorage.getUser(ownerUserId),
          storage.getUserSettings(ownerUserId),
        ]);
        const isOwnAvatar = userRecord?.customAvatarKey === storageKey;
        const isOwnLogo = userSettingsRecord?.companyLogoKey === storageKey;
        if (!isOwnAvatar && !isOwnLogo) {
          return res.status(403).json({ error: "Access denied" });
        }
      }

      const ext = path.extname(filename).toLowerCase();
      const mimeTypes: Record<string, string> = {
        ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
        ".gif": "image/gif", ".webp": "image/webp", ".heic": "image/heic",
        ".heif": "image/heif", ".bmp": "image/bmp", ".tiff": "image/tiff",
      };
      const headers = {
        "Content-Type": mimeTypes[ext] || "application/octet-stream",
        "Cache-Control": "private, no-store, no-cache, must-revalidate",
      };
      let servedFromGcs = false;
      if (!useLocalBrowserTestImageStorage) {
        try {
          const gcsFile = objectStorageClient.bucket(BUCKET_NAME).file(toStorageObjectName(`/uploads/${filename}`));
          const [existsInGcs] = await Promise.race([
            gcsFile.exists(),
            new Promise<[boolean]>(resolve => setTimeout(() => { console.warn("[GCS] exists() timed out for /uploads/%s — treating as not found", filename); resolve([false]); }, 5000)),
          ]);
          if (existsInGcs) {
            res.set(headers);
            gcsFile.createReadStream().on("error", (err) => { console.error("GCS stream error:", err); if (!res.headersSent) res.status(500).json({ error: "Stream failed" }); }).pipe(res);
            servedFromGcs = true;
          }
        } catch {
          // GCS unavailable in dev environment — fall through to local disk
        }
      }
      if (servedFromGcs) return;
      const filePath = path.join(UPLOADS_DIR, filename);
      try {
        await fs.access(filePath);
      } catch {
        return res.status(404).json({ error: "File not found", message: "The file may still be uploading or was moved. Try again in a moment." });
      }
      res.set(headers);
      const { createReadStream } = await import("fs");
      createReadStream(filePath).on("error", (err) => { console.error("File stream error:", err); if (!res.headersSent) res.status(500).json({ error: "Stream failed" }); }).pipe(res);
    } catch (error) {
      console.error("Error serving file:", error);
      res.status(500).json({ error: "Failed to serve file" });
    }
  });
}

export function registerPhotoRoutes(app: Express, context: PhotoRouteContext): void {
  const {
    uploadsDir: UPLOADS_DIR,
    bucketName: BUCKET_NAME,
    toStorageObjectName,
  } = context;

  // Photos - all operations verify session access
  app.get("/api/sessions/:sessionId/photos", isAuthenticated, async (req: any, res) => {
    try {
      const access = await verifySessionAccess(parseInt(req.params.sessionId), (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (req.query.scanPage === "1") {
        const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 50));
        const afterId = Math.max(0, parseInt(req.query.afterId) || 0);
        const requestedMaxId = req.query.snapshotMaxId === undefined
          ? undefined
          : parseInt(req.query.snapshotMaxId);
        const page = await storage.getStickerScanPhotoPage(
          access.session.id, limit, afterId, requestedMaxId,
        );
        res.json({ ...page, limit, afterId });
      } else if (req.query.limit !== undefined || req.query.offset !== undefined) {
        const limit = Math.max(1, parseInt(req.query.limit) || 50);
        const offset = Math.max(0, parseInt(req.query.offset) || 0);
        const { photos, total } = await storage.getSessionPhotosPaginated(access.session.id, limit, offset);
        res.json({ photos, total, limit, offset });
      } else {
        const photos = await storage.getSessionPhotos(access.session.id);
        res.json(photos);
      }
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch photos" });
    }
  });

  app.get("/api/sessions/:sessionId/detail-photo-review", isAuthenticated, async (req: any, res) => {
    try {
      const sessionId = parseInt(req.params.sessionId, 10);
      if (!Number.isSafeInteger(sessionId) || sessionId <= 0) {
        return res.status(400).json({ message: "Invalid session ID" });
      }
      const access = await verifySessionAccess(
        sessionId,
        (req as AuthenticatedRequest).user.claims.sub,
        getTesterOwner(req as AuthenticatedRequest),
      );
      if (!access) return res.status(404).json({ message: "Session not found" });
      // Inspect the complete set, never a page-sized subset.
      const sessionPhotos = await storage.getSessionPhotos(sessionId);
      const photosById = new Map(sessionPhotos.map((photo) => [photo.id, photo]));
      const unresolved = sessionPhotos
        .filter((photo) => {
          if (!photo.isDetailShot || photo.parentPhotoId == null) return false;
          if (photo.linkedPinLabel?.trim() || photo.intentionalUnassigned) return false;
          const parent = photosById.get(photo.parentPhotoId);
          return !!parent && parent.sessionId === photo.sessionId;
        })
        .map(({ id, originalFilename, parentPhotoId, aisle, section }) => ({
          id, originalFilename, parentPhotoId, aisle, section,
        }));
      res.json(unresolved);
    } catch {
      res.status(500).json({ message: "Failed to review detail photo links" });
    }
  });

  app.post("/api/sessions/:sessionId/photos", isAuthenticated, async (req: any, res) => {
    const r = req as AuthenticatedRequest<PhotoCreateBody>; // typed access — TODO(req-typing): migrate all handlers
    try {
      const userId = resolveUserId(r);
      const access = await verifySessionAccess(parseInt(r.params.sessionId as string), userId, getTesterOwner(r));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to add photos" });
      const lockMsg = checkLocked(access.session, access.role);
      if (lockMsg) return res.status(403).json({ message: lockMsg });

      const parsed = insertPhotoBodySchema.safeParse(r.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid photo data", errors: parsed.error.flatten().fieldErrors });
      }
      const displayName = r.user.claims.first_name
        ? `${r.user.claims.first_name} ${r.user.claims.last_name || ""}`.trim()
        : r.user.claims.email || userId;
      const ext = (parsed.data.originalFilename || "photo.jpg").match(/\.[^.]+$/)?.[0] || ".jpg";
      const { autoSection, autoSectionStep, ...photoData } = parsed.data;
      const photo = await storage.atomicCreatePhoto({
        ...photoData,
        sessionId: access.session.id,
        userId,
        uploadedBy: displayName,
      }, ext, { autoSection, autoSectionStep });
      console.log(`Photo uploaded: id=${photo.id}, user=${userId}`);
      logActivity(access.session.id, userId, displayName, "photo_uploaded", "photo", photo.id, photo.originalFilename || undefined);
      broadcastToSession(access.session.id, { type: "sync", entity: "photos", sessionId: access.session.id });
      res.json(photo);
    } catch (error) {
      if (error instanceof PhotoRegistrationAccessError) {
        return res.status(error.reason === "session_not_found" ? 404 : 403).json({ message: error.message });
      }
      if (error instanceof InvalidPhotoUploadIntentError) {
        return res.status(400).json({ message: "Photo upload is invalid or has already been registered" });
      }
      if (error instanceof PhotoStorageQuotaExceededError) {
        return res.status(413).json({ message: error.message });
      }
      console.error("Error creating photo:", error);
      res.status(500).json({ message: "Failed to create photo" });
    }
  });

  app.patch("/api/photos/:id", isAuthenticated, typed(async (req, res) => {
    try {
      const photo = await storage.getPhoto(parseInt(req.params.id));
      if (!photo) return res.status(404).json({ message: "Photo not found" });
      const access = await verifySessionAccess(photo.sessionId, (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Photo not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to edit photos" });
      { const lockMsg = checkLocked(access.session, access.role); if (lockMsg) return res.status(403).json({ message: lockMsg }); }

      const parsedPhoto = patchPhotoSchema.safeParse(req.body);
      if (!parsedPhoto.success) {
        return res.status(400).json({ message: "Invalid photo update data", errors: parsedPhoto.error.flatten().fieldErrors });
      }
      const { aisle, section, rotation, notes, isDetailShot, isAlternateViewpoint, parentPhotoId, pinScale, linkReason, linkedPinLabel, intentionalUnassigned } = parsedPhoto.data;
      // Authorizing the edited photo does not authorize an independent parent ID.
      if (parentPhotoId !== undefined && parentPhotoId !== null) {
        const parent = await storage.getPhoto(parentPhotoId);
        if (!parent || parent.sessionId !== photo.sessionId) {
          return res.status(404).json({ message: "Photo not found" });
        }
      }
      const safeUpdate: Record<string, any> = {};
      if (aisle !== undefined) safeUpdate.aisle = aisle;
      if (section !== undefined) safeUpdate.section = section;
      if (rotation !== undefined) safeUpdate.rotation = rotation;
      if (notes !== undefined) safeUpdate.notes = notes;
      if (isDetailShot !== undefined) safeUpdate.isDetailShot = isDetailShot;
      if (isAlternateViewpoint !== undefined) safeUpdate.isAlternateViewpoint = isAlternateViewpoint;
      if (parentPhotoId !== undefined) safeUpdate.parentPhotoId = parentPhotoId;
      if (linkReason !== undefined) safeUpdate.linkReason = linkReason;
      if (linkedPinLabel !== undefined) safeUpdate.linkedPinLabel = linkedPinLabel;
      if (pinScale !== undefined && typeof pinScale === "number" && !isNaN(pinScale)) safeUpdate.pinScale = Math.max(0.5, Math.min(5, pinScale));
      const parentChanges = parentPhotoId !== undefined && parentPhotoId !== photo.parentPhotoId;
      const pinAssignmentChanges = linkedPinLabel !== undefined && linkedPinLabel !== photo.linkedPinLabel;
      if (parentPhotoId !== undefined || linkedPinLabel !== undefined || isDetailShot === false) {
        safeUpdate.intentionalUnassigned = false;
      }
      if (intentionalUnassigned !== undefined) {
        const resultingParentId = parentPhotoId !== undefined ? parentPhotoId : photo.parentPhotoId;
        const resultingPinLabel = linkedPinLabel !== undefined ? linkedPinLabel : photo.linkedPinLabel;
        const remainsDetailShot = isDetailShot !== undefined ? isDetailShot : photo.isDetailShot;
        if (intentionalUnassigned && (
          parentChanges || pinAssignmentChanges || !remainsDetailShot
          || resultingParentId == null || !!resultingPinLabel?.trim()
        )) {
          return res.status(400).json({ message: "Only an unassigned linked detail photo can be left intentionally unassigned" });
        }
        safeUpdate.intentionalUnassigned = intentionalUnassigned;
      }
      if (Object.keys(safeUpdate).length === 0) return res.status(400).json({ message: "No valid fields to update" });
      const updated = await storage.updatePhoto(
        photo.id,
        safeUpdate,
        intentionalUnassigned === true ? {
          isDetailShot: photo.isDetailShot,
          parentPhotoId: photo.parentPhotoId,
          linkedPinLabel: photo.linkedPinLabel,
        } : undefined,
      );
      if (!updated) {
        return intentionalUnassigned === true
          ? res.status(409).json({ message: "The photo link changed; review this photo again" })
          : res.status(404).json({ message: "Photo not found" });
      }

      if (parentChanges || isDetailShot === false) {
        await storage.clearParentPinLinksForPhoto(photo.id);
        broadcastToSession(photo.sessionId, { type: "sync", entity: "pins", sessionId: photo.sessionId });
      }

      if (safeUpdate.section !== undefined || safeUpdate.aisle !== undefined) {
        const { db } = await import("../db");
        await db.transaction(async () => {
          const entryUpdate: Record<string, any> = {};
          if (safeUpdate.section !== undefined) entryUpdate.section = safeUpdate.section;
          if (safeUpdate.aisle !== undefined) entryUpdate.aisle = safeUpdate.aisle;

          const photoPins = await storage.getPhotoPins(photo.id);
          const committedPins = photoPins.filter(p => p.entryId);
          for (const pin of committedPins) {
            if (pin.entryId) {
              await storage.updateEntry(pin.entryId, entryUpdate);
            }
          }

          const sessionPhotos = await storage.getSessionPhotos(photo.sessionId);
          const detailShots = sessionPhotos.filter(p => p.parentPhotoId === photo.id);
          for (const ds of detailShots) {
            await storage.updatePhoto(ds.id, entryUpdate);
            const dsPins = await storage.getPhotoPins(ds.id);
            for (const dp of dsPins.filter(p => p.entryId)) {
              if (dp.entryId) await storage.updateEntry(dp.entryId, entryUpdate);
            }
          }
        });
      }

      if (safeUpdate.parentPhotoId !== undefined && safeUpdate.parentPhotoId !== null) {
        const parentPhoto = await storage.getPhoto(safeUpdate.parentPhotoId);
        if (parentPhoto && (parentPhoto.aisle || parentPhoto.section)) {
          const { db } = await import("../db");
          await db.transaction(async () => {
            const inheritUpdate: Record<string, any> = {};
            if (parentPhoto.aisle) inheritUpdate.aisle = parentPhoto.aisle;
            if (parentPhoto.section) inheritUpdate.section = parentPhoto.section;
            await storage.updatePhoto(photo.id, inheritUpdate);
            const dsPins = await storage.getPhotoPins(photo.id);
            for (const dp of dsPins.filter(p => p.entryId)) {
              if (dp.entryId) await storage.updateEntry(dp.entryId, inheritUpdate);
            }
          });
        }
      }

      res.json(updated);
      broadcastToSession(photo.sessionId, { type: "sync", entity: "photos", sessionId: photo.sessionId });
      if (safeUpdate.aisle !== undefined || safeUpdate.section !== undefined) {
        broadcastToSession(photo.sessionId, { type: "sync", entity: "entries", sessionId: photo.sessionId });
      }
    } catch (error) {
      res.status(500).json({ message: "Failed to update photo" });
    }
  }));

  app.post("/api/photos/:id/duplicate", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const original = await storage.getPhoto(parseInt(req.params.id));
      if (!original) return res.status(404).json({ message: "Photo not found" });
      const access = await verifySessionAccess(original.sessionId, userId, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Photo not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to duplicate photos" });
      const lockMsg = checkLocked(access.session, access.role);
      if (lockMsg) return res.status(403).json({ message: lockMsg });
      const displayName = (req as AuthenticatedRequest).user.claims.first_name || (req as AuthenticatedRequest).user.claims.username || userId;

      // Generate a unique storage key for the copied file so the two photos are independent
      const safeLocalSource = resolveLocalUploadPath(UPLOADS_DIR, original.objectStorageKey);
      if (!safeLocalSource) {
        return res.status(400).json({ message: "Photo storage key is invalid" });
      }
      const sourceKey = canonicalPhysicalObjectKey(original.objectStorageKey);
      const ext = path.extname(safeLocalSource.filename);
      const newId = `${randomUUID()}${ext}`;
      const newObjectPath = `/uploads/${newId}`;
      const srcObjectName = toStorageObjectName(sourceKey);
      const destObjectName = toStorageObjectName(newObjectPath);
      const localSrcPath = safeLocalSource.path;
      const localDestPath = path.join(UPLOADS_DIR, newId);
      const reservedBytes = original.fileSize && original.fileSize > 0
        ? original.fileSize
        : IMAGE_UPLOAD_MAX_BYTES;

      await storage.reservePhotoUploadIntent(newObjectPath, userId, reservedBytes);
      try {
        // Server-side GCS copy — no bandwidth cost, works even for large files
        await objectStorageClient.bucket(BUCKET_NAME).file(srcObjectName)
          .copy(objectStorageClient.bucket(BUCKET_NAME).file(destObjectName));
      } catch {
        // Fall back to local-disk copy if GCS is unavailable
        try {
          const [realUploadsDir, realSourcePath] = await Promise.all([
            fs.realpath(UPLOADS_DIR),
            fs.realpath(localSrcPath),
          ]);
          if (path.dirname(realSourcePath) !== realUploadsDir) {
            throw new Error("Photo source resolves outside uploads directory");
          }
          await fs.copyFile(realSourcePath, localDestPath);
        } catch (copyErr) {
          // Both copy paths failed — abort so no DB row is created pointing to
          // the original's storage object (which would cause data loss on delete).
          console.error("Photo duplicate: storage copy failed, aborting:", copyErr);
          return res.status(502).json({ message: "Failed to copy photo file — please try again" });
        }
      }

      const newPhoto = await storage.atomicCreatePhoto({
        sessionId:        original.sessionId,
        userId:           userId,
        uploadedBy:       original.uploadedBy,
        objectStorageKey: newObjectPath,
        originalFilename: original.originalFilename,
        mimeType:         original.mimeType,
        width:            original.width,
        height:           original.height,
        exifTimestamp:    original.exifTimestamp,
        exifGps:          original.exifGps,
        rotation:         original.rotation ?? 0,
        aisle:            original.aisle,
        section:          original.section,
        notes:            original.notes,
        isDetailShot:     original.isDetailShot ?? false,
        isAlternateViewpoint: original.isAlternateViewpoint ?? false,
        parentPhotoId:    original.parentPhotoId,
        intentionalUnassigned: false,
        pinScale:         original.pinScale ?? 1,
        fileSize:         reservedBytes,
      }, ext, undefined, {
        preserveOriginalFilename: true,
        preserveCreatedAt: original.createdAt,
      });
      res.json(newPhoto);
      broadcastToSession(original.sessionId, { type: "sync", entity: "photos", sessionId: original.sessionId });
      logActivity(original.sessionId, userId, displayName, "photo_duplicated", "photo", newPhoto.id, original.originalFilename || undefined);
    } catch (error) {
      if (error instanceof PhotoStorageQuotaExceededError) {
        return res.status(413).json({ message: error.message });
      }
      res.status(500).json({ message: "Failed to duplicate photo" });
    }
  });

  app.delete("/api/photos/:id", isAuthenticated, async (req: any, res) => {
    try {
      const photo = await storage.getPhoto(parseInt(req.params.id));
      if (!photo) return res.status(404).json({ message: "Photo not found" });
      const access = await verifySessionAccess(photo.sessionId, (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Photo not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to delete photos" });
      const lockMsg = checkLocked(access.session, access.role);
      if (lockMsg) return res.status(403).json({ message: lockMsg });

      const keepFile = req.query.keepFile === "1";

      await executePhotoDeletion(photo, {
        deletePhotoFromDb: (id) => storage.deletePhoto(id, keepFile ? (req as AuthenticatedRequest).user.claims.sub : undefined),
        isObjectKeyShared: (key, excludeId) => storage.isObjectKeyShared(key, excludeId),
        recordStorageCleanupRetry: (key) => storage.recordStorageCleanupRetry(key),
        deleteStorageFile: async (key) => {
          const physicalKey = canonicalPhysicalObjectKey(key);
          const filename = physicalKey.startsWith("/uploads/") ? physicalKey.slice("/uploads/".length) : physicalKey.replace(/^\/+/, "");
          const filePath = path.join(UPLOADS_DIR, filename);
          await objectStorageClient.bucket(BUCKET_NAME).file(toStorageObjectName(physicalKey)).delete({ ignoreNotFound: true });
          try {
            await fs.unlink(filePath);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
        },
      }, keepFile);

      logActivity(photo.sessionId, (req as AuthenticatedRequest).user.claims.sub, (req as AuthenticatedRequest).user.claims.username, "photo_deleted", "photo", photo.id, photo.originalFilename || undefined);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete photo" });
    }
  });

  app.post("/api/sessions/:id/photos/restore", isAuthenticated, createPhotoRestoreHandler(UPLOADS_DIR));
}
