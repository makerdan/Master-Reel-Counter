import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, inArray, lte, sql } from "drizzle-orm";
import { db } from "../db";
import { scannerApplyJobs, type ScannerApplyJob } from "@shared/schema";
import type {
  ScannerApplyJobItem,
  ScannerApplyJobStatus,
  ScannerApplyJobSummary,
} from "@shared/scannerApply";

export const SCANNER_APPLY_ACTIVE_EXPIRY_MS = 30 * 60 * 1000;
export const SCANNER_APPLY_RETENTION_MS = 24 * 60 * 60 * 1000;
const SCANNER_APPLY_ADVISORY_NAMESPACE = 1842910421;

export interface CreateScannerApplyJobParams {
  sessionId: number;
  userId: string;
  username?: string | null;
  idempotencyKey?: string | null;
  items: ScannerApplyJobItem[];
  blocked: string[];
}

export interface CreateScannerApplyJobResult {
  job: ScannerApplyJob;
  created: boolean;
  conflict: boolean;
}

export interface ScannerApplyProgressPatch {
  processedItems: number;
  successCount: number;
  succeededPinIds: number[];
  failures: string[];
}

export function toScannerApplyJobSummary(job: ScannerApplyJob): ScannerApplyJobSummary {
  const items = Array.isArray(job.items) ? job.items : [];
  const photoIds = Array.from(new Set(items.map((item) => item.photoId)));
  return {
    id: job.id,
    sessionId: job.sessionId,
    userId: job.userId,
    status: job.status as ScannerApplyJobStatus,
    totalItems: job.totalItems,
    processedItems: job.processedItems,
    successCount: job.successCount,
    succeededPinIds: Array.isArray(job.succeededPinIds) ? job.succeededPinIds : [],
    photoIds,
    failures: Array.isArray(job.failures) ? job.failures : [],
    blocked: Array.isArray(job.blocked) ? job.blocked : [],
    errorMessage: job.errorMessage ?? null,
    createdAt: job.createdAt.toISOString(),
    startedAt: job.startedAt ? job.startedAt.toISOString() : null,
    completedAt: job.completedAt ? job.completedAt.toISOString() : null,
    updatedAt: job.updatedAt.toISOString(),
    expiresAt: job.expiresAt.toISOString(),
  };
}

export class ScannerApplyJobRepository {
  async createOrReuse(params: CreateScannerApplyJobParams): Promise<CreateScannerApplyJobResult> {
    const now = new Date();
    const idempotencyKey = params.idempotencyKey ?? null;
    const isEmptyImmediate = params.items.length === 0;

    return db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${SCANNER_APPLY_ADVISORY_NAMESPACE}, ${params.sessionId})`,
      );

      if (idempotencyKey) {
        const [existingByKey] = await tx
          .select()
          .from(scannerApplyJobs)
          .where(
            and(
              eq(scannerApplyJobs.sessionId, params.sessionId),
              eq(scannerApplyJobs.userId, params.userId),
              eq(scannerApplyJobs.idempotencyKey, idempotencyKey),
              gt(scannerApplyJobs.expiresAt, now),
            ),
          )
          .limit(1);
        if (existingByKey) {
          return { job: existingByKey, created: false, conflict: false };
        }
      }

      const [activeJob] = await tx
        .select()
        .from(scannerApplyJobs)
        .where(
          and(
            eq(scannerApplyJobs.sessionId, params.sessionId),
            inArray(scannerApplyJobs.status, ["queued", "running"]),
            gt(scannerApplyJobs.expiresAt, now),
          ),
        )
        .orderBy(desc(scannerApplyJobs.createdAt))
        .limit(1);

      if (activeJob) {
        return { job: activeJob, created: false, conflict: true };
      }

      const id = randomUUID();
      const expiresAt = new Date(
        now.getTime() + (isEmptyImmediate ? SCANNER_APPLY_RETENTION_MS : SCANNER_APPLY_ACTIVE_EXPIRY_MS),
      );
      const [inserted] = await tx
        .insert(scannerApplyJobs)
        .values({
          id,
          sessionId: params.sessionId,
          userId: params.userId,
          username: params.username ?? null,
          idempotencyKey,
          status: isEmptyImmediate ? "completed" : "queued",
          totalItems: params.items.length,
          processedItems: 0,
          successCount: 0,
          items: params.items,
          succeededPinIds: [],
          failures: [],
          blocked: params.blocked,
          errorMessage: null,
          createdAt: now,
          startedAt: isEmptyImmediate ? now : null,
          completedAt: isEmptyImmediate ? now : null,
          updatedAt: now,
          expiresAt,
        })
        .returning();

      return { job: inserted, created: true, conflict: false };
    });
  }

  async markRunning(id: string): Promise<ScannerApplyJob | undefined> {
    const now = new Date();
    const [updated] = await db
      .update(scannerApplyJobs)
      .set({
        status: "running",
        startedAt: now,
        updatedAt: now,
      })
      .where(and(eq(scannerApplyJobs.id, id), eq(scannerApplyJobs.status, "queued")))
      .returning();
    return updated;
  }

  async updateProgress(id: string, patch: ScannerApplyProgressPatch): Promise<ScannerApplyJob | undefined> {
    const now = new Date();
    const [updated] = await db
      .update(scannerApplyJobs)
      .set({
        processedItems: patch.processedItems,
        successCount: patch.successCount,
        succeededPinIds: patch.succeededPinIds,
        failures: patch.failures,
        updatedAt: now,
      })
      .where(and(eq(scannerApplyJobs.id, id), eq(scannerApplyJobs.status, "running")))
      .returning();
    return updated;
  }

  async markCompleted(id: string, patch: ScannerApplyProgressPatch): Promise<ScannerApplyJob | undefined> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SCANNER_APPLY_RETENTION_MS);
    const [updated] = await db
      .update(scannerApplyJobs)
      .set({
        status: "completed",
        processedItems: patch.processedItems,
        successCount: patch.successCount,
        succeededPinIds: patch.succeededPinIds,
        failures: patch.failures,
        completedAt: now,
        updatedAt: now,
        expiresAt,
      })
      .where(eq(scannerApplyJobs.id, id))
      .returning();
    return updated;
  }

  async markFailed(
    id: string,
    errorMessage: string,
    patch?: ScannerApplyProgressPatch,
  ): Promise<ScannerApplyJob | undefined> {
    const now = new Date();
    const expiresAt = new Date(now.getTime() + SCANNER_APPLY_RETENTION_MS);
    const [updated] = await db
      .update(scannerApplyJobs)
      .set({
        status: "failed",
        errorMessage,
        ...(patch
          ? {
              processedItems: patch.processedItems,
              successCount: patch.successCount,
              succeededPinIds: patch.succeededPinIds,
              failures: patch.failures,
            }
          : {}),
        completedAt: now,
        updatedAt: now,
        expiresAt,
      })
      .where(eq(scannerApplyJobs.id, id))
      .returning();
    return updated;
  }

  async getById(id: string, sessionId?: number): Promise<ScannerApplyJob | undefined> {
    const now = new Date();
    const conditions = [
      eq(scannerApplyJobs.id, id),
      gt(scannerApplyJobs.expiresAt, now),
    ];
    if (sessionId !== undefined) {
      conditions.push(eq(scannerApplyJobs.sessionId, sessionId));
    }
    const [row] = await db
      .select()
      .from(scannerApplyJobs)
      .where(and(...conditions))
      .limit(1);
    return row;
  }

  async getLatestForSession(sessionId: number): Promise<ScannerApplyJob | undefined> {
    const now = new Date();
    const [active] = await db
      .select()
      .from(scannerApplyJobs)
      .where(
        and(
          eq(scannerApplyJobs.sessionId, sessionId),
          inArray(scannerApplyJobs.status, ["queued", "running"]),
          gt(scannerApplyJobs.expiresAt, now),
        ),
      )
      .orderBy(desc(scannerApplyJobs.createdAt))
      .limit(1);
    if (active) return active;

    const [latest] = await db
      .select()
      .from(scannerApplyJobs)
      .where(
        and(
          eq(scannerApplyJobs.sessionId, sessionId),
          gt(scannerApplyJobs.expiresAt, now),
        ),
      )
      .orderBy(desc(scannerApplyJobs.createdAt))
      .limit(1);
    return latest;
  }

  async pruneExpired(): Promise<{ timedOut: number; deleted: number }> {
    const now = new Date();
    const retentionExpiresAt = new Date(now.getTime() + SCANNER_APPLY_RETENTION_MS);
    const timedOutRows = await db
      .update(scannerApplyJobs)
      .set({
        status: "failed",
        errorMessage: "Apply job timed out",
        completedAt: now,
        updatedAt: now,
        expiresAt: retentionExpiresAt,
      })
      .where(
        and(
          inArray(scannerApplyJobs.status, ["queued", "running"]),
          lte(scannerApplyJobs.expiresAt, now),
        ),
      )
      .returning({ id: scannerApplyJobs.id });

    const deletedRows = await db
      .delete(scannerApplyJobs)
      .where(
        and(
          inArray(scannerApplyJobs.status, ["completed", "failed"]),
          lte(scannerApplyJobs.expiresAt, now),
        ),
      )
      .returning({ id: scannerApplyJobs.id });

    return { timedOut: timedOutRows.length, deleted: deletedRows.length };
  }
}

export const scannerApplyJobRepository = new ScannerApplyJobRepository();
