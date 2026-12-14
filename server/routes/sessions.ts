import fs from "node:fs/promises";
import path from "node:path";
import type { Express, RequestHandler } from "express";
import { z } from "zod";
import { insertSessionSchema, SESSION_VALIDATION_ERROR_CODE, type InsertSession, type Session } from "@shared/schema";
import { objectStorageClient, canonicalPhysicalObjectKey } from "../replit_integrations/object_storage";
import { PhotoStorageQuotaExceededError, storage } from "../storage";
import {
  canEdit,
  getTesterOwner,
  isAuthenticated,
  isOwner,
  logActivity,
  resolveUserId,
  verifySessionAccess,
} from "./context";
import { broadcastToSession, evictAllSessionSockets } from "./realtime";
import { patchSessionSchema } from "./schemas";
import type { AuthenticatedRequest } from "./request-types";
import { executeSessionPhotoFileCleanup, resolveLocalUploadPath } from "./cleanup";

export interface SessionCreationDeps {
  getFolder: (folderId: number) => Promise<{ userId: string } | undefined>;
  createSession: (session: InsertSession) => Promise<Session>;
}

function sessionValidationPayload(error: z.ZodError) {
  const flattened = error.flatten();
  return {
    code: SESSION_VALIDATION_ERROR_CODE,
    message: "Please correct the highlighted session fields.",
    errors: flattened.fieldErrors,
    formErrors: flattened.formErrors,
  };
}

export function createSessionHandler(
  deps: SessionCreationDeps = {
    getFolder: (folderId) => storage.getFolder(folderId),
    createSession: (session) => storage.createSession(session),
  },
): RequestHandler {
  return async (req: any, res) => {
    const userId = resolveUserId(req as AuthenticatedRequest);
    const parsed = insertSessionSchema.safeParse({
      ...(req.body ?? {}),
      userId,
    });
    if (!parsed.success) {
      return res.status(400).json(sessionValidationPayload(parsed.error));
    }

    try {
      const data = parsed.data;
      if (data.folderId) {
        const folder = await deps.getFolder(data.folderId);
        if (!folder || folder.userId !== userId) {
          return res.status(400).json({ message: "Invalid folder" });
        }
      }
      const session = await deps.createSession(data);
      return res.json(session);
    } catch (error) {
      console.error("Error creating session:", error);
      return res.status(500).json({ message: "Failed to create session" });
    }
  };
}

export type SessionRouteDependencies = {
  uploadsDir: string;
  bucketName: string;
  toStorageObjectName: (key: string) => string;
  deleteStorageFile: (key: string) => Promise<void>;
  deleteSessionAndCleanInventoryFile: (sessionId: number) => Promise<unknown>;
  invalidatePdfJobs: (sessionId: number) => Promise<void>;
};

export function registerSessionRoutes(app: Express, deps: SessionRouteDependencies): void {
  app.get("/api/sessions", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const trash = req.query.trash === "true";
      const limit = req.query.limit ? parseInt(req.query.limit) : undefined;
      const offset = req.query.offset ? parseInt(req.query.offset) : undefined;
      const { sessions, total } = await storage.getUserSessions(userId, { trash, limit, offset });
      const sessionIds = sessions.map(s => s.id);
      const [stats, photoStats, thumbnails, collabUsernames, wireTypesMap] = await Promise.all([
        storage.getSessionStats(sessionIds),
        storage.getSessionPhotoStats(sessionIds),
        storage.getSessionThumbnails(sessionIds),
        storage.getSessionCollaboratorUsernames(sessionIds),
        storage.getSessionWireTypes(sessionIds),
      ]);
      const sessionsWithStats = sessions.map(s => {
        const st = stats.get(s.id) || { entryCount: 0, totalFootage: 0, sectionCount: 0 };
        const ps = photoStats.get(s.id) || { photoCount: 0, firstPhotoAt: null, lastPhotoAt: null };
        const thumbnailKey = thumbnails.get(s.id) || null;
        const collaboratorUsernames = collabUsernames.get(s.id) || [];
        const wireTypes = wireTypesMap.get(s.id) || [];
        return { ...s, ...st, ...ps, thumbnailKey, collaboratorUsernames, wireTypes };
      });
      res.json({ sessions: sessionsWithStats, total, limit, offset: offset || 0 });
    } catch (error) {
      console.error("Error fetching sessions:", error);
      res.status(500).json({ message: "Failed to fetch sessions" });
    }
  });

  app.post("/api/sessions", isAuthenticated, createSessionHandler());

  app.get("/api/sessions/shared", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const sharedSessions = await storage.getSharedSessions(userId);
      const sessionIds = sharedSessions.map(s => s.id);
      const [stats, photoStats, thumbnails, collabUsernames, wireTypesMap] = await Promise.all([
        storage.getSessionStats(sessionIds),
        storage.getSessionPhotoStats(sessionIds),
        storage.getSessionThumbnails(sessionIds),
        storage.getSessionCollaboratorUsernames(sessionIds),
        storage.getSessionWireTypes(sessionIds),
      ]);
      const result = sharedSessions.map(s => {
        const st = stats.get(s.id) || { entryCount: 0, totalFootage: 0, sectionCount: 0 };
        const ps = photoStats.get(s.id) || { photoCount: 0, firstPhotoAt: null, lastPhotoAt: null };
        const thumbnailKey = thumbnails.get(s.id) || null;
        const collaboratorUsernames = collabUsernames.get(s.id) || [];
        const wireTypes = wireTypesMap.get(s.id) || [];
        return { ...s, ...st, ...ps, thumbnailKey, collaboratorUsernames, wireTypes };
      });
      res.json(result);
    } catch (error) {
      console.error("Error fetching shared sessions:", error);
      res.status(500).json({ message: "Failed to fetch shared sessions" });
    }
  });

  app.get("/api/sessions/:id", isAuthenticated, async (req: any, res) => {
    try {
      const access = await verifySessionAccess(parseInt(req.params.id), (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      const { session, role } = access;
      const photoStats = await storage.getSessionPhotoStats([session.id]);
      const ps = photoStats.get(session.id) || { photoCount: 0, firstPhotoAt: null, lastPhotoAt: null };
      const collaborators = await storage.getSessionCollaborators(session.id);
      res.json({ ...session, ...ps, role, collaboratorCount: collaborators.length });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch session" });
    }
  });

  app.patch("/api/sessions/:id", isAuthenticated, async (req: any, res) => {
    try {
      const parsed = patchSessionSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ message: "Invalid request body", errors: parsed.error.issues });
      }
      const access = await verifySessionAccess(parseInt(req.params.id), (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      const { expectedLastUpdatedAt, completedAt, ...rest } = parsed.data;
      const data: Partial<Session> = { ...rest };
      if (completedAt !== undefined) {
        data.completedAt = completedAt === null ? null : new Date(completedAt);
      }
      // IDOR guard: if the caller is moving the session to a folder, verify
      // that folder belongs to the requesting user before proceeding.
      if (data.folderId != null) {
        const userId = resolveUserId(req as AuthenticatedRequest);
        const targetFolder = await storage.getFolder(data.folderId);
        if (!targetFolder || targetFolder.userId !== userId) {
          return res.status(403).json({ message: "Target folder not found or access denied" });
        }
      }
      const mutatingKeys = Object.keys(data);
      const isLastPhotoIndexOnly = mutatingKeys.length === 1 && "lastPhotoIndex" in data;
      if (!isLastPhotoIndexOnly && !isOwner(access.role)) return res.status(403).json({ message: "Only the session owner can edit session details" });
      // Optimistic locking: required for all session detail edits to prevent silent
      // concurrent overwrites. The `lastPhotoIndex`-only fast path (used by the
      // capture flow to record scroll position) is intentionally exempt.
      let updated: Session | undefined;
      if (isLastPhotoIndexOnly) {
        updated = await storage.updateSession(access.session.id, data);
      } else {
        if (expectedLastUpdatedAt === undefined) {
          return res.status(400).json({ message: "expectedLastUpdatedAt is required for session edits" });
        }
        const expectedDate = new Date(expectedLastUpdatedAt);
        if (isNaN(expectedDate.getTime())) {
          return res.status(400).json({ message: "Invalid expectedLastUpdatedAt" });
        }
        updated = await storage.updateSessionIfUnchanged(access.session.id, expectedDate, data);
        if (!updated) {
          const current = await storage.getSession(access.session.id);
          return res.status(409).json({
            message: "This session was updated by someone else. Please reload to see the latest changes before saving again.",
            code: "SESSION_VERSION_CONFLICT",
            currentLastUpdatedAt: current?.lastUpdatedAt ?? null,
          });
        }
      }
      if (!isLastPhotoIndexOnly) {
        const changedFields = Object.keys(data).filter(k => k !== "lastPhotoIndex").join(", ");
        logActivity(access.session.id, (req as AuthenticatedRequest).user.claims.sub, (req as AuthenticatedRequest).user.claims.username, "session_updated", "session", access.session.id, changedFields);
      }
      res.json(updated);
    } catch (error: any) {
      console.error("Failed to update session:", error?.message || error);
      res.status(500).json({ message: "Failed to update session" });
    }
  });

  const lockSessionBody = z.object({ locked: z.boolean() });

  app.post("/api/sessions/:id/lock", isAuthenticated, async (req: any, res) => {
    try {
      const access = await verifySessionAccess(parseInt(req.params.id), (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!isOwner(access.role)) return res.status(403).json({ message: "Only the session owner can lock/unlock sessions" });
      const lockParse = lockSessionBody.safeParse(req.body ?? {});
      if (!lockParse.success) return res.status(400).json({ message: "Invalid request body", errors: lockParse.error.flatten().fieldErrors });
      const { locked } = lockParse.data;
      const updated = await storage.updateSession(access.session.id, { isLocked: !!locked });
      await logActivity(access.session.id, (req as AuthenticatedRequest).user.claims.sub, (req as AuthenticatedRequest).user.claims.username, locked ? "locked_session" : "unlocked_session", "session", access.session.id);
      broadcastToSession(access.session.id, { type: "session_lock", locked: !!locked });
      res.json(updated);
    } catch (error: any) {
      console.error("Failed to toggle session lock:", error?.message || error);
      res.status(500).json({ message: "Failed to toggle session lock" });
    }
  });

  app.delete("/api/sessions/:id", isAuthenticated, async (req: any, res) => {
    try {
      const access = await verifySessionAccess(parseInt(req.params.id), (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!isOwner(access.role)) return res.status(403).json({ message: "Only the session owner can delete sessions" });
      await storage.softDeleteSession(access.session.id);
      const invalidation = deps.invalidatePdfJobs(access.session.id);
      evictAllSessionSockets(access.session.id, "Session deleted");
      await invalidation;
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete session" });
    }
  });

  app.post("/api/sessions/:id/restore", isAuthenticated, async (req: any, res) => {
    try {
      const access = await verifySessionAccess(parseInt(req.params.id), (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest), true);
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!isOwner(access.role)) return res.status(403).json({ message: "Only the session owner can restore sessions" });
      await storage.restoreSession(access.session.id);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to restore session" });
    }
  });

  app.delete("/api/sessions/:id/permanent", isAuthenticated, async (req: any, res) => {
    try {
      const access = await verifySessionAccess(parseInt(req.params.id), (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest), true);
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!isOwner(access.role)) return res.status(403).json({ message: "Only the session owner can permanently delete sessions" });
      const sessionPhotos = await storage.getSessionPhotos(access.session.id);
      await executeSessionPhotoFileCleanup(sessionPhotos, {
        isObjectKeyShared: (key, excludeIds) => storage.isObjectKeyShared(key, excludeIds),
        deleteStorageFile: deps.deleteStorageFile,
        recordStorageCleanupRetry: (key) => storage.recordStorageCleanupRetry(key),
      });
      await deps.deleteSessionAndCleanInventoryFile(access.session.id);
      const invalidation = deps.invalidatePdfJobs(access.session.id);
      evictAllSessionSockets(access.session.id, "Session deleted");
      await invalidation;
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to permanently delete session" });
    }
  });

  app.post("/api/sessions/bulk/status", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const { ids, status } = (req.body ?? {}) as any;
      if (!Array.isArray(ids) || !ids.length || !["active", "completed"].includes(status)) {
        return res.status(400).json({ message: "Invalid request" });
      }
      const results = [];
      for (const id of ids) {
        const access = await verifySessionAccess(id, userId, getTesterOwner(req as AuthenticatedRequest));
        if (access && isOwner(access.role)) {
          const data: any = { status };
          if (status === "completed") data.completedAt = new Date();
          else data.completedAt = null;
          await storage.updateSession(id, data);
          results.push(id);
        }
      }
      res.json({ updated: results });
    } catch (error) {
      res.status(500).json({ message: "Failed to update sessions" });
    }
  });

  app.post("/api/sessions/bulk/move", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const { ids, folderId } = (req.body ?? {}) as any;
      if (!Array.isArray(ids) || !ids.length) {
        return res.status(400).json({ message: "Invalid request" });
      }
      if (folderId !== null && folderId !== undefined) {
        const folder = await storage.getFolder(folderId);
        if (!folder || folder.userId !== userId || folder.deletedAt !== null) {
          return res.status(404).json({ message: "Folder not found" });
        }
      }
      const results = [];
      for (const id of ids) {
        const access = await verifySessionAccess(id, userId, getTesterOwner(req as AuthenticatedRequest));
        if (access && isOwner(access.role)) {
          await storage.updateSession(id, { folderId: folderId ?? null });
          results.push(id);
        }
      }
      res.json({ moved: results });
    } catch (error) {
      res.status(500).json({ message: "Failed to move sessions" });
    }
  });

  app.post("/api/sessions/bulk/delete", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const { ids } = (req.body ?? {}) as any;
      if (!Array.isArray(ids) || !ids.length) {
        return res.status(400).json({ message: "Invalid request" });
      }
      const results = [];
      for (const id of ids) {
        const access = await verifySessionAccess(id, userId, getTesterOwner(req as AuthenticatedRequest));
        if (access && isOwner(access.role)) {
          const sessionPhotos = await storage.getSessionPhotos(id);
          await executeSessionPhotoFileCleanup(sessionPhotos, {
            isObjectKeyShared: (key, excludeIds) => storage.isObjectKeyShared(key, excludeIds),
            deleteStorageFile: deps.deleteStorageFile,
            recordStorageCleanupRetry: (key) => storage.recordStorageCleanupRetry(key),
          });
          await deps.deleteSessionAndCleanInventoryFile(id);
          evictAllSessionSockets(id, "Session deleted");
          results.push(id);
        }
      }
      res.json({ deleted: results });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete sessions" });
    }
  });

  app.get("/api/folders", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const userFolders = await storage.getUserFolders(userId);
      res.json(userFolders);
    } catch (error) {
      res.status(500).json({ message: "Failed to get folders" });
    }
  });

  app.post("/api/folders", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const { name } = (req.body ?? {}) as any;
      if (!name || typeof name !== "string") return res.status(400).json({ message: "Name is required" });
      const existing = await storage.getUserFolders(userId);
      const maxOrder = existing.reduce((m, f) => Math.max(m, f.sortOrder), -1);
      const folder = await storage.createFolder({ userId, name, sortOrder: maxOrder + 1 });
      res.json(folder);
    } catch (error) {
      res.status(500).json({ message: "Failed to create folder" });
    }
  });

  app.patch("/api/folders/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const folder = await storage.getFolder(parseInt(req.params.id));
      if (!folder || folder.userId !== userId) return res.status(404).json({ message: "Folder not found" });
      if (folder.deletedAt) return res.status(400).json({ message: "Cannot modify a trashed folder" });
      const { name, sortOrder, parentFolderId } = (req.body ?? {}) as any;
      const updates: any = {};
      if (name !== undefined) updates.name = name;
      if (sortOrder !== undefined) updates.sortOrder = sortOrder;
      if (parentFolderId !== undefined) {
        if (parentFolderId !== null) {
          if (parentFolderId === folder.id) return res.status(400).json({ message: "Cannot move folder into itself" });
          const parentFolder = await storage.getFolder(parentFolderId);
          if (!parentFolder || parentFolder.userId !== userId) return res.status(403).json({ message: "Parent folder not found or access denied" });
          const visited = new Set<number>([folder.id, parentFolder.id]);
          let ancestor: typeof parentFolder | undefined = parentFolder;
          let depth = 0;
          while (ancestor && ancestor.parentFolderId && depth < 50) {
            if (ancestor.parentFolderId === folder.id) return res.status(400).json({ message: "Cannot create circular folder nesting" });
            if (visited.has(ancestor.parentFolderId)) return res.status(400).json({ message: "Corrupt folder chain detected" });
            visited.add(ancestor.parentFolderId);
            const next = await storage.getFolder(ancestor.parentFolderId);
            if (!next || next.userId !== userId) return res.status(400).json({ message: "Invalid folder chain" });
            ancestor = next;
            depth++;
          }
        }
        updates.parentFolderId = parentFolderId;
      }
      const updated = await storage.updateFolder(folder.id, updates);
      res.json(updated);
    } catch (error) {
      res.status(500).json({ message: "Failed to update folder" });
    }
  });

  app.delete("/api/folders/:id", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const folder = await storage.getFolder(parseInt(req.params.id));
      if (!folder || folder.userId !== userId) return res.status(404).json({ message: "Folder not found" });
      await storage.softDeleteFolder(folder.id);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to delete folder" });
    }
  });

  app.post("/api/folders/:id/restore", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const folder = await storage.getFolder(parseInt(req.params.id));
      if (!folder || folder.userId !== userId) return res.status(404).json({ message: "Folder not found" });
      const { relinkedCount, relinkedSessionNames } = await storage.restoreFolder(folder.id);
      res.json({ success: true, relinkedCount, relinkedSessionNames });
    } catch (error) {
      res.status(500).json({ message: "Failed to restore folder" });
    }
  });

  app.delete("/api/folders/:id/permanent", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const folder = await storage.getFolder(parseInt(req.params.id));
      if (!folder || folder.userId !== userId) return res.status(404).json({ message: "Folder not found" });
      if (!folder.deletedAt) return res.status(400).json({ message: "Folder must be in trash before permanent delete" });
      await storage.permanentDeleteFolder(folder.id);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: "Failed to permanently delete folder" });
    }
  });

  app.get("/api/folders/trash", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const trashedFolders = await storage.getTrashedFolders(userId);
      res.json(trashedFolders);
    } catch (error) {
      res.status(500).json({ message: "Failed to get trashed folders" });
    }
  });

  app.post("/api/folders/reorder", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const { folderIds } = (req.body ?? {}) as any;
      if (!Array.isArray(folderIds)) return res.status(400).json({ message: "folderIds array required" });
      const userFolders = await storage.getUserFolders(userId);
      const ownedIds = new Set(userFolders.map(f => f.id));
      // Reject requests that include folder IDs the caller does not own.
      for (const id of folderIds) {
        if (!ownedIds.has(id)) {
          return res.status(403).json({ message: "Access denied: one or more folder IDs do not belong to you" });
        }
      }
      for (let i = 0; i < folderIds.length; i++) {
        await storage.updateFolder(folderIds[i], { sortOrder: i });
      }
      const updated = await storage.getUserFolders(userId);
      res.json(updated);
    } catch (error) {
      res.status(500).json({ message: "Failed to reorder folders" });
    }
  });

  app.post("/api/sessions/:id/move", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const session = await storage.getSession(parseInt(req.params.id));
      if (!session || session.userId !== userId) return res.status(404).json({ message: "Session not found" });
      const { folderId } = (req.body ?? {}) as any;
      if (folderId !== null && folderId !== undefined) {
        const folder = await storage.getFolder(folderId);
        if (!folder || folder.userId !== userId || folder.deletedAt !== null) return res.status(403).json({ message: "Target folder not found or access denied" });
      }
      const updated = await storage.updateSession(session.id, { folderId: folderId ?? null });
      res.json(updated);
    } catch (error) {
      res.status(500).json({ message: "Failed to move session" });
    }
  });

  app.post("/api/sessions/:id/duplicate", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const access = await verifySessionAccess(parseInt(req.params.id), userId, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "Viewers cannot duplicate sessions" });
      const { folderId, name } = req.body || {};
      const targetFolderId = folderId ?? access.session.folderId ?? null;
      if (targetFolderId) {
        const folder = await storage.getFolder(targetFolderId);
        if (!folder || folder.userId !== userId || folder.deletedAt !== null) return res.status(403).json({ message: "Target folder not found or access denied" });
      }
      const copyFileCallback = async (srcKey: string, destinationKey: string): Promise<string> => {
        const safeLocalSource = resolveLocalUploadPath(deps.uploadsDir, srcKey);
        if (!safeLocalSource) throw new Error("Photo storage key is invalid");
        const sourceKey = canonicalPhysicalObjectKey(srcKey);
        const newObjectPath = canonicalPhysicalObjectKey(destinationKey);
        const newId = path.basename(newObjectPath);
        const srcObjectName = deps.toStorageObjectName(sourceKey);
        const destObjectName = deps.toStorageObjectName(newObjectPath);
        const localSrcPath = safeLocalSource.path;
        const localDestPath = path.join(deps.uploadsDir, newId);
        try {
          await objectStorageClient.bucket(deps.bucketName).file(srcObjectName)
            .copy(objectStorageClient.bucket(deps.bucketName).file(destObjectName));
        } catch {
          try {
            const [realUploadsDir, realSourcePath] = await Promise.all([
              fs.realpath(deps.uploadsDir),
              fs.realpath(localSrcPath),
            ]);
            if (path.dirname(realSourcePath) !== realUploadsDir) {
              throw new Error("Photo source resolves outside uploads directory");
            }
            await fs.copyFile(realSourcePath, localDestPath);
          } catch {
            return sourceKey;
          }
        }
        return newObjectPath;
      };
      const newSession = await storage.duplicateSession(access.session.id, userId, targetFolderId, name, copyFileCallback);
      res.json(newSession);
    } catch (error) {
      if (error instanceof PhotoStorageQuotaExceededError) {
        return res.status(413).json({ message: error.message });
      }
      res.status(500).json({ message: "Failed to duplicate session" });
    }
  });

  app.post("/api/sessions/:id/reset-to-photos", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const session = await storage.getSession(parseInt(req.params.id));
      if (!session) return res.status(404).json({ message: "Session not found" });
      if (session.userId !== userId) return res.status(403).json({ message: "Only the session owner can reset" });
      await storage.resetSessionToPhotos(session.id);
      const displayName = (req as AuthenticatedRequest).user.claims.first_name || (req as AuthenticatedRequest).user.claims.username || userId;
      await logActivity(session.id, userId, displayName, "session_reset_to_photos", "session", session.id);
      broadcastToSession(session.id, { type: "sync", entity: "session", sessionId: session.id });
      res.json({ message: "Session reset to photos only" });
    } catch (error) {
      res.status(500).json({ message: "Failed to reset session" });
    }
  });

  app.get("/api/search/sessions", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const query = String(req.query.q || "");
      const searchInside = req.query.inside === "true";
      const filters: {
        status?: string;
        collaborator?: string;
        minFootage?: number;
        dateMonth?: number;
        dateYear?: number;
        wireType?: string;
      } = {};
      if (req.query.status && (req.query.status === "active" || req.query.status === "completed")) {
        filters.status = String(req.query.status);
      }
      if (req.query.collaborator) filters.collaborator = String(req.query.collaborator);
      if (req.query.minFootage) {
        const mf = parseInt(String(req.query.minFootage));
        if (!isNaN(mf) && mf > 0) filters.minFootage = mf;
      }
      if (req.query.dateMonth) {
        const dm = parseInt(String(req.query.dateMonth));
        if (!isNaN(dm) && dm >= 1 && dm <= 12) filters.dateMonth = dm;
      }
      if (req.query.dateYear) {
        const dy = parseInt(String(req.query.dateYear));
        if (!isNaN(dy) && dy >= 2000 && dy <= 2100) filters.dateYear = dy;
      }
      if (req.query.wireType) filters.wireType = String(req.query.wireType);
      const hasFilters = Object.keys(filters).length > 0;
      if (!query.trim() && !hasFilters) return res.json({ ownedIds: [], sharedIds: [], reasons: {}, entrySnippets: {} });
      const result = await storage.searchUserSessions(userId, query, searchInside, filters);
      res.json(result);
    } catch (error) {
      res.status(500).json({ message: "Search failed" });
    }
  });

  app.get("/api/sessions/:id/entries/search", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const access = await verifySessionAccess(parseInt(req.params.id), userId, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      const query = String(req.query.q || "").trim();
      if (!query) return res.json({ matches: [], total: 0, encryptionActive: false });
      const userSettings = await storage.getUserSettings(userId);
      const encodingEnabled = !!(userSettings?.encodingEnabled);
      const result = await storage.searchSessionEntries(access.session.id, query, encodingEnabled);
      res.json({ matches: result.matches, total: result.matches.length, encryptionActive: result.encryptionActive });
    } catch (error) {
      res.status(500).json({ message: "Entry search failed" });
    }
  });
}

export function registerExternalSessionLookupRoute(app: Express): void {
  app.get("/api/external/sessions/:id", isAuthenticated, async (req: any, res) => {
    try {
      const access = await verifySessionAccess(parseInt(req.params.id), (req as AuthenticatedRequest).user.claims.sub, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      const session = access.session;
      const sessionEntries = await storage.getSessionEntries(session.id);
      const sessionPhotos = await storage.getSessionPhotos(session.id);
      const photoStats = await storage.getSessionPhotoStats([session.id]);
      const ps = photoStats.get(session.id) || { photoCount: 0, firstPhotoAt: null, lastPhotoAt: null };
      res.json({
        session: { id: session.id, name: session.name, location: session.location, status: session.status, firstPhotoAt: ps.firstPhotoAt, lastPhotoAt: ps.lastPhotoAt },
        entries: sessionEntries.map(e => ({
          id: e.id, section: e.section, aisle: e.aisle, position: e.position, palletId: e.palletId,
          wireType: e.wireType, gauge: e.gauge, color: e.color, footage: e.footage,
          reelCount: e.reelCount || 1, conductors: e.conductors,
          reelTag: e.reelTag, manufacturer: e.manufacturer, notes: e.notes, createdAt: e.createdAt,
        })),
        photos: sessionPhotos.map(p => ({ id: p.id, section: p.section, aisle: p.aisle })),
      });
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch session data" });
    }
  });
}
