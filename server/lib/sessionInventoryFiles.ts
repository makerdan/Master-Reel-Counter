import type { Express, Request, RequestHandler, Response } from "express";
import express from "express";
import { randomUUID } from "node:crypto";
import path from "node:path";

export const SESSION_INVENTORY_MAX_BYTES = 15 * 1024 * 1024;
export const SESSION_INVENTORY_EXTENSIONS = [".xlsx", ".ods", ".csv", ".tsv", ".txt"] as const;

export type SessionInventoryFileInfo = {
  sessionId: number;
  objectPath: string;
  originalFilename: string;
  fileSize: number;
  updatedByUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type SessionAccess = {
  role: "owner" | "editor" | "viewer";
  session: { isLocked?: boolean };
};

export type SessionInventoryFileRouteDependencies = {
  authenticate: RequestHandler;
  getUserId: (req: Request) => string;
  getUserDisplayName: (userId: string) => Promise<string | null>;
  authorize: (sessionId: number, userId: string) => Promise<SessionAccess | null>;
  store: {
    get: (sessionId: number) => Promise<SessionInventoryFileInfo | undefined>;
    replace: (
      sessionId: number,
      file: Pick<SessionInventoryFileInfo, "objectPath" | "originalFilename" | "fileSize" | "updatedByUserId">,
    ) => Promise<{ file: SessionInventoryFileInfo; previousObjectPath: string | null }>;
    clear: (sessionId: number) => Promise<SessionInventoryFileInfo | undefined>;
    recordCleanup: (objectPath: string, delayMs?: number) => Promise<void>;
    completeCleanup: (objectPath: string) => Promise<void>;
  };
  objects: {
    write: (objectPath: string, bytes: Buffer) => Promise<void>;
    read: (objectPath: string) => Promise<Buffer | null>;
    delete: (objectPath: string) => Promise<void>;
  };
  logError?: (message: string, error: unknown) => void;
  makeObjectPath?: () => string;
};

export async function removeQueuedInventoryFile(
  objectPath: string | null,
  dependencies: {
    store: Pick<SessionInventoryFileRouteDependencies["store"], "completeCleanup" | "recordCleanup">;
    objects: Pick<SessionInventoryFileRouteDependencies["objects"], "delete">;
    logError?: SessionInventoryFileRouteDependencies["logError"];
  },
): Promise<void> {
  if (!objectPath) return;
  try {
    await dependencies.objects.delete(objectPath);
    await dependencies.store.completeCleanup(objectPath);
  } catch (error) {
    await dependencies.store.recordCleanup(objectPath).catch((recordError) => {
      dependencies.logError?.("Could not restore inventory cleanup retry work", recordError);
    });
    dependencies.logError?.("Inventory file cleanup remains queued", error);
  }
}

export async function deleteSessionAndCleanInventory(
  sessionId: number,
  dependencies: {
    store: Pick<SessionInventoryFileRouteDependencies["store"], "completeCleanup"> & {
      deleteSession: (sessionId: number) => Promise<string | null>;
    } & Pick<SessionInventoryFileRouteDependencies["store"], "recordCleanup">;
    objects: Pick<SessionInventoryFileRouteDependencies["objects"], "delete">;
    logError?: SessionInventoryFileRouteDependencies["logError"];
  },
): Promise<void> {
  const objectPath = await dependencies.store.deleteSession(sessionId);
  await removeQueuedInventoryFile(objectPath, dependencies);
}

type AuthorizedRequest = Request & {
  inventoryFileSessionId?: number;
  inventoryFileAccess?: SessionAccess;
  inventoryFileUserId?: string;
};

function sessionIdFromRequest(req: Request): number | null {
  const value = Number(req.params.id);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

function sanitizeFilename(header: string | undefined): string | null {
  if (!header || header.length > 1024) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(header);
  } catch {
    return null;
  }
  const filename = decoded
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .split(/[\\/]/)
    .pop()
    ?.trim();
  if (!filename || filename.length > 255 || filename === "." || filename === "..") return null;
  const extension = path.extname(filename).toLowerCase();
  return (SESSION_INVENTORY_EXTENSIONS as readonly string[]).includes(extension) ? filename : null;
}

function setPrivateResponseHeaders(res: Response): void {
  res.set({
    "Cache-Control": "private, no-store, no-cache, must-revalidate",
    "X-Content-Type-Options": "nosniff",
  });
}

export function registerSessionInventoryFileRoutes(
  app: Express,
  dependencies: SessionInventoryFileRouteDependencies,
): void {
  const base = "/api/sessions/:id/inventory-file";
  const rawParser = express.raw({
    type: "application/octet-stream",
    limit: SESSION_INVENTORY_MAX_BYTES,
  });

  const authorizeRequest = (write: boolean): RequestHandler => async (req, res, next) => {
    try {
      const sessionId = sessionIdFromRequest(req);
      if (sessionId === null) return res.status(404).json({ message: "Session not found" });
      const userId = dependencies.getUserId(req);
      const access = await dependencies.authorize(sessionId, userId);
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (write && (
        (access.role !== "owner" && access.role !== "editor") ||
        (access.session.isLocked && access.role !== "owner")
      )) {
        return res.status(403).json({ message: "You don't have permission to change this inventory file" });
      }
      const authorized = req as AuthorizedRequest;
      authorized.inventoryFileSessionId = sessionId;
      authorized.inventoryFileAccess = access;
      authorized.inventoryFileUserId = userId;
      next();
    } catch (error) {
      next(error);
    }
  };

  const parseRawBody: RequestHandler = (req, res, next) => {
    rawParser(req, res, (error) => {
      if (!error) return next();
      const status = (error as { status?: number; type?: string }).status;
      if (status === 413 || (error as { type?: string }).type === "entity.too.large") {
        return res.status(413).json({ message: "Inventory file exceeds the 15 MB limit" });
      }
      return res.status(400).json({ message: "Could not read inventory file upload" });
    });
  };

  const cleanupUncommittedObject = async (objectPath: string): Promise<void> => {
    try {
      await dependencies.objects.delete(objectPath);
      await dependencies.store.completeCleanup(objectPath);
    } catch (error) {
      await dependencies.store.recordCleanup(objectPath).catch((recordError) => {
        dependencies.logError?.("Could not restore inventory cleanup retry work", recordError);
      });
      dependencies.logError?.("Uncommitted session inventory remains queued for cleanup", error);
    }
  };

  const resolveUpdaterName = async (userId: string | null): Promise<string | null> => {
    if (!userId) return null;
    try {
      return await dependencies.getUserDisplayName(userId) || userId;
    } catch (error) {
      dependencies.logError?.("Could not resolve session inventory updater name", error);
      return userId;
    }
  };

  app.get(base, dependencies.authenticate, authorizeRequest(false), async (req, res) => {
    setPrivateResponseHeaders(res);
    try {
      const sessionId = (req as AuthorizedRequest).inventoryFileSessionId!;
      const file = await dependencies.store.get(sessionId);
      if (!file) return res.status(404).json({ message: "No inventory file is saved" });
      return res.json({
        originalFilename: file.originalFilename,
        fileSize: file.fileSize,
        updatedAt: file.updatedAt,
        updatedByUserId: file.updatedByUserId,
        updatedBy: await resolveUpdaterName(file.updatedByUserId),
      });
    } catch (error) {
      dependencies.logError?.("Could not read saved session inventory metadata", error);
      return res.status(500).json({ message: "Could not load the saved inventory file" });
    }
  });

  app.get(`${base}/download`, dependencies.authenticate, authorizeRequest(false), async (req, res) => {
    setPrivateResponseHeaders(res);
    try {
      const sessionId = (req as AuthorizedRequest).inventoryFileSessionId!;
      const file = await dependencies.store.get(sessionId);
      if (!file) return res.status(404).json({ message: "No inventory file is saved" });
      const bytes = await dependencies.objects.read(file.objectPath);
      if (!bytes) return res.status(404).json({ message: "Saved inventory file is unavailable" });
      if (
        bytes.length > SESSION_INVENTORY_MAX_BYTES ||
        bytes.length !== file.fileSize
      ) {
        return res.status(500).json({ message: "Saved inventory file failed its integrity check" });
      }
      res.attachment(file.originalFilename);
      res.setHeader("Content-Type", "application/octet-stream");
      return res.send(bytes);
    } catch (error) {
      dependencies.logError?.("Could not download saved session inventory", error);
      return res.status(500).json({ message: "Could not download the saved inventory file" });
    }
  });

  app.post(
    base,
    dependencies.authenticate,
    authorizeRequest(true),
    (req, res, next) => {
      if (req.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/octet-stream") {
        return res.status(415).json({ message: "Upload the inventory file as application/octet-stream" });
      }
      const contentLength = Number(req.get("Content-Length"));
      if (Number.isFinite(contentLength) && contentLength > SESSION_INVENTORY_MAX_BYTES) {
        return res.status(413).json({ message: "Inventory file exceeds the 15 MB limit" });
      }
      next();
    },
    parseRawBody,
    async (req, res) => {
      setPrivateResponseHeaders(res);
      const sessionId = (req as AuthorizedRequest).inventoryFileSessionId!;
      const userId = (req as AuthorizedRequest).inventoryFileUserId!;
      const filename = sanitizeFilename(req.get("X-Inventory-Filename"));
      const bytes = Buffer.isBuffer(req.body) ? req.body : null;
      if (!filename) return res.status(415).json({ message: "Supported formats are .xlsx, .ods, .csv, .tsv, and .txt" });
      if (!bytes?.length) return res.status(400).json({ message: "Inventory file is empty" });
      if (bytes.length > SESSION_INVENTORY_MAX_BYTES) {
        return res.status(413).json({ message: "Inventory file exceeds the 15 MB limit" });
      }

      const objectPath = dependencies.makeObjectPath?.() ?? `/inventory-comparison/${randomUUID()}`;
      try {
        // Track the unique object before writing so interrupted uploads are
        // eventually removed even if the process exits before metadata commits.
        await dependencies.store.recordCleanup(objectPath, 60 * 60 * 1000);
        await dependencies.objects.write(objectPath, bytes);
      } catch (error) {
        dependencies.logError?.("Could not store session inventory file", error);
        await cleanupUncommittedObject(objectPath);
        return res.status(500).json({ message: "Could not save the inventory file" });
      }

      let replacement: Awaited<ReturnType<typeof dependencies.store.replace>>;
      try {
        replacement = await dependencies.store.replace(sessionId, {
          objectPath,
          originalFilename: filename,
          fileSize: bytes.length,
          updatedByUserId: userId,
        });
      } catch (error) {
        dependencies.logError?.("Could not commit session inventory metadata", error);
        await cleanupUncommittedObject(objectPath);
        return res.status(500).json({ message: "Could not save the inventory file" });
      }

      // A failure to remove the staging retry cannot invalidate a committed
      // file: retry processing checks whether the key is still referenced.
      await dependencies.store.completeCleanup(objectPath).catch((error) => {
        dependencies.logError?.("Could not clear staging cleanup for saved inventory", error);
      });
      const previousObjectPath = replacement.previousObjectPath;
      if (previousObjectPath && previousObjectPath !== objectPath) {
        try {
          await dependencies.objects.delete(previousObjectPath);
          await dependencies.store.completeCleanup(previousObjectPath);
        } catch (error) {
          await dependencies.store.recordCleanup(previousObjectPath).catch((recordError) => {
            dependencies.logError?.("Could not restore old inventory cleanup retry work", recordError);
          });
          dependencies.logError?.("Old session inventory remains queued for cleanup", error);
        }
      }
      return res.json({
        success: true,
        originalFilename: replacement.file.originalFilename,
        fileSize: replacement.file.fileSize,
        updatedAt: replacement.file.updatedAt,
        updatedByUserId: replacement.file.updatedByUserId,
        updatedBy: await resolveUpdaterName(replacement.file.updatedByUserId),
      });
    },
  );

  app.delete(base, dependencies.authenticate, authorizeRequest(true), async (req, res) => {
    setPrivateResponseHeaders(res);
    const sessionId = (req as AuthorizedRequest).inventoryFileSessionId!;
    try {
      const removed = await dependencies.store.clear(sessionId);
      if (removed) {
        try {
          await dependencies.objects.delete(removed.objectPath);
          await dependencies.store.completeCleanup(removed.objectPath);
        } catch (error) {
          // The database transaction already queued retry work before clearing
          // metadata, so cleanup can complete safely after this response.
          await dependencies.store.recordCleanup(removed.objectPath).catch((recordError) => {
            dependencies.logError?.("Could not restore cleared inventory cleanup retry work", recordError);
          });
          dependencies.logError?.("Cleared session inventory remains queued for cleanup", error);
        }
      }
      return res.json({ success: true });
    } catch (error) {
      dependencies.logError?.("Could not clear session inventory metadata", error);
      return res.status(500).json({ message: "Could not clear the inventory file" });
    }
  });
}
