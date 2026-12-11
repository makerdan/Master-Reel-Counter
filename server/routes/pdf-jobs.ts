import { PdfExportJobStore, PdfExportBusyError } from "../lib/pdfExportCapacity";
import { pdfJobRepository } from "../lib/pdfJobRepository";
import { pdfOutputStorage, PdfOutputError } from "../lib/pdfOutput";
import { PdfPhotoError } from "../lib/pdfPhoto";
import {
  getPdfExportFailure,
  PDF_EXPORT_FAILURE_CODES,
  type PdfExportFailure,
} from "../../shared/pdf-export-errors";
import { getCurrentPdfJobAccess } from "./context";

export type PdfExportJob = {
  id?: string;
  objectPath?: string;
  generationTimer?: NodeJS.Timeout;
  done: number;
  total: number;
  complete: boolean;
  failure?: PdfExportFailure;
  buffer?: Buffer;
  filename?: string;
  quality?: "full" | "standard";
  companyName?: string;
  footerText?: string;
  createdAt: number;
  completedAt?: number;
  userId: string;
  sessionId: number;
  layout?: "exploded";
  controller?: AbortController;
  running?: boolean;
};

export const pdfJobs = new PdfExportJobStore<PdfExportJob>();

export function abortPdfExportsForShutdown(): void {
  for (const job of pdfJobs.values()) if (job.running) job.controller?.abort();
}

export function pdfJobOptions(req: any) {
  return {
    quality: req.query.quality === "full" ? "full" : "standard",
    companyName: typeof req.query.companyName === "string" ? req.query.companyName : undefined,
    footerText: typeof req.query.footerText === "string" ? req.query.footerText : undefined,
    filename: typeof req.query.filename === "string" && /^[a-zA-Z0-9 ._'()-]{1,236}\.pdf$/.test(req.query.filename)
      ? req.query.filename : undefined,
  };
}

export async function loadPdfJob(id: string): Promise<PdfExportJob | undefined> {
  const row = await pdfJobRepository.get(id);
  if (!row) {
    pdfJobs.get(id)?.controller?.abort();
    pdfJobs.delete(id);
    return undefined;
  }
  let job = pdfJobs.get(id);
  if (job?.running && row.state === "running") return job;
  if (!job) {
    job = { id, userId: row.user_id, sessionId: row.session_id,
      createdAt: row.created_at.getTime(), complete: false, done: 0, total: 0 };
    if (!pdfJobs.restore(id, job)) throw new PdfExportBusyError();
  }
  // Durable state wins over metadata in any instance's cache.
  Object.assign(job, row.payload, { id, objectPath: row.object_path ?? undefined,
    complete: row.state === "ready" || row.state === "failed",
    completedAt: row.completed_at?.getTime() });
  if (job.complete && !job.running) pdfJobs.settle(job);
  return job;
}

export async function beginPdfGeneration(id: string, job: PdfExportJob): Promise<boolean> {
  const key = pdfOutputStorage.key();
  if (!await pdfJobRepository.begin(id, key)) return false;
  job.id = id;
  job.objectPath = key;
  if (pdfJobs.begin(job)) return true;
  await pdfJobRepository.stopped(id, getPdfExportFailure("PDF_EXPORT_INTERRUPTED"), false);
  return false;
}

export function removePdfJobs<T extends PdfExportJob>(
  jobs: Map<string, T>,
  shouldRemove: (job: T) => boolean,
): number {
  let removed = 0;
  for (const [jobId, job] of jobs) {
    if (shouldRemove(job)) {
      job.controller?.abort();
      job.buffer = undefined;
      jobs.delete(jobId);
      removed += 1;
    }
  }
  return removed;
}

export function invalidatePdfJobs(sessionId: number, userId?: string): Promise<void> {
  const persisted = pdfJobRepository.invalidate(sessionId, userId);
  // Keep fire-and-forget callers handled, but let deletion await the original
  // promise so success cannot race durable capacity release or hide failure.
  void persisted.catch(() => console.error("[pdf] Could not persist invalidation"));
  removePdfJobs(
    pdfJobs,
    (job) => job.sessionId === sessionId && (!userId || job.userId === userId),
  );
  return persisted;
}

export function invalidatePdfJobsForUser(
  jobs: Map<string, PdfExportJob>,
  userId: string,
): number {
  if (jobs === pdfJobs) void pdfJobRepository.invalidate(undefined, userId)
    .catch(() => console.error("[pdf] Could not persist account invalidation"));
  return removePdfJobs(jobs, (job) => job.userId === userId);
}

export type PdfJobDownloadResult =
  | { kind: "not_found" }
  | { kind: "not_ready" }
  | { kind: "failed"; failure: PdfExportFailure }
  | { kind: "ready"; buffer?: Buffer; objectPath?: string; filename: string };

export function safePdfFailureForError(error: unknown): PdfExportFailure {
  if (error instanceof PdfOutputError) return getPdfExportFailure(error.code);
  if (error instanceof PdfExportBusyError) {
    return getPdfExportFailure(PDF_EXPORT_FAILURE_CODES.PDF_EXPORT_BUSY);
  }
  if (error instanceof PdfPhotoError) {
    return getPdfExportFailure(PDF_EXPORT_FAILURE_CODES.PHOTO_UNAVAILABLE, error.photoId);
  }
  return getPdfExportFailure(PDF_EXPORT_FAILURE_CODES.PDF_EXPORT_FAILED);
}

export async function resolvePdfJobDownload(
  jobs: Map<string, PdfExportJob>,
  jobId: string,
  routeSessionId: number,
  userId: string,
  accessChecker: (sessionId: number, userId: string) => Promise<unknown | null>,
): Promise<PdfJobDownloadResult> {
  const job = jobs.get(jobId);
  const access = job && await getCurrentPdfJobAccess(
    job,
    routeSessionId,
    userId,
    accessChecker,
  );
  if (job && jobs.get(jobId) !== job) return { kind: "not_found" };
  if (!access) {
    if (job?.userId === userId && job.sessionId === routeSessionId) {
      removePdfJobs(
        jobs,
        (candidate) => candidate.sessionId === routeSessionId && candidate.userId === userId,
      );
    }
    return { kind: "not_found" };
  }
  if (!job.complete) return { kind: "not_ready" };
  if (job.failure) {
    return { kind: "failed", failure: job.failure };
  }
  if (!job.buffer && !job.objectPath) {
    return { kind: "failed", failure: getPdfExportFailure(undefined) };
  }
  return {
    kind: "ready",
    buffer: job.buffer,
    ...(job.objectPath ? { objectPath: job.objectPath } : {}),
    filename: job.filename || "export.pdf",
  };
}

let pdfCleanupRunning = false;

export function runPdfExportCleanup(extraCleanup?: () => Promise<unknown>): void {
  pdfJobs.expire();
  if (pdfCleanupRunning) return;
  pdfCleanupRunning = true;
  const cleanup: Promise<unknown>[] = [
    pdfJobRepository.cleanup().catch(() => console.error("[pdf] Cleanup pass unavailable")),
  ];
  if (extraCleanup) cleanup.push(extraCleanup().catch(() => {
    console.error("[scanner-apply] Cleanup pass unavailable");
  }));
  void Promise.all(cleanup).finally(() => { pdfCleanupRunning = false; });
}
