import type { Express } from "express";
import { and, eq, isNull, or } from "drizzle-orm";
import { insertEntrySchema, insertPinSchema, photos, pins, entries } from "@shared/schema";
import { db } from "../db";
import { DraftPinRestoreConflictError, storage } from "../storage";
import { decryptEntry, encryptEntry } from "../encryption";
import {
  acquireSharedEncodingLock,
  canEdit,
  checkLocked,
  deriveAdvisoryLockKeys,
  getEncryptionKey,
  getTesterOwner,
  isAuthenticated,
  isOwner,
  logActivity,
  resolveUserId,
  verifySessionAccess,
} from "./context";
import { broadcastToSession, broadcastToSessionOwners, getOnlineUsers } from "./realtime";
import {
  entryPinCommitSchema,
  linkPinSchema,
  patchEntrySchema,
  patchPinFlagSchema,
  patchPinSchema,
  typed,
} from "./schemas";
import { selectPrimaryPinForEntry } from "@shared/pinLinking";
import { autoLinkChildPinsForPhoto } from "../lib/childPinAutoLinker";
import type { AuthenticatedRequest, EntryCreateBody, PinCreateBody } from "./request-types";
import { validateGreenStickerGeometry } from "@shared/greenStickerGeometry";
import { z } from "zod";

export function registerEntryPinRoutes(app: Express): void {
  app.get("/api/sessions/:sessionId/pins", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const access = await verifySessionAccess(parseInt(req.params.sessionId), userId, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (req.query.limit !== undefined || req.query.offset !== undefined) {
        const limit = Math.max(1, parseInt(req.query.limit) || 50);
        const offset = Math.max(0, parseInt(req.query.offset) || 0);
        const { pins, total } = await storage.getSessionPinsPaginated(access.session.id, limit, offset);
        res.json({ pins, total, limit, offset });
      } else {
        const sessionPins = await storage.getSessionPins(access.session.id);
        res.json(sessionPins);
      }
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch pins" });
    }
  });

  // Entries CRUD - all operations verify session access + encoding
  app.get("/api/sessions/:sessionId/entries", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const access = await verifySessionAccess(parseInt(req.params.sessionId), userId, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      const encKey = isOwner(access.role) ? await getEncryptionKey(userId) : await getEncryptionKey(access.session.userId);
      if (req.query.limit) {
        const limit = parseInt(req.query.limit) || 50;
        const offset = parseInt(req.query.offset) || 0;
        const { entries: rawEntries, total } = await storage.getSessionEntriesPaginated(access.session.id, limit, offset);
        const result = encKey ? rawEntries.map(e => decryptEntry(e, encKey, { strict: false }) as any) : rawEntries;
        res.json({ entries: result, total, limit, offset });
      } else {
        const rawEntries = await storage.getSessionEntries(access.session.id);
        const result = encKey ? rawEntries.map(e => decryptEntry(e, encKey, { strict: false }) as any) : rawEntries;
        res.json(result);
      }
    } catch (error) {
      console.error("Error fetching entries:", error);
      res.status(500).json({ message: "Failed to fetch entries" });
    }
  });

  app.post("/api/sessions/:sessionId/entries", isAuthenticated, async (req: any, res) => {
    const r = req as AuthenticatedRequest<EntryCreateBody>; // typed access — TODO(req-typing): migrate all handlers
    try {
      const userId = resolveUserId(r);
      const access = await verifySessionAccess(parseInt(r.params.sessionId as string), userId, getTesterOwner(r));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to add entries" });
      const lockMsg = checkLocked(access.session, access.role);
      if (lockMsg) return res.status(403).json({ message: lockMsg });

      if (!r.body || typeof r.body !== "object" || Array.isArray(r.body)) {
        return res.status(400).json({ message: "Entry data must be an object" });
      }
      const operationId = r.get("Idempotency-Key");
      if (operationId !== undefined && !/^[A-Za-z0-9._:-]{1,128}$/.test(operationId)) {
        return res.status(400).json({ message: "Invalid Idempotency-Key" });
      }
      const pinCommitResult = r.body.pinCommit === undefined
        ? undefined
        : entryPinCommitSchema.safeParse(r.body.pinCommit);
      if (pinCommitResult && !pinCommitResult.success) {
        return res.status(400).json({ message: "Invalid pin commit data" });
      }
      const pinCommit = pinCommitResult?.success ? pinCommitResult.data : undefined;
      if (pinCommit && !operationId) {
        return res.status(400).json({ message: "Idempotency-Key is required to commit an entry pin" });
      }
      const { pinCommit: _pinCommit, ...entryBody } = r.body;
      const photoReference = z.number().int().positive().nullable().optional().safeParse(entryBody.photoId);
      if (!photoReference.success) {
        return res.status(400).json({ message: "Invalid photo reference" });
      }

      const [lk1, lk2] = deriveAdvisoryLockKeys(access.session.userId);
      const { entry, encKey, created, committedPinId } = await db.transaction(async (tx) => {
        await acquireSharedEncodingLock(tx, lk1, lk2);
        if (photoReference.data !== undefined && photoReference.data !== null) {
          const [entryPhoto] = await tx.select({ id: photos.id }).from(photos).where(and(
            eq(photos.id, photoReference.data),
            eq(photos.sessionId, access.session.id),
          )).limit(1);
          if (!entryPhoto) throw new Error("ENTRY_PHOTO_NOT_FOUND");
        }
        const key = await getEncryptionKey(access.session.userId);
        let entry = operationId
          ? (await tx.select().from(entries).where(and(
              eq(entries.sessionId, access.session.id),
              eq(entries.userId, userId),
              eq(entries.clientOperationId, operationId),
            )).limit(1))[0]
          : undefined;
        let created = false;

        if (!entry) {
          let rawData: any = {
            ...entryBody,
            sessionId: access.session.id,
            userId,
            clientOperationId: operationId ?? null,
          };
          if (key) rawData = encryptEntry(rawData, key) as any;
          const parsed = insertEntrySchema.parse(rawData);
          const insertedRows = operationId
            ? await tx.insert(entries).values(parsed).onConflictDoNothing({
                target: [entries.sessionId, entries.userId, entries.clientOperationId],
              }).returning()
            : await tx.insert(entries).values(parsed).returning();
          entry = insertedRows[0];
          created = !!entry;
          if (!entry && operationId) {
            entry = (await tx.select().from(entries).where(and(
              eq(entries.sessionId, access.session.id),
              eq(entries.userId, userId),
              eq(entries.clientOperationId, operationId),
            )).limit(1))[0];
          }
          if (!entry) throw new Error("ENTRY_OPERATION_CONFLICT");
        }

        let committedPinId: number | undefined;
        if (pinCommit) {
          const [pinPhoto] = await tx.select({ id: photos.id }).from(photos).where(and(
            eq(photos.id, pinCommit.photoId),
            eq(photos.sessionId, access.session.id),
          )).limit(1);
          if (!pinPhoto) throw new Error("ENTRY_PIN_PHOTO_NOT_FOUND");

          const pinValues = {
            photoId: pinPhoto.id,
            entryId: entry.id,
            draftClientId: pinCommit.draftClientId,
            xPercent: pinCommit.xPercent,
            yPercent: pinCommit.yPercent,
            label: pinCommit.label ?? null,
            reelCount: pinCommit.reelCount ?? 1,
            wireDetails: pinCommit.wireDetails ?? null,
            vendorCode: pinCommit.vendorCode ?? null,
            footage: pinCommit.footage ?? null,
            flagged: pinCommit.flagged ?? false,
            flagReason: pinCommit.flagReason ?? null,
            updatedAt: new Date(),
          };
          const [savedPin] = await tx.insert(pins).values(pinValues).onConflictDoUpdate({
            target: [pins.photoId, pins.draftClientId],
            set: {
              entryId: entry.id,
              xPercent: pinValues.xPercent,
              yPercent: pinValues.yPercent,
              label: pinValues.label,
              reelCount: pinValues.reelCount,
              wireDetails: pinValues.wireDetails,
              vendorCode: pinValues.vendorCode,
              footage: pinValues.footage,
              flagged: pinValues.flagged,
              flagReason: pinValues.flagReason,
              updatedAt: pinValues.updatedAt,
            },
            setWhere: or(isNull(pins.entryId), eq(pins.entryId, entry.id)),
          }).returning({
            id: pins.id,
            parentPinId: pins.parentPinId,
            wireDetails: pins.wireDetails,
            vendorCode: pins.vendorCode,
            footage: pins.footage,
            reelCount: pins.reelCount,
          });
          let committedPinRow: {
            id: number;
            parentPinId: number | null;
            wireDetails: string | null;
            vendorCode: string | null;
            footage: number | null;
            reelCount: number | null;
          } | undefined = savedPin;
          if (savedPin) {
            committedPinId = savedPin.id;
          } else {
            const [existingPin] = await tx.select({
              id: pins.id,
              entryId: pins.entryId,
              parentPinId: pins.parentPinId,
              wireDetails: pins.wireDetails,
              vendorCode: pins.vendorCode,
              footage: pins.footage,
              reelCount: pins.reelCount,
            }).from(pins).where(and(
              eq(pins.photoId, pinPhoto.id),
              eq(pins.draftClientId, pinCommit.draftClientId),
            )).limit(1);
            if (!existingPin || existingPin.entryId !== entry.id) {
              throw new Error("ENTRY_PIN_ALREADY_COMMITTED");
            }
            committedPinId = existingPin.id;
            committedPinRow = existingPin;
          }

          if (committedPinRow) {
            const counterpartSync = {
              entryId: entry.id,
              wireDetails: committedPinRow.wireDetails,
              vendorCode: committedPinRow.vendorCode,
              footage: committedPinRow.footage,
              reelCount: committedPinRow.reelCount,
              updatedAt: pinValues.updatedAt,
            };
            // If this is a child pin linked to a draft parent pin, commit the parent pin (and any draft siblings) to the same entry.
            if (committedPinRow.parentPinId != null) {
              const [linkedParent] = await tx
                .select({ id: pins.id, entryId: pins.entryId })
                .from(pins)
                .innerJoin(photos, and(eq(pins.photoId, photos.id), eq(photos.sessionId, access.session.id)))
                .where(eq(pins.id, committedPinRow.parentPinId))
                .limit(1);
              if (linkedParent && linkedParent.entryId == null) {
                await tx.update(pins).set(counterpartSync).where(and(eq(pins.id, linkedParent.id), isNull(pins.entryId)));
              }
              if (linkedParent) {
                await tx.update(pins).set(counterpartSync).where(and(
                  eq(pins.parentPinId, linkedParent.id),
                  isNull(pins.entryId),
                ));
              }
            }
            // If this is a parent pin with linked draft child pins, commit those child pins to the same entry.
            const linkedDraftChildren = await tx
              .select({ id: pins.id })
              .from(pins)
              .innerJoin(photos, and(eq(pins.photoId, photos.id), eq(photos.sessionId, access.session.id)))
              .where(and(eq(pins.parentPinId, committedPinRow.id), isNull(pins.entryId)));
            for (const child of linkedDraftChildren) {
              await tx.update(pins).set(counterpartSync).where(and(eq(pins.id, child.id), isNull(pins.entryId)));
            }
          }
        }

        return { entry, encKey: key, created, committedPinId };
      });
      if (entry.photoId) {
        try {
          await storage.resolveParentPinForDetailShot(entry.photoId, entry.id, access.session.id);
        } catch (resolveErr) {
          console.error("Non-fatal: failed to resolve parent pin for detail shot", resolveErr);
        }
      }
      if (created) await storage.updateSession(access.session.id, {});
      const result = encKey ? decryptEntry(entry, encKey) : entry;
      if (created) {
        const username = r.user.claims.first_name || r.user.claims.email || userId;
        logActivity(access.session.id, userId, username, "entry_created", "entry", entry.id, result.reelTag || undefined);
      }
      broadcastToSession(access.session.id, { type: "sync", entity: "entries", sessionId: access.session.id });
      if (pinCommit) {
        broadcastToSession(access.session.id, { type: "sync", entity: "pins", sessionId: access.session.id });
      }
      res.json(committedPinId === undefined ? result : { ...result, committedPinId });
    } catch (error) {
      if (error instanceof Error && error.message === "ENCODING_TOGGLE_IN_PROGRESS") {
        return res.status(503).json({ message: "Encryption is being reconfigured — please retry in a moment." });
      }
      if (error instanceof Error && (
        error.message === "ENTRY_PIN_PHOTO_NOT_FOUND" || error.message === "ENTRY_PHOTO_NOT_FOUND"
      )) {
        return res.status(404).json({ message: "Photo not found" });
      }
      if (error instanceof Error && error.message === "ENTRY_PIN_ALREADY_COMMITTED") {
        return res.status(409).json({ message: "The pin is already committed to another entry" });
      }
      if (
        (error as any)?.code === "23505" &&
        (error as any)?.constraint === "pins_photo_label_unique"
      ) {
        return res.status(409).json({ message: "A pin with that label already exists on this photo" });
      }
      if (error instanceof z.ZodError) {
        return res.status(400).json({ message: "Invalid entry data", errors: error.flatten().fieldErrors });
      }
      console.error("Error creating entry:", error);
      res.status(500).json({ message: "Failed to create entry" });
    }
  });

  app.patch("/api/entries/:id", isAuthenticated, typed(async (req, res) => {
    try {
      const userId = resolveUserId(req);
      const entry = await storage.getEntry(parseInt(req.params.id));
      if (!entry) return res.status(404).json({ message: "Entry not found" });
      const access = await verifySessionAccess(entry.sessionId, userId, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Entry not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to edit entries" });
      const lockMsg = checkLocked(access.session, access.role);
      if (lockMsg) return res.status(403).json({ message: lockMsg });

      const parsedEntry = patchEntrySchema.safeParse(req.body);
      if (!parsedEntry.success) {
        return res.status(400).json({ message: "Invalid entry update data", errors: parsedEntry.error.flatten().fieldErrors });
      }

      const { serverUpdatedAt, ...entryFields } = parsedEntry.data;
      const safeBody: Record<string, any> = {};
      for (const [key, val] of Object.entries(entryFields)) {
        if (val !== undefined) safeBody[key] = val;
      }
      const [lk1, lk2] = deriveAdvisoryLockKeys(access.session.userId);
      const outcome = await db.transaction(async (tx) => {
        await acquireSharedEncodingLock(tx, lk1, lk2);
        // The authorization snapshot above is not a concurrency check. Lock and
        // reread the current row so revision validation and both writes serialize.
        const [current] = await tx.select().from(entries)
          .where(eq(entries.id, entry.id)).for("update");
        if (!current) return { kind: "missing" } as const;
        if (serverUpdatedAt &&
            current.updatedAt.toISOString() !== new Date(serverUpdatedAt).toISOString()) {
          return { kind: "conflict" } as const;
        }
        if (safeBody.photoId !== undefined && safeBody.photoId !== null) {
          const [entryPhoto] = await tx.select({ id: photos.id }).from(photos).where(and(
            eq(photos.id, safeBody.photoId),
            eq(photos.sessionId, current.sessionId),
          )).limit(1);
          if (!entryPhoto) return { kind: "photo-not-found" } as const;
        }
        const key = await getEncryptionKey(access.session.userId);
        let updateData: any = safeBody;
        if (key) updateData = encryptEntry(updateData, key) as any;
        const updatedAt = new Date(Math.max(Date.now(), current.updatedAt.getTime() + 1));
        const [row] = await tx.update(entries)
          .set({ ...updateData, updatedAt })
          .where(eq(entries.id, entry.id))
          .returning();
        const pinSync: Record<string, any> = {};
        if (safeBody.reelTag !== undefined) pinSync.wireDetails = safeBody.reelTag;
        if (safeBody.manufacturer !== undefined) pinSync.vendorCode = safeBody.manufacturer;
        if (safeBody.footage !== undefined || safeBody.reelCount !== undefined) {
          const count = Math.max(1, row.reelCount ?? 1);
          pinSync.footage = row.footage == null ? null : row.footage / count;
          pinSync.reelCount = row.reelCount;
        }
        const syncedPins = Object.keys(pinSync).length > 0;
        if (syncedPins) {
          await tx.update(pins).set({ ...pinSync, updatedAt: new Date() })
            .where(eq(pins.entryId, entry.id));
        }
        return { kind: "updated", updated: row, encKey: key, syncedPins } as const;
      });
      if (outcome.kind === "missing") {
        return res.status(404).json({ message: "Entry not found" });
      }
      if (outcome.kind === "conflict") {
        return res.status(409).json({ message: "This entry was modified by another user — undo skipped." });
      }
      if (outcome.kind === "photo-not-found") {
        return res.status(404).json({ message: "Photo not found" });
      }
      const { updated, encKey, syncedPins } = outcome;
      const result = encKey && updated ? decryptEntry(updated, encKey) : updated;

      if (syncedPins) {
        broadcastToSession(entry.sessionId, { type: "sync", entity: "pins", sessionId: entry.sessionId });
      }

      if (safeBody.section !== undefined || safeBody.aisle !== undefined) {
        const [allSessionPins, sessionPhotos] = await Promise.all([
          storage.getSessionPins(entry.sessionId),
          storage.getSessionPhotos(entry.sessionId),
        ]);
        const photoMap = new Map(sessionPhotos.map(p => [p.id, p]));
        const entryPins = allSessionPins.filter(p => p.entryId === entry.id);
        const primaryPin = selectPrimaryPinForEntry(entryPins, photoMap, entry.photoId);
        if (primaryPin) {
          const { db } = await import("../db");
          await db.transaction(async () => {
            const photoUpdate: Record<string, any> = {};
            if (safeBody.section !== undefined) photoUpdate.section = safeBody.section;
            if (safeBody.aisle !== undefined) photoUpdate.aisle = safeBody.aisle;

            const updatedPhotoIds = new Set<number>();
            const updatedEntryIds = new Set<number>([entry.id]);

            // Start from the primary pin's photo (preferring parent/overview) and include
            // all photos carrying pins for this shared entry plus their detail shots.
            const rootPhotoIds = new Set<number>([primaryPin.photoId]);
            for (const ep of entryPins) {
              rootPhotoIds.add(ep.photoId);
            }
            for (const photoId of [...rootPhotoIds]) {
              for (const ds of sessionPhotos) {
                if (ds.parentPhotoId === photoId) {
                  rootPhotoIds.add(ds.id);
                }
              }
            }

            const sortedPhotoIds = [...rootPhotoIds].sort((a, b) => a - b);
            for (const pid of sortedPhotoIds) {
              if (updatedPhotoIds.has(pid)) continue;
              updatedPhotoIds.add(pid);
              await storage.updatePhoto(pid, photoUpdate);
              const siblingPins = allSessionPins.filter(p => p.photoId === pid && p.entryId && !updatedEntryIds.has(p.entryId));
              for (const sp of siblingPins) {
                if (sp.entryId && !updatedEntryIds.has(sp.entryId)) {
                  updatedEntryIds.add(sp.entryId);
                  await storage.updateEntry(sp.entryId, photoUpdate);
                }
              }
            }
          });
          broadcastToSession(entry.sessionId, { type: "sync", entity: "photos", sessionId: entry.sessionId });
        }
      }

      const username = (req as AuthenticatedRequest).user.claims.first_name || (req as AuthenticatedRequest).user.claims.email || userId;
      logActivity(entry.sessionId, userId, username, "entry_updated", "entry", entry.id);
      broadcastToSession(entry.sessionId, { type: "sync", entity: "entries", sessionId: entry.sessionId });
      res.json(result);
    } catch (error) {
      if (error instanceof Error && error.message === "ENCODING_TOGGLE_IN_PROGRESS") {
        return res.status(503).json({ message: "Encryption is being reconfigured — please retry in a moment." });
      }
      console.error("Error updating entry:", error);
      res.status(500).json({ message: "Failed to update entry" });
    }
  }));

  app.delete("/api/entries/:id", isAuthenticated, async (req: any, res) => {
    try {
      const entry = await storage.getEntry(parseInt(req.params.id));
      if (!entry) return res.status(404).json({ message: "Entry not found" });
      const userId = resolveUserId(req as AuthenticatedRequest);
      const access = await verifySessionAccess(entry.sessionId, userId, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Entry not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to delete entries" });
      const lockMsg = checkLocked(access.session, access.role);
      if (lockMsg) return res.status(403).json({ message: lockMsg });

      const { serverUpdatedAt: entryToken } = req.body || {};
      if (entryToken !== undefined) {
        const current = new Date(entry.updatedAt).toISOString();
        const expectedDate = new Date(entryToken);
        if (!Number.isFinite(expectedDate.getTime()) || current !== expectedDate.toISOString()) {
          return res.status(409).json({ message: "This entry was modified by another user — undo skipped." });
        }
        const deleted = await storage.deleteEntryIfUpdatedAt(entry.id, entry.sessionId, expectedDate);
        if (!deleted) {
          return res.status(409).json({ message: "This entry was modified by another user — undo skipped." });
        }
      } else {
        await storage.deleteEntry(entry.id, entry.sessionId);
      }

      const username = (req as AuthenticatedRequest).user.claims.first_name || (req as AuthenticatedRequest).user.claims.email || userId;
      logActivity(entry.sessionId, userId, username, "entry_deleted", "entry", entry.id);
      broadcastToSession(entry.sessionId, { type: "sync", entity: "entries", sessionId: entry.sessionId });
      broadcastToSession(entry.sessionId, { type: "sync", entity: "pins", sessionId: entry.sessionId });
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete entry" });
    }
  });

  app.get("/api/sessions/:id/incomplete-pins", isAuthenticated, async (req: any, res) => {
    try {
      const sessionId = parseInt(req.params.id);
      const access = await verifySessionAccess(sessionId, (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      const result = await storage.getSessionIncompletePins(sessionId);
      res.json(result);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch incomplete pins" });
    }
  });

  app.get("/api/sessions/:id/flagged-pins", isAuthenticated, async (req: any, res) => {
    try {
      const sessionId = parseInt(req.params.id);
      const access = await verifySessionAccess(sessionId, (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      const flaggedPins = await storage.getSessionFlaggedPins(sessionId);
      const sessionPhotos = await storage.getSessionPhotos(sessionId);
      const photoMap = new Map(sessionPhotos.map(p => [p.id, p]));
      const detailParentIds = new Set(
        sessionPhotos.filter(p => p.isDetailShot && p.parentPhotoId).map(p => p.parentPhotoId!)
      );
      const sessionEntries = await storage.getSessionEntries(sessionId);
      const entryMap = new Map(sessionEntries.map(e => [e.id, e]));
      const enriched = flaggedPins.map(pin => {
        const photo = photoMap.get(pin.photoId);
        let photoUrl: string | null = null;
        if (photo?.objectStorageKey) {
          const key = photo.objectStorageKey;
          photoUrl = key.startsWith("/uploads/") ? key : key.startsWith("/objects/") ? key : `/uploads/${key}`;
        }
        const linkedEntry = pin.entryId ? entryMap.get(pin.entryId) : null;
        return {
          ...pin,
          photoUrl,
          photoFilename: photo?.originalFilename || null,
          photoAisle: photo?.aisle || null,
          photoSection: photo?.section || null,
          hasDetailPhoto: detailParentIds.has(pin.photoId),
          hasNotes: !!(linkedEntry?.notes),
          entryNotes: linkedEntry?.notes || null,
        };
      });
      res.json(enriched);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch flagged pins" });
    }
  });

  app.get("/api/entries/:entryId/pin", isAuthenticated, async (req: any, res) => {
    try {
      const entryId = parseInt(req.params.entryId);
      const entry = await storage.getEntry(entryId);
      if (!entry) return res.status(404).json({ message: "Entry not found" });
      const access = await verifySessionAccess(entry.sessionId, (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Entry not found" });
      const sessionPins = await storage.getSessionPins(entry.sessionId);
      const pin = sessionPins.find(p => p.entryId === entryId);
      if (!pin) return res.status(404).json({ message: "No pin linked to this entry" });
      res.json(pin);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch entry pin" });
    }
  });

  app.patch("/api/pins/:pinId/flag", isAuthenticated, typed(async (req, res) => {
    try {
      const pin = await storage.getPin(parseInt(req.params.pinId));
      if (!pin) return res.status(404).json({ message: "Pin not found" });
      const photo = await storage.getPhoto(pin.photoId);
      if (!photo) return res.status(404).json({ message: "Photo not found" });
      const access = await verifySessionAccess(photo.sessionId, (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Pin not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to flag pins" });
      { const lockMsg = checkLocked(access.session, access.role); if (lockMsg) return res.status(403).json({ message: lockMsg }); }

      const parsedFlag = patchPinFlagSchema.safeParse(req.body);
      if (!parsedFlag.success) {
        return res.status(400).json({ message: "Invalid pin flag data", errors: parsedFlag.error.flatten().fieldErrors });
      }
      const { flagged, flagReason, serverUpdatedAt: flagToken } = parsedFlag.data;
      let expectedPinUpdatedAt: Date | undefined;
      if (flagToken !== undefined) {
        expectedPinUpdatedAt = new Date(flagToken);
        const current = new Date(pin.updatedAt).toISOString();
        if (!Number.isFinite(expectedPinUpdatedAt.getTime()) || current !== expectedPinUpdatedAt.toISOString()) {
          return res.status(409).json({ message: "This pin was modified by another user — undo skipped." });
        }
      }
      const flagUpdate = {
        flagged: !!flagged,
        flagReason: flagged ? (flagReason || null) : null,
      };
      const updated = expectedPinUpdatedAt
        ? await storage.updatePinIfUpdatedAt(pin.id, expectedPinUpdatedAt, flagUpdate)
        : await storage.updatePin(pin.id, flagUpdate);
      if (expectedPinUpdatedAt && !updated) {
        return res.status(409).json({ message: "This pin was modified by another user — undo skipped." });
      }
      logActivity(photo.sessionId, (req as AuthenticatedRequest).user.claims.sub, (req as AuthenticatedRequest).user.claims.username, flagged ? "pin_flagged" : "pin_unflagged", "pin", pin.id, flagReason || undefined);
      broadcastToSessionOwners(photo.sessionId, { type: flagged ? "pin_flagged" : "pin_unflagged", pinId: pin.id, flagged: !!flagged, flagReason: flagged ? (flagReason || null) : null });
      res.json(updated);
    } catch (error) {
      res.status(500).json({ message: "Failed to update pin flag" });
    }
  }));

  app.get("/api/sessions/:id/dismissed-duplicates", isAuthenticated, async (req: any, res) => {
    try {
      const access = await verifySessionAccess(parseInt(req.params.id), (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      const keys = await storage.getDismissedDuplicates(access.session.id);
      res.json(keys);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch dismissed duplicates" });
    }
  });

  app.post("/api/sessions/:id/dismissed-duplicates", isAuthenticated, async (req: any, res) => {
    try {
      const access = await verifySessionAccess(parseInt(req.params.id), (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission" });
      { const lockMsg = checkLocked(access.session, access.role); if (lockMsg) return res.status(403).json({ message: lockMsg }); }
      const { key, keys } = (req.body ?? {}) as any;
      if (keys && Array.isArray(keys)) {
        await storage.addDismissedDuplicatesBulk(access.session.id, keys);
        res.json({ success: true });
      } else if (key && typeof key === "string") {
        await storage.addDismissedDuplicate(access.session.id, key);
        res.json({ success: true });
      } else {
        return res.status(400).json({ message: "key or keys required" });
      }
    } catch (error) {
      res.status(500).json({ message: "Failed to dismiss duplicate" });
    }
  });

  app.delete("/api/sessions/:id/dismissed-duplicates", isAuthenticated, async (req: any, res) => {
    try {
      const access = await verifySessionAccess(parseInt(req.params.id), (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission" });
      { const lockMsg = checkLocked(access.session, access.role); if (lockMsg) return res.status(403).json({ message: lockMsg }); }
      const { key } = (req.body ?? {}) as any;
      if (!key || typeof key !== "string") return res.status(400).json({ message: "key required" });
      await storage.removeDismissedDuplicate(access.session.id, key);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to remove dismissed duplicate" });
    }
  });

  // Pins - verify access through photo -> session chain
  app.get("/api/photos/:photoId/pins", isAuthenticated, async (req: any, res) => {
    try {
      const photo = await storage.getPhoto(parseInt(req.params.photoId));
      if (!photo) return res.status(404).json({ message: "Photo not found" });
      const access = await verifySessionAccess(photo.sessionId, (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Photo not found" });
      const pins = await storage.getPhotoPins(photo.id);
      res.json(pins);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch pins" });
    }
  });

  app.post("/api/photos/:photoId/pins", isAuthenticated, async (req: any, res) => {
    const r = req as AuthenticatedRequest<PinCreateBody>; // typed access — TODO(req-typing): migrate all handlers
    try {
      const photo = await storage.getPhoto(parseInt(r.params.photoId as string));
      if (!photo) return res.status(404).json({ message: "Photo not found" });
      const access = await verifySessionAccess(photo.sessionId, r.user.claims.sub, getTesterOwner(r));
      if (!access) return res.status(404).json({ message: "Photo not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to add pins" });
      const lockMsg = checkLocked(access.session, access.role);
      if (lockMsg) return res.status(403).json({ message: lockMsg });

      const data = insertPinSchema.parse({ ...r.body, photoId: photo.id });
      if (data.entryId != null) {
        const entry = await storage.getEntry(data.entryId);
        if (!entry || entry.sessionId !== photo.sessionId) {
          return res.status(400).json({ message: "Entry does not belong to this session" });
        }
      }

      const pin = await storage.atomicCreatePin(data);
      broadcastToSession(photo.sessionId, { type: "sync", entity: "pins", sessionId: photo.sessionId });
      res.json(pin);
    } catch (error: any) {
      if (error?.code === "23505") {
        return res.status(409).json({ message: "A pin with that label already exists on this photo" });
      }
      console.error("Error creating pin:", error);
      res.status(500).json({ message: "Failed to create pin" });
    }
  });

  app.patch("/api/pins/:id", isAuthenticated, typed(async (req, res) => {
    try {
      const pin = await storage.getPin(parseInt(req.params.id));
      if (!pin) return res.status(404).json({ message: "Pin not found" });
      const photo = await storage.getPhoto(pin.photoId);
      if (!photo) return res.status(404).json({ message: "Pin not found" });
      const access = await verifySessionAccess(photo.sessionId, (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Pin not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to edit pins" });
      { const lockMsg = checkLocked(access.session, access.role); if (lockMsg) return res.status(403).json({ message: lockMsg }); }

      const parsedPin = patchPinSchema.safeParse(req.body);
      if (!parsedPin.success) {
        return res.status(400).json({ message: "Invalid pin update data", errors: parsedPin.error.flatten().fieldErrors });
      }

      if (parsedPin.data.entryId != null) {
        const entry = await storage.getEntry(parsedPin.data.entryId);
        if (!entry || entry.sessionId !== photo.sessionId) {
          return res.status(400).json({ message: "Entry does not belong to this session" });
        }
      }

      const pinToken = parsedPin.data.serverUpdatedAt;
      let expectedPinUpdatedAt: Date | undefined;
      if (pinToken !== undefined) {
        expectedPinUpdatedAt = new Date(pinToken);
        const current = new Date(pin.updatedAt).toISOString();
        if (!Number.isFinite(expectedPinUpdatedAt.getTime()) || current !== expectedPinUpdatedAt.toISOString()) {
          return res.status(409).json({ message: "This pin was modified by another user — undo skipped." });
        }
      }
      const allowedPinFields = ['xPercent', 'yPercent', 'label', 'reelCount', 'wireDetails', 'vendorCode', 'footage', 'entryId', 'flagged'] as const;
      const safeUpdate: Record<string, any> = {};
      for (const key of allowedPinFields) {
        if (parsedPin.data[key] !== undefined) safeUpdate[key] = parsedPin.data[key];
      }
      const updated = expectedPinUpdatedAt
        ? await storage.updatePinIfUpdatedAt(pin.id, expectedPinUpdatedAt, safeUpdate)
        : await storage.updatePin(pin.id, safeUpdate);
      if (expectedPinUpdatedAt && !updated) {
        return res.status(409).json({ message: "This pin was modified by another user — undo skipped." });
      }
      res.json(updated);
    } catch (error) {
      res.status(500).json({ message: "Failed to update pin" });
    }
  }));

  app.delete("/api/pins/:id", isAuthenticated, async (req: any, res) => {
    try {
      const pin = await storage.getPin(parseInt(req.params.id));
      if (!pin) return res.status(404).json({ message: "Pin not found" });
      const photo = await storage.getPhoto(pin.photoId);
      if (!photo) return res.status(404).json({ message: "Pin not found" });
      const access = await verifySessionAccess(photo.sessionId, (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Pin not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to delete pins" });
      { const lockMsg = checkLocked(access.session, access.role); if (lockMsg) return res.status(403).json({ message: lockMsg }); }

      const { serverUpdatedAt: pinDeleteToken } = req.body || {};
      let expectedUpdatedAt: Date | undefined;
      if (pinDeleteToken) {
        expectedUpdatedAt = new Date(pinDeleteToken);
        if (!Number.isFinite(expectedUpdatedAt.getTime())) {
          return res.status(409).json({ message: "This pin was modified by another user — undo skipped." });
        }
      }

      const outcome = await storage.deletePinPreservingSharedEntry(pin.id, photo.sessionId, expectedUpdatedAt);
      if (outcome.kind === "not_found") {
        return res.status(404).json({ message: "Pin not found" });
      }
      if (outcome.kind === "conflict") {
        return res.status(409).json({ message: "This pin was modified by another user — undo skipped." });
      }
      if (outcome.entryChanged) {
        broadcastToSession(photo.sessionId, { type: "sync", entity: "entries", sessionId: photo.sessionId });
      }
      broadcastToSession(photo.sessionId, { type: "sync", entity: "pins", sessionId: photo.sessionId });
      logActivity(photo.sessionId, (req as AuthenticatedRequest).user.claims.sub, (req as AuthenticatedRequest).user.claims.username, "pin_deleted", "pin", pin.id);
      res.json({ success: true, deletedEntryId: outcome.deletedEntryId });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete pin" });
    }
  });

  app.post("/api/pins/:id/link-parent", isAuthenticated, typed(async (req, res) => {
    try {
      const childPinId = parseInt(req.params.id);
      if (!Number.isInteger(childPinId) || childPinId < 1) {
        return res.status(400).json({ message: "Invalid pin ID" });
      }
      const pin = await storage.getPin(childPinId);
      if (!pin) return res.status(404).json({ message: "Pin not found" });
      const photo = await storage.getPhoto(pin.photoId);
      if (!photo) return res.status(404).json({ message: "Pin not found" });
      const access = await verifySessionAccess(photo.sessionId, resolveUserId(req), getTesterOwner(req));
      if (!access) return res.status(404).json({ message: "Pin not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to link pins" });
      { const lockMsg = checkLocked(access.session, access.role); if (lockMsg) return res.status(403).json({ message: lockMsg }); }

      const parsed = linkPinSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid pin link data", errors: parsed.error.flatten().fieldErrors });
      }

      const outcome = await storage.linkChildPinToParentPin(
        photo.sessionId,
        childPinId,
        parsed.data.parentPinId,
        parsed.data.keepEntry,
      );

      if (outcome.kind === "not_found") {
        return res.status(404).json({ message: "Pin not found" });
      }
      if (outcome.kind === "invalid_scope") {
        return res.status(400).json({ message: outcome.message });
      }
      if (outcome.kind === "duplicate_entry_choice_required") {
        return res.status(409).json({
          code: "DUPLICATE_ENTRY_CHOICE_REQUIRED",
          message: "Both pins already have entries. Choose which entry to keep.",
          childEntryId: outcome.childEntryId,
          parentEntryId: outcome.parentEntryId,
        });
      }

      broadcastToSession(photo.sessionId, { type: "sync", entity: "pins", sessionId: photo.sessionId });
      if (outcome.entriesChanged) {
        broadcastToSession(photo.sessionId, { type: "sync", entity: "entries", sessionId: photo.sessionId });
      }
      const userId = resolveUserId(req);
      const username = req.user.claims.first_name || req.user.claims.email || userId;
      logActivity(photo.sessionId, userId, username, "pin_linked", "pin", outcome.childPin.id, `parent:${outcome.parentPin.id}`);

      res.json({
        childPin: outcome.childPin,
        parentPin: outcome.parentPin,
        keptEntryId: outcome.keptEntryId,
        deletedEntryId: outcome.deletedEntryId,
      });
    } catch (error) {
      console.error("Error linking pin to parent pin:", error);
      res.status(500).json({ message: "Failed to link pin to parent pin" });
    }
  }));

  app.delete("/api/pins/:id/link-parent", isAuthenticated, async (req: any, res) => {
    try {
      const childPinId = parseInt(req.params.id);
      if (!Number.isInteger(childPinId) || childPinId < 1) {
        return res.status(400).json({ message: "Invalid pin ID" });
      }
      const pin = await storage.getPin(childPinId);
      if (!pin) return res.status(404).json({ message: "Pin not found" });
      const photo = await storage.getPhoto(pin.photoId);
      if (!photo) return res.status(404).json({ message: "Pin not found" });
      const access = await verifySessionAccess(photo.sessionId, resolveUserId(req as AuthenticatedRequest), getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Pin not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to unlink pins" });
      { const lockMsg = checkLocked(access.session, access.role); if (lockMsg) return res.status(403).json({ message: lockMsg }); }

      const updated = await storage.unlinkChildPinFromParentPin(photo.sessionId, childPinId);
      if (!updated) return res.status(404).json({ message: "Pin not found" });

      broadcastToSession(photo.sessionId, { type: "sync", entity: "pins", sessionId: photo.sessionId });
      const userId = resolveUserId(req as AuthenticatedRequest);
      const username = (req as AuthenticatedRequest).user.claims.first_name || (req as AuthenticatedRequest).user.claims.email || userId;
      logActivity(photo.sessionId, userId, username, "pin_unlinked", "pin", updated.id);

      res.json({ pin: updated });
    } catch (error) {
      console.error("Error unlinking pin from parent pin:", error);
      res.status(500).json({ message: "Failed to unlink pin from parent pin" });
    }
  });

  const autoLinkPinsBodySchema = z.object({
    pinIds: z.array(z.number().int().positive()).max(500).optional(),
  }).strict();

  app.post("/api/photos/:photoId/auto-link-pins", isAuthenticated, async (req: any, res) => {
    try {
      const photoId = parseInt(req.params.photoId, 10);
      if (!Number.isInteger(photoId) || photoId < 1) {
        return res.status(400).json({ message: "Invalid photo ID" });
      }
      const photo = await storage.getPhoto(photoId);
      if (!photo) return res.status(404).json({ message: "Photo not found" });
      const userId = resolveUserId(req as AuthenticatedRequest);
      const access = await verifySessionAccess(photo.sessionId, userId, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Photo not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to link pins" });
      { const lockMsg = checkLocked(access.session, access.role); if (lockMsg) return res.status(403).json({ message: lockMsg }); }

      const parsed = autoLinkPinsBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid auto-link request", errors: parsed.error.flatten().fieldErrors });
      }

      const username = (req as AuthenticatedRequest).user.claims.first_name
        || (req as AuthenticatedRequest).user.claims.email
        || userId;
      const summary = await autoLinkChildPinsForPhoto({
        sessionId: photo.sessionId,
        childPhotoId: photoId,
        actor: { userId, username },
        targetChildPinIds: parsed.data.pinIds,
        requireSettingEnabled: true,
      });

      res.json(summary);
    } catch (error) {
      console.error("Error auto-linking child pins:", error);
      res.status(500).json({ message: "Failed to auto-link child pins" });
    }
  });

  // Atomic batch-keep: keeps one pin from a duplicate group and deletes all others
  // in a single DB transaction. Concurrent keeps are safe — already-deleted pins
  // are silently skipped rather than causing a 404.
  app.delete("/api/sessions/:sessionId/pins/keep/:pinIdToKeep", isAuthenticated, async (req: any, res) => {
    try {
      const sessionId = parseInt(req.params.sessionId);
      const pinIdToKeep = parseInt(req.params.pinIdToKeep);
      const { pinGroupIds } = req.body ?? {};

      if (!Array.isArray(pinGroupIds) || !pinGroupIds.every((id: unknown) => Number.isInteger(id))) {
        return res.status(400).json({ message: "pinGroupIds must be an array of integers" });
      }

      const access = await verifySessionAccess(sessionId, resolveUserId(req as AuthenticatedRequest), getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to delete pins" });
      const lockMsg = checkLocked(access.session, access.role);
      if (lockMsg) return res.status(403).json({ message: lockMsg });

      const keeperPin = await storage.getPin(pinIdToKeep);
      if (!keeperPin) return res.json({ success: true, deletedCount: 0 });
      const keeperPhoto = await storage.getPhoto(keeperPin.photoId);
      if (!keeperPhoto || keeperPhoto.sessionId !== sessionId) {
        return res.status(403).json({ message: "Pin does not belong to this session" });
      }

      const pinIdsToDelete = (pinGroupIds as number[]).filter((id) => id !== pinIdToKeep);
      const { deletedCount } = await storage.batchKeepPins(sessionId, pinIdToKeep, pinIdsToDelete);

      broadcastToSession(sessionId, { type: "sync", entity: "pins", sessionId });
      broadcastToSession(sessionId, { type: "sync", entity: "entries", sessionId });
      logActivity(sessionId, resolveUserId(req as AuthenticatedRequest), (req as AuthenticatedRequest).user?.claims?.username, "pins_batch_kept", "pin", pinIdToKeep);

      res.json({ success: true, deletedCount });
    } catch (error) {
      console.error("Error in batch-keep pins:", error);
      res.status(500).json({ message: "Failed to process keep operation" });
    }
  });

  app.put("/api/photos/:photoId/draft-pins", isAuthenticated, async (req: any, res) => {
    try {
      const photo = await storage.getPhoto(parseInt(req.params.photoId));
      if (!photo) return res.status(404).json({ message: "Photo not found" });
      const access = await verifySessionAccess(photo.sessionId, (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Photo not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to edit pins" });
      { const lockMsg = checkLocked(access.session, access.role); if (lockMsg) return res.status(403).json({ message: lockMsg }); }

      const { pins: pinData, deletedClientIds, stickerPreparation, restoreDeletedClientIds } = (req.body ?? {}) as any;
      if (!Array.isArray(pinData)) return res.status(400).json({ message: "pins must be an array" });
      if (stickerPreparation !== undefined && typeof stickerPreparation !== "boolean") {
        return res.status(400).json({ message: "Sticker preparation mode is invalid." });
      }
      if (restoreDeletedClientIds !== undefined &&
          (!Array.isArray(restoreDeletedClientIds) || restoreDeletedClientIds.length > 500 ||
            restoreDeletedClientIds.some((id: unknown) => typeof id !== "string" || !id || id.length > 128))) {
        return res.status(400).json({ message: "Draft restoration identities are invalid." });
      }
      if (restoreDeletedClientIds?.length && (stickerPreparation ||
          restoreDeletedClientIds.some((id: string) =>
            !pinData.some((pin: any) => pin?.draftClientId === id) ||
            (Array.isArray(deletedClientIds) && deletedClientIds.includes(id))))) {
        return res.status(400).json({ message: "Draft restoration requires stable draft identities and cannot prepare stickers." });
      }
      if (stickerPreparation && (deletedClientIds?.length ||
          pinData.some((pin: any) => !pin?.stickerGeometry || !pin?.draftClientId))) {
        return res.status(400).json({ message: "Sticker preparation requires identified regions and cannot delete drafts." });
      }
      if (pinData.length > 500) return res.status(413).json({ message: "Too many draft pins in one request." });
      if (deletedClientIds !== undefined &&
          (!Array.isArray(deletedClientIds) || deletedClientIds.length > 500 ||
            deletedClientIds.some((id: unknown) => typeof id !== "string" || id.length > 128))) {
        return res.status(400).json({ message: "Deleted draft pin IDs are invalid." });
      }
      try {
        for (const pin of pinData) {
          if (pin?.pinId !== undefined && (!Number.isSafeInteger(pin.pinId) || pin.pinId < 1)) {
            return res.status(400).json({ message: "Draft pin ID is invalid." });
          }
          if (restoreDeletedClientIds?.length && pin?.pinId !== undefined) {
            const surviving = await storage.getPin(pin.pinId);
            if (surviving && surviving.photoId !== photo.id) {
              return res.status(400).json({ message: "Draft pin does not belong to this photo." });
            }
          }
          if (pin?.stickerGeometry != null) {
            pin.stickerGeometry = validateGreenStickerGeometry(pin.stickerGeometry);
            if (!Number.isFinite(pin.xPercent) || !Number.isFinite(pin.yPercent) ||
                Math.abs(pin.xPercent - (pin.stickerGeometry.sticker.left + pin.stickerGeometry.sticker.width / 2) /
                  pin.stickerGeometry.sourceWidth * 100) > 0.1 ||
                Math.abs(pin.yPercent - (pin.stickerGeometry.sticker.top + pin.stickerGeometry.sticker.height / 2) /
                  pin.stickerGeometry.sourceHeight * 100) > 0.1) {
              return res.status(400).json({ message: "Sticker pin center must match its saved geometry." });
            }
          }
        }
      } catch (error) {
        return res.status(400).json({
          message: error instanceof Error ? error.message : "Sticker geometry is invalid.",
        });
      }
      const saved = await storage.replaceDraftPins(
        photo.id, pinData, Array.isArray(deletedClientIds) ? deletedClientIds : undefined,
        { stickerPreparation: stickerPreparation === true, restoreDeletedClientIds },
      );
      if (saved.length > 0 || (Array.isArray(deletedClientIds) && deletedClientIds.length > 0)) {
        broadcastToSession(photo.sessionId, { type: "sync", entity: "pins", sessionId: photo.sessionId });
      }
      res.json(saved);
    } catch (error) {
      if (error instanceof DraftPinRestoreConflictError) {
        return res.status(409).json({ message: error.message });
      }
      console.error("Error saving draft pins:", error);
      res.status(500).json({ message: "Failed to save draft pins" });
    }
  });
}

export function registerReviewRoutes(app: Express): void {
  app.post("/api/sessions/:id/review-cohort", isAuthenticated, async (req: any, res) => {
    try {
      const sessionId = parseInt(req.params.id);
      const access = await verifySessionAccess(sessionId, (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to anchor the review cohort" });
      { const lockMsg = checkLocked(access.session, access.role); if (lockMsg) return res.status(403).json({ message: lockMsg }); }

      if (access.session.reviewCohort) {
        return res.json({ cohort: JSON.parse(access.session.reviewCohort) });
      }

      const userId = (req as AuthenticatedRequest).user.claims.sub;
      const username = (req as AuthenticatedRequest).user.claims.first_name || (req as AuthenticatedRequest).user.claims.username || userId;
      const onlineNow = getOnlineUsers(sessionId).sort((a, b) => a.userId.localeCompare(b.userId));
      if (!onlineNow.find(u => u.userId === userId)) {
        onlineNow.push({ userId, username });
        onlineNow.sort((a, b) => a.userId.localeCompare(b.userId));
      }

      const anchored = await storage.setSessionReviewCohort(sessionId, onlineNow);
      if (anchored) {
        broadcastToSession(sessionId, { type: "review_cohort_set", cohort: onlineNow });
        return res.json({ cohort: onlineNow });
      }

      const fresh = await storage.getSession(sessionId);
      const cohort = fresh?.reviewCohort ? JSON.parse(fresh.reviewCohort) : onlineNow;
      res.json({ cohort });
    } catch (error) {
      res.status(500).json({ message: "Failed to anchor review cohort" });
    }
  });

  app.get("/api/sessions/:id/review-responses", isAuthenticated, async (req: any, res) => {
    try {
      const sessionId = parseInt(req.params.id);
      const access = await verifySessionAccess(sessionId, (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      const responses = await storage.getSessionReviewResponses(sessionId);
      res.json(responses);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch review responses" });
    }
  });

  app.post("/api/sessions/:id/review-responses", isAuthenticated, async (req: any, res) => {
    try {
      const sessionId = parseInt(req.params.id);
      const access = await verifySessionAccess(sessionId, (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to submit review responses" });
      { const lockMsg = checkLocked(access.session, access.role); if (lockMsg) return res.status(403).json({ message: lockMsg }); }
      const { entryId, verdict, flagReason } = (req.body ?? {}) as any;
      if (!entryId || !verdict || !["approved", "flagged"].includes(verdict)) {
        return res.status(400).json({ message: "entryId and verdict (approved|flagged) are required" });
      }
      const entry = await storage.getEntry(entryId);
      if (!entry || entry.sessionId !== sessionId) {
        return res.status(400).json({ message: "Entry does not belong to this session" });
      }
      const userId = (req as AuthenticatedRequest).user.claims.sub;
      if (verdict === "approved") {
        const hasOwnReviewFlag = (await storage.getSessionReviewResponses(sessionId)).some(
          response => response.entryId === entry.id &&
            response.userId === userId &&
            response.verdict === "flagged",
        );
        if (hasOwnReviewFlag) {
          return res.status(409).json({ message: "Un-flag this reel before approving it" });
        }

        const hasFlaggedPin = (await storage.getSessionPins(sessionId)).some(
          pin => pin.entryId === entry.id && pin.flagged,
        );
        if (hasFlaggedPin) {
          return res.status(409).json({ message: "Un-flag the linked pin before approving this reel" });
        }
      }
      const username = (req as AuthenticatedRequest).user.claims.first_name || (req as AuthenticatedRequest).user.claims.username || userId;
      const response = await storage.upsertReviewResponse({
        sessionId,
        entryId,
        userId,
        username,
        verdict,
        flagReason: verdict === "flagged" ? (flagReason || null) : null,
      });
      broadcastToSession(sessionId, { type: "sync", entity: "review-responses", sessionId });

      const sessionForCohort = await storage.getSession(sessionId);
      if (sessionForCohort && !sessionForCohort.reviewCohort) {
        const onlineNow = getOnlineUsers(sessionId)
          .sort((a, b) => a.userId.localeCompare(b.userId));
        if (!onlineNow.find(u => u.userId === userId)) {
          onlineNow.push({ userId, username });
          onlineNow.sort((a, b) => a.userId.localeCompare(b.userId));
        }
        const anchored = await storage.setSessionReviewCohort(sessionId, onlineNow);
        if (anchored) {
          broadcastToSession(sessionId, { type: "review_cohort_set", cohort: onlineNow });
        }
      }

      res.json(response);
    } catch (error) {
      res.status(500).json({ message: "Failed to save review response" });
    }
  });

  app.delete("/api/sessions/:id/review-responses/:entryId", isAuthenticated, async (req: any, res) => {
    try {
      const sessionId = parseInt(req.params.id);
      const entryId = parseInt(req.params.entryId);
      const access = await verifySessionAccess(sessionId, (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      { const lockMsg = checkLocked(access.session, access.role); if (lockMsg) return res.status(403).json({ message: lockMsg }); }
      const userId = (req as AuthenticatedRequest).user.claims.sub;
      await storage.deleteReviewResponse(sessionId, entryId, userId);
      broadcastToSession(sessionId, { type: "sync", entity: "review-responses", sessionId });
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete review response" });
    }
  });

  app.post("/api/sessions/:id/review-responses/resolve", isAuthenticated, async (req: any, res) => {
    try {
      const sessionId = parseInt(req.params.id);
      const access = await verifySessionAccess(sessionId, (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to resolve review flags" });
      { const lockMsg = checkLocked(access.session, access.role); if (lockMsg) return res.status(403).json({ message: lockMsg }); }
      const { entryId } = (req.body ?? {}) as any;
      if (!entryId) return res.status(400).json({ message: "entryId is required" });
      const entry = await storage.getEntry(entryId);
      if (!entry || entry.sessionId !== sessionId) {
        return res.status(400).json({ message: "Entry does not belong to this session" });
      }
      await storage.resolveReviewResponsesByEntry(sessionId, entryId);
      broadcastToSession(sessionId, { type: "sync", entity: "review-responses", sessionId });
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to resolve review responses" });
    }
  });
}

export function registerPinIdDeleteRoute(app: Express): void {
  app.delete("/api/pins/:pinId", isAuthenticated, async (req: any, res) => {
    try {
      const pin = await storage.getPin(parseInt(req.params.pinId));
      if (!pin) return res.status(404).json({ message: "Pin not found" });
      const photo = await storage.getPhoto(pin.photoId);
      if (!photo) return res.status(404).json({ message: "Photo not found" });
      const access = await verifySessionAccess(photo.sessionId, (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Pin not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to delete pins" });
      { const lockMsg = checkLocked(access.session, access.role); if (lockMsg) return res.status(403).json({ message: lockMsg }); }
      const outcome = await storage.deletePinPreservingSharedEntry(pin.id, photo.sessionId);
      if (outcome.kind === "not_found") {
        return res.status(404).json({ message: "Pin not found" });
      }
      if (outcome.kind === "conflict") {
        return res.status(409).json({ message: "This pin was modified by another user — undo skipped." });
      }
      if (outcome.entryChanged) {
        broadcastToSession(photo.sessionId, { type: "sync", entity: "entries", sessionId: photo.sessionId });
      }
      broadcastToSession(photo.sessionId, { type: "sync", entity: "pins", sessionId: photo.sessionId });
      res.json({ success: true, deletedEntryId: outcome.deletedEntryId });
    } catch (error) {
      console.error("Error deleting pin:", error);
      res.status(500).json({ message: "Failed to delete pin" });
    }
  });
}
