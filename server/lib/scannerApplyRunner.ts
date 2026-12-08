import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "../db";
import { encryptEntry } from "../encryption";
import {
  countingSessions,
  entries,
  insertEntrySchema,
  photos,
  pins,
  type ScannerApplyJob,
} from "@shared/schema";
import type { ScannerApplyJobItem } from "@shared/scannerApply";
import { taskTracker } from "./taskTracker";
import {
  scannerApplyJobRepository,
  toScannerApplyJobSummary,
  type ScannerApplyJobRepository,
} from "./scannerApplyJobRepository";

type DbTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface ScannerApplyRunnerDeps {
  repository?: ScannerApplyJobRepository;
  deriveAdvisoryLockKeys: (userId: string) => [number, number];
  acquireSharedEncodingLock: (tx: DbTx, lk1: number, lk2: number) => Promise<void>;
  getEncryptionKey: (userId: string) => Promise<Buffer | null>;
  broadcastToSession: (sessionId: number, message: Record<string, unknown>) => void;
  logActivity: (
    sessionId: number,
    userId: string,
    username: string | undefined,
    action: string,
    entityType?: string,
    entityId?: number,
    details?: string,
  ) => Promise<void> | void;
  touchSession?: (sessionId: number) => Promise<void>;
  checkLocked?: (session: { isLocked: boolean }, role: "owner" | "editor" | "viewer") => string | null;
  /** Optional test hook called before each item executes. */
  beforeEachItem?: (item: ScannerApplyJobItem, index: number) => Promise<void> | void;
}

export interface RunScannerApplyJobContext {
  job: ScannerApplyJob;
  sessionOwnerUserId: string;
  actorRole: "owner" | "editor" | "viewer";
}

function formatFailureMessage(item: ScannerApplyJobItem, error: any): string {
  const label = item.label || `Pin ${item.pinId}`;
  const code = error?.code ?? error?.cause?.code;
  const msg = `${String(error?.message || "")} ${String(error?.cause?.message || "")}`;
  if (
    code === "23505" ||
    /already exists/i.test(msg) ||
    /already committed/i.test(msg) ||
    /duplicate key value/i.test(msg)
  ) {
    return `${label} (label already taken)`;
  }
  return label;
}

async function resolveParentPinForDetailShotTx(
  tx: DbTx,
  detailPhotoId: number,
  entryId: number,
  sessionId: number,
): Promise<void> {
  await tx
    .update(pins)
    .set({ entryId, updatedAt: new Date() })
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
        )`,
      ),
    );
}

async function commitDraftItem(
  item: ScannerApplyJobItem,
  job: ScannerApplyJob,
  sessionOwnerUserId: string,
  deps: ScannerApplyRunnerDeps,
): Promise<{ createdEntryId: number; reelTag: string }> {
  const [lk1, lk2] = deps.deriveAdvisoryLockKeys(sessionOwnerUserId);
  const operationId = `scanapply:${job.id}:${item.pinId}`;

  return db.transaction(async (tx) => {
    await deps.acquireSharedEncodingLock(tx, lk1, lk2);

    const [photo] = await tx
      .select({
        id: photos.id,
        aisle: photos.aisle,
        section: photos.section,
      })
      .from(photos)
      .where(and(eq(photos.id, item.photoId), eq(photos.sessionId, job.sessionId)))
      .limit(1);
    if (!photo) {
      throw new Error("Photo not found");
    }

    const reelCount = item.reelCount ?? 1;
    const wireDetails = item.wireDetails ? item.wireDetails.toUpperCase() : "";
    const vendorCode = item.vendorCode ? item.vendorCode.toUpperCase() : "";
    const computedFootage =
      item.footage != null
        ? Math.round(reelCount > 1 ? item.footage * reelCount : item.footage)
        : null;

    const key = await deps.getEncryptionKey(sessionOwnerUserId);
    let rawEntry: Record<string, any> = {
      sessionId: job.sessionId,
      userId: job.userId,
      photoId: photo.id,
      aisle: photo.aisle || "",
      section: photo.section || "",
      position: item.label != null ? String(item.label) : "",
      reelTag: wireDetails,
      manufacturer: vendorCode,
      footage: computedFootage,
      reelCount,
      clientOperationId: operationId,
    };
    if (item.wireType) rawEntry.wireType = item.wireType;
    if (item.gauge) rawEntry.gauge = item.gauge;
    if (item.color) rawEntry.color = item.color;
    if (item.conductors) rawEntry.conductors = item.conductors;

    if (key) {
      rawEntry = encryptEntry(rawEntry, key) as Record<string, any>;
    }
    const parsedEntry = insertEntrySchema.parse(rawEntry);
    const [createdEntry] = await tx.insert(entries).values(parsedEntry).returning({ id: entries.id });
    if (!createdEntry) {
      throw new Error("Failed to create entry");
    }

    const now = new Date();
    const pinUpdateValues = {
      entryId: createdEntry.id,
      xPercent: item.xPercent,
      yPercent: item.yPercent,
      label: item.label ?? null,
      reelCount,
      wireDetails: wireDetails || null,
      vendorCode: vendorCode || null,
      footage: item.footage ?? null,
      flagged: Boolean(item.flagged),
      updatedAt: now,
    };

    // Promote the existing draft pin in place so no orphaned draft remains,
    // and any duplicate committed label triggers a unique constraint rollback.
    let targetDraftId: number | null = null;
    const [byId] = await tx
      .select({ id: pins.id, entryId: pins.entryId })
      .from(pins)
      .where(and(eq(pins.id, item.pinId), eq(pins.photoId, photo.id)))
      .for("update")
      .limit(1);

    if (byId) {
      if (byId.entryId != null) {
        throw new Error("A pin with that label already exists on this photo");
      }
      targetDraftId = byId.id;
    } else if (item.draftClientId) {
      const [byClientId] = await tx
        .select({ id: pins.id, entryId: pins.entryId })
        .from(pins)
        .where(and(eq(pins.photoId, photo.id), eq(pins.draftClientId, item.draftClientId)))
        .for("update")
        .limit(1);
      if (byClientId) {
        if (byClientId.entryId != null) {
          throw new Error("A pin with that label already exists on this photo");
        }
        targetDraftId = byClientId.id;
      }
    } else if (item.label) {
      const [byLabel] = await tx
        .select({ id: pins.id, entryId: pins.entryId })
        .from(pins)
        .where(and(eq(pins.photoId, photo.id), eq(pins.label, item.label)))
        .for("update")
        .limit(1);
      if (byLabel) {
        if (byLabel.entryId != null) {
          throw new Error("A pin with that label already exists on this photo");
        }
        targetDraftId = byLabel.id;
      }
    }

    if (targetDraftId !== null) {
      await tx
        .update(pins)
        .set(pinUpdateValues)
        .where(and(eq(pins.id, targetDraftId), isNull(pins.entryId)));
    } else {
      await tx.insert(pins).values({
        photoId: photo.id,
        draftClientId: item.draftClientId ?? null,
        ...pinUpdateValues,
      });
    }

    await resolveParentPinForDetailShotTx(tx, photo.id, createdEntry.id, job.sessionId);

    return { createdEntryId: createdEntry.id, reelTag: wireDetails };
  });
}

async function updateExistingItem(
  item: ScannerApplyJobItem,
  job: ScannerApplyJob,
  sessionOwnerUserId: string,
  deps: ScannerApplyRunnerDeps,
): Promise<{ updated: boolean }> {
  const wireDetails = item.wireDetails ? item.wireDetails.toUpperCase() : "";
  const vendorCode = item.vendorCode ? item.vendorCode.toUpperCase() : "";

  const pinUpdates: Record<string, any> = {};
  if (wireDetails) pinUpdates.wireDetails = wireDetails;
  if (vendorCode) pinUpdates.vendorCode = vendorCode;
  if (item.footage != null) pinUpdates.footage = item.footage;

  if (Object.keys(pinUpdates).length === 0) {
    return { updated: false };
  }

  const [lk1, lk2] = deps.deriveAdvisoryLockKeys(sessionOwnerUserId);

  return db.transaction(async (tx) => {
    await deps.acquireSharedEncodingLock(tx, lk1, lk2);

    const [currentPin] = await tx
      .select({
        id: pins.id,
        photoId: pins.photoId,
        entryId: pins.entryId,
        reelCount: pins.reelCount,
      })
      .from(pins)
      .where(eq(pins.id, item.pinId))
      .for("update")
      .limit(1);
    if (!currentPin) {
      throw new Error("Pin not found");
    }

    const [photo] = await tx
      .select({ id: photos.id })
      .from(photos)
      .where(and(eq(photos.id, currentPin.photoId), eq(photos.sessionId, job.sessionId)))
      .limit(1);
    if (!photo) {
      throw new Error("Pin not found");
    }

    const now = new Date();
    await tx
      .update(pins)
      .set({ ...pinUpdates, updatedAt: now })
      .where(eq(pins.id, currentPin.id));

    const linkedEntryId = currentPin.entryId ?? item.entryId ?? null;
    if (linkedEntryId != null) {
      const [currentEntry] = await tx
        .select()
        .from(entries)
        .where(and(eq(entries.id, linkedEntryId), eq(entries.sessionId, job.sessionId)))
        .for("update")
        .limit(1);

      if (currentEntry) {
        const rc = currentPin.reelCount ?? item.reelCount ?? 1;
        const entryUpdates: Record<string, any> = {
          reelCount: rc,
        };
        if (wireDetails) entryUpdates.reelTag = wireDetails;
        if (vendorCode) entryUpdates.manufacturer = vendorCode;
        if (item.footage != null) entryUpdates.footage = Math.round(item.footage * rc);
        if (item.wireType) entryUpdates.wireType = item.wireType;
        if (item.gauge) entryUpdates.gauge = item.gauge;
        if (item.color) entryUpdates.color = item.color;
        if (item.conductors) entryUpdates.conductors = item.conductors;

        const key = await deps.getEncryptionKey(sessionOwnerUserId);
        const encryptedUpdates = key
          ? (encryptEntry(entryUpdates, key) as Record<string, any>)
          : entryUpdates;
        const nextUpdatedAt = new Date(Math.max(Date.now(), currentEntry.updatedAt.getTime() + 1));

        await tx
          .update(entries)
          .set({ ...encryptedUpdates, updatedAt: nextUpdatedAt })
          .where(eq(entries.id, currentEntry.id));
      }
    }

    return { updated: true };
  });
}

export async function runScannerApplyJob(
  ctx: RunScannerApplyJobContext,
  deps: ScannerApplyRunnerDeps,
): Promise<ScannerApplyJob | undefined> {
  const repository = deps.repository ?? scannerApplyJobRepository;
  const { job, sessionOwnerUserId, actorRole } = ctx;

  taskTracker.increment();
  const succeededPinIds: number[] = [];
  const failures: string[] = [];
  let processedItems = 0;

  try {
    const running = await repository.markRunning(job.id);
    if (!running) {
      return repository.getById(job.id, job.sessionId);
    }

    deps.broadcastToSession(job.sessionId, {
      type: "scanner_apply_progress",
      sessionId: job.sessionId,
      job: toScannerApplyJobSummary(running),
    });

    const items = Array.isArray(running.items) ? running.items : [];
    let anyCreatedOrUpdated = false;

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (deps.beforeEachItem) {
        await deps.beforeEachItem(item, i);
      }

      // Re-verify session still exists and isn't locked for this actor mid-batch.
      const [sessionRow] = await db
        .select({ id: countingSessions.id, isLocked: countingSessions.isLocked, deletedAt: countingSessions.deletedAt })
        .from(countingSessions)
        .where(eq(countingSessions.id, job.sessionId))
        .limit(1);
      if (!sessionRow || sessionRow.deletedAt != null) {
        throw new Error("Session is no longer available");
      }
      if (deps.checkLocked) {
        const lockMsg = deps.checkLocked(sessionRow, actorRole);
        if (lockMsg) {
          throw new Error(lockMsg);
        }
      }

      try {
        if (item.isDraft) {
          const { createdEntryId, reelTag } = await commitDraftItem(
            item,
            running,
            sessionOwnerUserId,
            deps,
          );
          succeededPinIds.push(item.pinId);
          anyCreatedOrUpdated = true;
          try {
            await deps.logActivity(
              job.sessionId,
              job.userId,
              job.username ?? undefined,
              "entry_created",
              "entry",
              createdEntryId,
              reelTag || undefined,
            );
          } catch {}
        } else {
          const { updated } = await updateExistingItem(
            item,
            running,
            sessionOwnerUserId,
            deps,
          );
          if (updated) {
            succeededPinIds.push(item.pinId);
            anyCreatedOrUpdated = true;
          }
        }
      } catch (itemErr: any) {
        failures.push(formatFailureMessage(item, itemErr));
      }

      processedItems = i + 1;
      const updatedJob = await repository.updateProgress(job.id, {
        processedItems,
        successCount: succeededPinIds.length,
        succeededPinIds: [...succeededPinIds],
        failures: [...failures],
      });
      if (updatedJob) {
        deps.broadcastToSession(job.sessionId, {
          type: "scanner_apply_progress",
          sessionId: job.sessionId,
          job: toScannerApplyJobSummary(updatedJob),
        });
      }
    }

    if (anyCreatedOrUpdated && deps.touchSession) {
      try {
        await deps.touchSession(job.sessionId);
      } catch {}
    }

    const completedJob = await repository.markCompleted(job.id, {
      processedItems,
      successCount: succeededPinIds.length,
      succeededPinIds: [...succeededPinIds],
      failures: [...failures],
    });

    if (anyCreatedOrUpdated) {
      deps.broadcastToSession(job.sessionId, {
        type: "sync",
        entity: "entries",
        sessionId: job.sessionId,
      });
      deps.broadcastToSession(job.sessionId, {
        type: "sync",
        entity: "pins",
        sessionId: job.sessionId,
      });
    }

    if (completedJob) {
      deps.broadcastToSession(job.sessionId, {
        type: "scanner_apply_progress",
        sessionId: job.sessionId,
        job: toScannerApplyJobSummary(completedJob),
      });
    }

    return completedJob;
  } catch (fatalErr: any) {
    const message = fatalErr instanceof Error ? fatalErr.message : "Apply job failed";
    const failedJob = await repository
      .markFailed(job.id, message, {
        processedItems,
        successCount: succeededPinIds.length,
        succeededPinIds: [...succeededPinIds],
        failures: [...failures],
      })
      .catch(() => undefined);

    if (succeededPinIds.length > 0) {
      deps.broadcastToSession(job.sessionId, {
        type: "sync",
        entity: "entries",
        sessionId: job.sessionId,
      });
      deps.broadcastToSession(job.sessionId, {
        type: "sync",
        entity: "pins",
        sessionId: job.sessionId,
      });
    }

    if (failedJob) {
      deps.broadcastToSession(job.sessionId, {
        type: "scanner_apply_progress",
        sessionId: job.sessionId,
        job: toScannerApplyJobSummary(failedJob),
      });
    }

    return failedJob;
  } finally {
    taskTracker.decrement();
  }
}

export function startScannerApplyJobInBackground(
  ctx: RunScannerApplyJobContext,
  deps: ScannerApplyRunnerDeps,
): void {
  setImmediate(() => {
    void runScannerApplyJob(ctx, deps).catch((err) => {
      console.error("[scanner-apply] Unhandled background job error:", err);
    });
  });
}
