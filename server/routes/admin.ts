import type { Express, RequestHandler } from "express";
import { sql } from "drizzle-orm";
import path from "node:path";
import fs from "node:fs/promises";
import { storage, pinRetryStats, getPinRetryBuckets } from "../storage";
import { authStorage } from "../replit_integrations/auth/storage";
import {
  canonicalPhysicalObjectKey,
  objectStorageClient,
} from "../replit_integrations/object_storage";
import { createPageViewHandler } from "../pageview-tracking";
import { db } from "../db";
import { taskTracker } from "../lib/taskTracker";
import { pdfJobRepository } from "../lib/pdfJobRepository";
import {
  pdfJobs,
} from "./pdf-jobs";
import {
  DELETE_STALE_UNCOMMITTED_PINS_QUERY,
  STALE_UNCOMMITTED_PINS_QUERY,
} from "../admin-integrity";
import {
  CLERK_PROXY_HEALTH_PATH,
  clerkProxyHealth,
} from "../middlewares/clerkProxyMiddleware";
import {
  adminOnly,
  isOwnerIdentity,
  ownerOnly,
} from "../replit_integrations/auth/routes";
import { isAuthenticated } from "./context";
import type { AuthenticatedRequest } from "./request-types";
import { pageviewRateLimiter } from "./rate-limiters";
import {
  getPoeHealthStatus,
} from "../providers/poe";
import {
  getAdminAiModelFeatureOptions,
  getDefaultAiModelSelections,
  validateAdminAiModelSelection,
} from "../providers/approved-models";

export function createAdminAiHealthHandler(): RequestHandler {
  return async (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(getPoeHealthStatus());
  };
}

type AiModelSettingsStore = Pick<typeof storage, "getAiModelSettings" | "upsertAiModelSettings">;

function formatAdminAiModelsResponse(settings: {
  scanModelId: string;
  helpChatModelId: string;
  updatedAt: Date | null;
}) {
  return {
    scanModelId: settings.scanModelId,
    helpChatModelId: settings.helpChatModelId,
    updatedAt: settings.updatedAt ? settings.updatedAt.toISOString() : null,
    defaults: getDefaultAiModelSelections(),
    features: {
      scan: {
        models: getAdminAiModelFeatureOptions("scan"),
      },
      helpChat: {
        models: getAdminAiModelFeatureOptions("helpChat"),
      },
    },
  };
}

export function createAdminAiModelsGetHandler(
  modelStore: AiModelSettingsStore = storage,
): RequestHandler {
  return async (_req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      const current = await modelStore.getAiModelSettings();
      res.json(formatAdminAiModelsResponse(current));
    } catch (error) {
      console.error("Error loading admin AI model settings:", error instanceof Error ? error.message : "unknown error");
      res.status(500).json({ message: "Failed to load AI model settings" });
    }
  };
}

export function createAdminAiModelsPatchHandler(
  modelStore: AiModelSettingsStore = storage,
): RequestHandler {
  return async (req: any, res) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      const body = req.body;
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return res.status(400).json({ message: "Request body must be a JSON object." });
      }
      const allowedKeys = new Set(["scanModelId", "helpChatModelId"]);
      for (const key of Object.keys(body)) {
        if (!allowedKeys.has(key)) {
          return res.status(400).json({ message: `Unsupported field: ${key}` });
        }
      }
      const hasScan = Object.prototype.hasOwnProperty.call(body, "scanModelId");
      const hasHelpChat = Object.prototype.hasOwnProperty.call(body, "helpChatModelId");
      if (!hasScan && !hasHelpChat) {
        return res.status(400).json({ message: "Provide scanModelId or helpChatModelId to update." });
      }

      let nextScanModelId: string | undefined;
      let nextHelpChatModelId: string | undefined;

      if (hasScan) {
        const validation = validateAdminAiModelSelection("scan", body.scanModelId);
        if (!validation.ok) {
          return res.status(400).json({ message: validation.message, field: "scanModelId" });
        }
        nextScanModelId = validation.modelId;
      }
      if (hasHelpChat) {
        const validation = validateAdminAiModelSelection("helpChat", body.helpChatModelId);
        if (!validation.ok) {
          return res.status(400).json({ message: validation.message, field: "helpChatModelId" });
        }
        nextHelpChatModelId = validation.modelId;
      }

      const current = await modelStore.getAiModelSettings();
      const updated = await modelStore.upsertAiModelSettings({
        scanModelId: nextScanModelId ?? current.scanModelId,
        helpChatModelId: nextHelpChatModelId ?? current.helpChatModelId,
        updatedBy: (req as AuthenticatedRequest).user?.claims?.sub ?? null,
      });

      res.json(formatAdminAiModelsResponse({
        scanModelId: updated.scanModelId,
        helpChatModelId: updated.helpChatModelId,
        updatedAt: updated.updatedAt ?? null,
      }));
    } catch (error) {
      console.error("Error updating admin AI model settings:", error instanceof Error ? error.message : "unknown error");
      res.status(500).json({ message: "Failed to save AI model settings" });
    }
  };
}

export function registerAdminAiRoutes(app: Express): void {
  app.get("/api/admin/ai-health", isAuthenticated, adminOnly, createAdminAiHealthHandler());
  app.get("/api/admin/ai-models", isAuthenticated, adminOnly, createAdminAiModelsGetHandler());
  app.patch("/api/admin/ai-models", isAuthenticated, adminOnly, createAdminAiModelsPatchHandler());
  app.get(CLERK_PROXY_HEALTH_PATH, ownerOnly, (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json({ ok: true, ...clerkProxyHealth.snapshot() });
  });
}

export function registerAdminFeedbackRoute(app: Express): void {
  app.get("/api/admin/feedback", isAuthenticated, async (_req: any, res) => {
    try {
      const rows = await storage.listFeedback();
      const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
      return res.json(rows
        .filter((row) => new Date(row.createdAt).getTime() >= cutoff)
        .slice(0, 100)
        .map(({ userId: _userId, ...row }) => row));
    } catch (error) {
      console.error("Error listing admin feedback:", error);
      return res.status(500).json({ error: "Failed to list feedback" });
    }
  });
}

export interface AdminRouteDependencies {
  purgeOrphanedUploads: () => Promise<void>;
  privateDir: string;
  bucketName: string;
  uploadsDir: string;
  toStorageObjectName: (key: string) => string;
}

export function registerAdminRoutes(app: Express, dependencies: AdminRouteDependencies): void {
  const { purgeOrphanedUploads, privateDir, bucketName, uploadsDir, toStorageObjectName } = dependencies;

  // Admin endpoint: manually trigger orphan upload cleanup.
  app.post("/api/admin/purge-orphaned-uploads", isAuthenticated, async (req: any, res) => {
    if (!isOwnerIdentity((req as AuthenticatedRequest).user)) {
      return res.status(403).json({ message: "Admin only" });
    }
    try {
      await purgeOrphanedUploads();
      res.json({ message: "Orphan upload purge triggered" });
    } catch (err) {
      res.status(500).json({ message: "Purge failed" });
    }
  });

  // Admin endpoint: one-time sweep for legacy orphaned files that predate the
  // upload_intents table and will never be caught by the normal purge job.
  // Cross-references every /uploads/* GCS key against all DB-referenced keys
  // (photos, company logos, user avatars). Files older than `minAgeDays` (default 7)
  // with no DB reference are deleted.
  //
  // Pagination: each call processes up to 500 GCS objects. If there are more,
  // the response includes `nextPageToken`. Pass it in the request body as
  // `{ pageToken: "..." }` to continue from where the previous call left off.
  // Keep calling until `nextPageToken` is null.
  app.post("/api/admin/sweep-legacy-orphans", isAuthenticated, async (req: any, res) => {
    if (!isOwnerIdentity((req as AuthenticatedRequest).user)) {
      return res.status(403).json({ message: "Admin only" });
    }

    const SWEEP_MAX_FILES = 500;
    const minAgeDays = Math.min(365, Math.max(1, parseInt(req.body?.minAgeDays ?? (req.query as any).minAgeDays) || 7));
    const cutoff = new Date(Date.now() - minAgeDays * 24 * 60 * 60 * 1000);
    const pageToken: string | undefined = req.body?.pageToken || undefined;

    try {
      const knownKeys = await storage.getAllKnownStorageKeys();
      const allUsers = await authStorage.getAllUsers();
      for (const user of allUsers) {
        if (user.customAvatarKey) knownKeys.add(canonicalPhysicalObjectKey(user.customAvatarKey));
      }

      const dirPart = privateDir.replace(/^\/[^/]+\/?/, "");
      const uploadsPrefix = dirPart ? `${dirPart}/uploads/` : "uploads/";
      const [files, nextQuery] = await objectStorageClient.bucket(bucketName).getFiles({
        prefix: uploadsPrefix,
        maxResults: SWEEP_MAX_FILES,
        pageToken,
      });
      const nextPageToken: string | null = (nextQuery as any)?.pageToken ?? null;

      let scanned = 0;
      let deleted = 0;
      let skipped = 0;
      let errors = 0;

      for (const file of files) {
        scanned++;
        const created = new Date((file.metadata as any).timeCreated as string);
        if (created > cutoff) { skipped++; continue; }

        const rawKey = "/" + file.name.slice(dirPart ? dirPart.length + 1 : 0);
        const dbKey = canonicalPhysicalObjectKey(rawKey);
        if (knownKeys.has(dbKey)) { skipped++; continue; }

        try {
          await file.delete({ ignoreNotFound: true });
          const filename = file.name.slice(uploadsPrefix.length);
          await fs.unlink(path.join(uploadsDir, filename)).catch(() => {});
          deleted++;
          console.log(`Legacy orphan sweep: deleted ${dbKey}`);
        } catch (err) {
          errors++;
          console.warn(`Legacy orphan sweep: failed to delete ${dbKey}:`, (err as Error).message);
        }
      }

      res.json({ scanned, deleted, skipped, errors, nextPageToken, minAgeDays });
    } catch (err) {
      console.error("Legacy orphan sweep error:", err);
      res.status(500).json({ message: "Sweep failed" });
    }
  });

  // Admin endpoint: scan photo DB rows for orphans where the object-storage
  // file no longer exists.
  app.get("/api/admin/orphaned-photo-rows", isAuthenticated, async (req: any, res) => {
    if (!isOwnerIdentity((req as AuthenticatedRequest).user)) {
      return res.status(403).json({ message: "Admin only" });
    }

    const MAX_LIMIT = 500;
    const limit = Math.min(MAX_LIMIT, Math.max(1, parseInt((req.query as any).limit) || 100));
    const offset = Math.max(0, parseInt((req.query as any).offset) || 0);

    try {
      const { photos: batch, total } = await storage.getAllPhotosPaginated(limit, offset);
      const CONCURRENCY = 10;
      const orphans: Array<{ id: number; objectStorageKey: string; sessionId: number; createdAt: Date | null }> = [];
      let storageCheckErrors = 0;

      for (let i = 0; i < batch.length; i += CONCURRENCY) {
        const chunk = batch.slice(i, i + CONCURRENCY);
        await Promise.all(chunk.map(async (photo) => {
          const objectName = toStorageObjectName(photo.objectStorageKey);
          try {
            const [exists] = await objectStorageClient.bucket(bucketName).file(objectName).exists();
            if (!exists) {
              orphans.push({
                id: photo.id,
                objectStorageKey: photo.objectStorageKey,
                sessionId: photo.sessionId,
                createdAt: photo.createdAt,
              });
            }
          } catch {
            storageCheckErrors++;
          }
        }));
      }

      const nextOffset = offset + batch.length;
      res.json({
        scanned: batch.length,
        orphans,
        storageCheckErrors,
        total,
        nextOffset: nextOffset < total ? nextOffset : null,
      });
    } catch (err) {
      console.error("Orphaned photo row scan error:", err);
      res.status(500).json({ message: "Scan failed" });
    }
  });

  // Admin endpoint: delete specific photo rows whose object-storage files are
  // confirmed missing. The caller confirms the IDs before sending the request.
  app.delete("/api/admin/orphaned-photo-rows", isAuthenticated, async (req: any, res) => {
    if (!isOwnerIdentity((req as AuthenticatedRequest).user)) {
      return res.status(403).json({ message: "Admin only" });
    }

    const body = req.body ?? {};
    if (!Array.isArray(body.photoIds) || body.photoIds.length === 0) {
      return res.status(400).json({ message: "photoIds must be a non-empty array" });
    }
    const MAX_BATCH = 200;
    if (body.photoIds.length > MAX_BATCH) {
      return res.status(400).json({ message: `photoIds must contain at most ${MAX_BATCH} entries per request` });
    }
    const photoIds: number[] = body.photoIds.filter((id: unknown) => typeof id === "number" && Number.isInteger(id) && id > 0);
    if (photoIds.length === 0) {
      return res.status(400).json({ message: "photoIds must be positive integers" });
    }

    let deleted = 0;
    let notFound = 0;
    let errors = 0;
    for (const photoId of photoIds) {
      const photo = await storage.getPhoto(photoId).catch(() => undefined);
      if (!photo) { notFound++; continue; }

      try {
        const objectName = toStorageObjectName(photo.objectStorageKey);
        const [exists] = await objectStorageClient.bucket(bucketName).file(objectName).exists();
        if (exists) {
          errors++;
          console.warn(`orphaned-photo-rows DELETE: photo ${photoId} has a live storage object — skipping`);
          continue;
        }
      } catch {
        errors++;
        continue;
      }

      try {
        await storage.deletePhoto(photoId);
        deleted++;
        console.log(`orphaned-photo-rows DELETE: removed stale photo row ${photoId} (key: ${photo.objectStorageKey})`);
      } catch (err) {
        errors++;
        console.warn(`orphaned-photo-rows DELETE: failed to delete photo row ${photoId}:`, (err as Error).message);
      }
    }
    res.json({ deleted, notFound, errors });
  });

  // Admin endpoint: returns the full crash history (up to 10 records).
  app.get("/api/admin/crashes", isAuthenticated, (req: any, res) => {
    if (!isOwnerIdentity((req as AuthenticatedRequest).user)) {
      return res.status(403).json({ message: "Admin only" });
    }
    const history = taskTracker.crashHistory();
    const buckets = getPinRetryBuckets();
    res.json({
      count: history.length,
      crashes: history,
      pinRetryStats: {
        commitRetries: pinRetryStats.commitRetries,
        draftRetries: pinRetryStats.draftRetries,
        total: pinRetryStats.commitRetries + pinRetryStats.draftRetries,
        since: pinRetryStats.since,
        buckets: buckets.map(b => ({
          minute: b.minute,
          commitRetries: b.commitRetries,
          draftRetries: b.draftRetries,
          total: b.commitRetries + b.draftRetries,
        })),
      },
    });
  });

  // Admin endpoint: force-clear stalled upload intents for a specific user.
  app.delete("/api/admin/stalled-intents/:userId", isAuthenticated, async (req: any, res) => {
    if (!isOwnerIdentity((req as AuthenticatedRequest).user)) {
      return res.status(403).json({ message: "Forbidden" });
    }
    const { userId } = req.params;
    if (!userId || typeof userId !== "string") {
      return res.status(400).json({ message: "userId required" });
    }
    try {
      const cleared = await storage.clearStalledIntentsForUser(userId);
      res.json({ cleared });
    } catch (err) {
      console.error("Error clearing stalled intents for user:", err);
      res.status(500).json({ message: "Failed to clear stalled intents" });
    }
  });

  // Admin endpoint: clear the in-memory crash history and persisted crash log.
  app.delete("/api/admin/crashes", isAuthenticated, async (req: any, res) => {
    if (!isOwnerIdentity((req as AuthenticatedRequest).user)) {
      return res.status(403).json({ message: "Admin only" });
    }
    taskTracker.clearCrashHistory();
    const crashLogPath = path.join(process.cwd(), ".crash_log.json");
    try {
      await fs.writeFile(crashLogPath, "[]", "utf8");
    } catch {
      // Best-effort — don't fail the request if the file write fails.
    }
    res.json({ cleared: true });
  });

  // Admin endpoint: data-consistency integrity checks.
  app.get("/api/admin/integrity-checks", isAuthenticated, async (req: any, res) => {
    if (!isOwnerIdentity((req as AuthenticatedRequest).user)) {
      return res.status(403).json({ message: "Forbidden" });
    }
    try {
      const [mismatch] = (await db.execute(
        sql`SELECT COUNT(*)::int AS count FROM counting_sessions
            WHERE trashed_from_folder_id IS NOT NULL
              AND folder_id IS NOT NULL
              AND folder_id != trashed_from_folder_id`
      )).rows as [{ count: number }];

      const [stale] = (await db.execute(
        sql`SELECT COUNT(*)::int AS count FROM counting_sessions
            WHERE trashed_from_folder_id IS NOT NULL
              AND deleted_at IS NULL`
      )).rows as [{ count: number }];

      const [orphanedFolder] = (await db.execute(
        sql`SELECT COUNT(*)::int AS count FROM counting_sessions cs
            JOIN folders f ON cs.folder_id = f.id
            WHERE f.deleted_at IS NOT NULL
              AND cs.deleted_at IS NULL`
      )).rows as [{ count: number }];

      const [zeroFootage] = (await db.execute(
        sql`SELECT COUNT(*)::int AS count FROM entries
            WHERE footage IS NULL OR footage <= 0`
      )).rows as [{ count: number }];

      const [stalePins] = (await db.execute(
        sql.raw(STALE_UNCOMMITTED_PINS_QUERY)
      )).rows as [{ count: number }];

      const [staleIntents] = (await db.execute(
        sql`SELECT COUNT(*)::int AS count FROM upload_intents
            WHERE created_at < NOW() - INTERVAL '48 hours'`
      )).rows as [{ count: number }];

      res.json({
        checks: [
          {
            id: "trashed_from_folder_mismatch",
            label: "trashedFromFolderId / folderId mismatch",
            description: "Sessions where both folder_id and trashed_from_folder_id are set but differ",
            count: Number(mismatch.count),
            fixable: true,
          },
          {
            id: "stale_trashed_from_folder",
            label: "Stale trashedFromFolderId on active sessions",
            description: "Sessions with trashed_from_folder_id set but not currently trashed (deleted_at IS NULL)",
            count: Number(stale.count),
            fixable: true,
          },
          {
            id: "session_in_deleted_folder",
            label: "Active sessions inside a trashed folder",
            description: "Non-trashed sessions whose folder_id points to a soft-deleted folder",
            count: Number(orphanedFolder.count),
            fixable: true,
          },
          {
            id: "entries_zero_footage",
            label: "Entries with zero or missing footage",
            description: "Committed entries where footage is NULL or 0 — likely a data entry error",
            count: Number(zeroFootage.count),
            fixable: false,
          },
          {
            id: "uncommitted_pins_stale",
            label: "Stale uncommitted pins (>7 days old)",
            description: "Draft pins with no linked entry on sessions active for over 7 days",
            count: Number(stalePins.count),
            fixable: true,
          },
          {
            id: "stale_upload_intents",
            label: "Stale upload intents (>48 hours old)",
            description: "Upload intent records that were never completed and are older than 48 hours",
            count: Number(staleIntents.count),
            fixable: true,
          },
        ],
      });
    } catch (err) {
      console.error("[integrity-checks]", err);
      res.status(500).json({ message: "Internal error" });
    }
  });

  // Admin endpoint: one-click repair for flagged integrity issues.
  app.post("/api/admin/integrity-fix/:checkId", isAuthenticated, async (req: any, res) => {
    if (!isOwnerIdentity((req as AuthenticatedRequest).user)) {
      return res.status(403).json({ message: "Forbidden" });
    }
    const { checkId } = req.params;
    try {
      let result;
      if (checkId === "trashed_from_folder_mismatch") {
        result = await db.execute(
          sql`UPDATE counting_sessions
              SET trashed_from_folder_id = NULL
              WHERE trashed_from_folder_id IS NOT NULL
                AND folder_id IS NOT NULL
                AND folder_id != trashed_from_folder_id`
        );
      } else if (checkId === "stale_trashed_from_folder") {
        result = await db.execute(
          sql`UPDATE counting_sessions
              SET trashed_from_folder_id = NULL
              WHERE trashed_from_folder_id IS NOT NULL
                AND deleted_at IS NULL`
        );
      } else if (checkId === "session_in_deleted_folder") {
        result = await db.execute(
          sql`UPDATE counting_sessions
              SET folder_id = NULL
              WHERE folder_id IN (SELECT id FROM folders WHERE deleted_at IS NOT NULL)
                AND deleted_at IS NULL`
        );
      } else if (checkId === "uncommitted_pins_stale") {
        result = await db.execute(
          sql.raw(DELETE_STALE_UNCOMMITTED_PINS_QUERY)
        );
      } else if (checkId === "stale_upload_intents") {
        result = await db.execute(
          sql`DELETE FROM upload_intents
              WHERE created_at < NOW() - INTERVAL '48 hours'`
        );
      } else {
        return res.status(400).json({ message: "Unknown checkId" });
      }
      const fixed = result.rowCount ?? 0;
      console.log(`[integrity-fix] ${checkId}: fixed ${fixed} row(s)`);
      res.json({ fixed });
    } catch (err) {
      console.error("[integrity-fix]", err);
      res.status(500).json({ message: "Fix failed" });
    }
  });

  app.get("/api/admin/pdf-jobs", isAuthenticated, async (req: any, res) => {
    if (!isOwnerIdentity((req as AuthenticatedRequest).user)) {
      return res.status(403).json({ message: "Forbidden" });
    }
    const now = Date.now();
    let activeCount = 0;
    let completedCount = 0;
    let totalBufferBytes = 0;
    let oldestJobAgeMs: number | null = null;
    const jobs: Array<{ id: string; createdAt: number; complete: boolean; completedAt?: number }> = [];
    for (const row of await pdfJobRepository.metadataForAdmin()) {
      const id = row.id;
      const job = { createdAt: row.created_at.getTime(), completedAt: row.completed_at?.getTime(),
        complete: !["queued","running","cancelling"].includes(row.state) };
      if (job.complete) completedCount++;
      else activeCount++;
      const ageMs = now - job.createdAt;
      if (oldestJobAgeMs === null || ageMs > oldestJobAgeMs) oldestJobAgeMs = ageMs;
      jobs.push({ id, createdAt: job.createdAt, complete: job.complete, completedAt: job.completedAt });
    }
    res.json({ activeCount, completedCount, totalBufferBytes, oldestJobAgeMs, jobs });
  });

  app.delete("/api/admin/pdf-jobs/:jobId", isAuthenticated, async (req: any, res) => {
    if (!isOwnerIdentity((req as AuthenticatedRequest).user)) {
      return res.status(403).json({ message: "Forbidden" });
    }
    const { jobId } = req.params;
    if (!await pdfJobRepository.cancel(jobId)) {
      return res.status(404).json({ message: "Job not found" });
    }
    pdfJobs.get(jobId)?.controller?.abort();
    pdfJobs.delete(jobId);
    res.json({ ok: true, jobId });
  });

  // Public endpoint: fire-and-forget page view tracking.
  // Only coarse route labels and daily-scoped keyed visitor IDs reach storage.
  app.post("/api/track/pageview", pageviewRateLimiter, createPageViewHandler({
    secret: () => process.env.SESSION_SECRET,
    write: ({ path: pagePath, visitorHash }) => db.execute(sql`
      INSERT INTO page_views (path, visitor_hash, created_at)
      VALUES (${pagePath}, ${visitorHash}, NOW())
    `),
  }));

  app.get("/api/admin/summary", isAuthenticated, async (req: any, res) => {
    if (!isOwnerIdentity((req as AuthenticatedRequest).user)) return res.status(403).json({ message: "Forbidden" });
    try {
      const [totalUsers] = (await db.execute(
        sql`SELECT COUNT(*)::int AS count FROM users`
      )).rows as [{ count: number }];
      const [newUsersWeek] = (await db.execute(
        sql`SELECT COUNT(*)::int AS count FROM users WHERE created_at > NOW() - INTERVAL '7 days'`
      )).rows as [{ count: number }];
      const [newUsersMonth] = (await db.execute(
        sql`SELECT COUNT(*)::int AS count FROM users WHERE created_at > NOW() - INTERVAL '30 days'`
      )).rows as [{ count: number }];
      const [totalSessions] = (await db.execute(
        sql`SELECT COUNT(*)::int AS count FROM counting_sessions WHERE deleted_at IS NULL`
      )).rows as [{ count: number }];
      const [totalEntries] = (await db.execute(
        sql`SELECT COUNT(*)::int AS count FROM entries`
      )).rows as [{ count: number }];
      const [totalPhotos] = (await db.execute(
        sql`SELECT COUNT(*)::int AS count FROM photos`
      )).rows as [{ count: number }];
      res.json({
        totalUsers: Number(totalUsers.count),
        newUsersWeek: Number(newUsersWeek.count),
        newUsersMonth: Number(newUsersMonth.count),
        totalSessions: Number(totalSessions.count),
        totalEntries: Number(totalEntries.count),
        totalPhotos: Number(totalPhotos.count),
      });
    } catch (err) {
      console.error("[admin-summary]", err);
      res.status(500).json({ message: "Internal error" });
    }
  });

  app.get("/api/admin/ai-usage", isAuthenticated, async (req: any, res) => {
    if (!isOwnerIdentity((req as AuthenticatedRequest).user)) return res.status(403).json({ message: "Forbidden" });
    try {
      const [totals] = (await db.execute(sql`
        SELECT
          COUNT(*)::int AS total_requests,
          COALESCE(SUM(prompt_tokens), 0)::int AS total_prompt_tokens,
          COALESCE(SUM(completion_tokens), 0)::int AS total_completion_tokens
        FROM ai_usage_logs
        WHERE created_at > NOW() - INTERVAL '30 days'
      `)).rows as [{ total_requests: number; total_prompt_tokens: number; total_completion_tokens: number }];

      const byFeatureRows = (await db.execute(sql`
        SELECT feature,
          COUNT(*)::int AS requests,
          COALESCE(SUM(prompt_tokens), 0)::int AS prompt_tokens,
          COALESCE(SUM(completion_tokens), 0)::int AS completion_tokens
        FROM ai_usage_logs
        WHERE created_at > NOW() - INTERVAL '30 days'
        GROUP BY feature
        ORDER BY requests DESC
      `)).rows as Array<{ feature: string; requests: number; prompt_tokens: number; completion_tokens: number }>;

      const byUserRows = (await db.execute(sql`
        SELECT al.user_id,
          COALESCE(
            NULLIF(TRIM(COALESCE(u.first_name,'') || ' ' || COALESCE(u.last_name,'')), ''),
            al.user_id,
            'Unknown'
          ) AS display_name,
          COUNT(*)::int AS requests,
          COALESCE(SUM(al.prompt_tokens + al.completion_tokens), 0)::int AS tokens
        FROM ai_usage_logs al
        LEFT JOIN users u ON u.id = al.user_id
        WHERE al.created_at > NOW() - INTERVAL '30 days'
        GROUP BY al.user_id, display_name
        ORDER BY requests DESC
        LIMIT 20
      `)).rows as Array<{ user_id: string | null; display_name: string; requests: number; tokens: number }>;

      const dailyRows = (await db.execute(sql`
        SELECT DATE(created_at)::text AS date, COUNT(*)::int AS requests
        FROM ai_usage_logs
        WHERE created_at > NOW() - INTERVAL '30 days'
        GROUP BY DATE(created_at)
        ORDER BY date
      `)).rows as Array<{ date: string; requests: number }>;

      const providerRows = (await db.execute(sql`
        SELECT provider, endpoint, route, status,
          COUNT(*)::int AS requests,
          COALESCE(SUM(prompt_tokens), 0)::int AS prompt_tokens,
          COALESCE(SUM(completion_tokens), 0)::int AS completion_tokens,
          COALESCE(AVG(latency_ms), 0)::int AS average_latency_ms,
          COALESCE(SUM(retry_count), 0)::int AS retries
        FROM ai_usage_logs
        WHERE created_at > NOW() - INTERVAL '30 days'
        GROUP BY provider, endpoint, route, status
        ORDER BY requests DESC
      `)).rows as Array<{
        provider: string;
        endpoint: string | null;
        route: string | null;
        status: string;
        requests: number;
        prompt_tokens: number;
        completion_tokens: number;
        average_latency_ms: number;
        retries: number;
      }>;

      res.json({
        totalRequests: Number(totals.total_requests),
        totalPromptTokens: Number(totals.total_prompt_tokens),
        totalCompletionTokens: Number(totals.total_completion_tokens),
        byFeature: byFeatureRows.map(r => ({
          feature: r.feature,
          requests: Number(r.requests),
          promptTokens: Number(r.prompt_tokens),
          completionTokens: Number(r.completion_tokens),
        })),
        byUser: byUserRows.map(r => ({
          userId: null,
          displayName: r.display_name,
          requests: Number(r.requests),
          tokens: Number(r.tokens),
        })),
        dailyTrend: dailyRows.map(r => ({ date: r.date, requests: Number(r.requests) })),
        byProvider: providerRows.map(r => ({
          provider: r.provider,
          endpoint: r.endpoint,
          route: r.route,
          status: r.status,
          requests: Number(r.requests),
          promptTokens: Number(r.prompt_tokens),
          completionTokens: Number(r.completion_tokens),
          averageLatencyMs: Number(r.average_latency_ms),
          retries: Number(r.retries),
        })),
      });
    } catch (err) {
      console.error("[admin-ai-usage]", err);
      res.status(500).json({ message: "Internal error" });
    }
  });

  app.get("/api/admin/page-views", isAuthenticated, async (req: any, res) => {
    if (!isOwnerIdentity((req as AuthenticatedRequest).user)) return res.status(403).json({ message: "Forbidden" });
    try {
      const [totals] = (await db.execute(sql`
        SELECT COUNT(*)::int AS total_views
        FROM page_views
        WHERE created_at > NOW() - INTERVAL '30 days'
      `)).rows as [{ total_views: number }];

      const [uniqueToday] = (await db.execute(sql`
        SELECT COUNT(DISTINCT visitor_hash)::int AS unique_visitors
        FROM page_views
        WHERE created_at >= CURRENT_DATE
      `)).rows as [{ unique_visitors: number }];

      const byPathRows = (await db.execute(sql`
        SELECT path, COUNT(*)::int AS views
        FROM page_views
        WHERE created_at > NOW() - INTERVAL '30 days'
        GROUP BY path
        ORDER BY views DESC
        LIMIT 15
      `)).rows as Array<{ path: string; views: number }>;

      const dailyRows = (await db.execute(sql`
        SELECT DATE(created_at)::text AS date, COUNT(*)::int AS views
        FROM page_views
        WHERE created_at > NOW() - INTERVAL '30 days'
        GROUP BY DATE(created_at)
        ORDER BY date
      `)).rows as Array<{ date: string; views: number }>;

      res.json({
        totalViews: Number(totals.total_views),
        uniqueVisitorsToday: Number(uniqueToday.unique_visitors),
        byPath: byPathRows.map(r => ({ path: r.path, views: Number(r.views) })),
        dailyTrend: dailyRows.map(r => ({ date: r.date, views: Number(r.views) })),
      });
    } catch (err) {
      console.error("[admin-page-views]", err);
      res.status(500).json({ message: "Internal error" });
    }
  });
}
