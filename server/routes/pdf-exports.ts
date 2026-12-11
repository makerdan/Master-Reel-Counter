import { randomUUID } from "node:crypto";
import type { Express, Response as ExpressResponse } from "express";
import { pdfJobRepository } from "../lib/pdfJobRepository";
import { pdfOutputStorage } from "../lib/pdfOutput";
import {
  getPdfExportFailure,
  PDF_EXPORT_FAILURE_CODES,
} from "../../shared/pdf-export-errors";
import {
  getCurrentPdfJobAccess,
  getTesterOwner,
  isAuthenticated,
  resolveUserId,
  verifySessionAccess,
} from "./context";
import { resourceRateLimiter } from "./rate-limiters";
import {
  invalidatePdfJobs,
  loadPdfJob,
  pdfJobOptions,
  pdfJobs,
  resolvePdfJobDownload,
} from "./pdf-jobs";
import type { AuthenticatedRequest } from "./request-types";

export type PrivateInventoryReader = (objectPath: string) => Promise<Buffer | null>;

type PdfReportGenerator = (
  req: any,
  res: ExpressResponse,
  layout: "standard" | "exploded",
  readPrivateInventoryFile: PrivateInventoryReader,
) => Promise<unknown>;

export function registerPdfExportRoutes(
  app: Express,
  {
    generatePdfReport,
    readPrivateInventoryFile,
  }: {
    generatePdfReport: PdfReportGenerator;
    readPrivateInventoryFile: PrivateInventoryReader;
  },
): void {
  // Every instance hydrates authorization/progress from durable state.
  app.use("/api/sessions/:id/export/pdf", async (req: any, res, next) => {
    try {
      const candidate = typeof req.query.jobId === "string" ? req.query.jobId
        : /^\/(?:progress\/|download\/)?([^/]+)$/.exec(req.path)?.[1];
      if (candidate && /^[a-f0-9-]{36}$/.test(candidate)) await loadPdfJob(candidate);
      next();
    } catch { res.status(503).json({ failure: getPdfExportFailure("PDF_EXPORT_STORAGE") }); }
  });

  // POST /api/sessions/:id/export/pdf/exploded/start — create a linked-photo PDF job.
  app.post("/api/sessions/:id/export/pdf/exploded/start", isAuthenticated, resourceRateLimiter, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const sessionId = parseInt(req.params.id);
      const access = await verifySessionAccess(sessionId, userId, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      const jobId = randomUUID();
      if (!await pdfJobRepository.create(jobId, userId, sessionId, {
        ...pdfJobOptions(req), layout: "exploded",
      })) {
        res.setHeader("Retry-After", "5");
        return res.status(503).json({ failure: getPdfExportFailure("PDF_EXPORT_BUSY") });
      }
      const admitted = pdfJobs.restore(jobId, {
        id: jobId,
        done: 0,
        total: 0,
        complete: false,
        createdAt: Date.now(),
        userId,
        sessionId,
        layout: "exploded",
      });
      if (!admitted) {
        await pdfJobRepository.cancel(jobId);
        res.setHeader("Retry-After", "5");
        return res.status(503).json({ failure: getPdfExportFailure(PDF_EXPORT_FAILURE_CODES.PDF_EXPORT_BUSY) });
      }
      res.json({ jobId });
    } catch {
      res.status(500).json({ message: "Failed to create exploded photo PDF job" });
    }
  });

  // POST /api/sessions/:id/export/pdf/start — create a background PDF job, returns {jobId}
  app.post("/api/sessions/:id/export/pdf/start", isAuthenticated, resourceRateLimiter, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const access = await verifySessionAccess(parseInt(req.params.id), userId, getTesterOwner(req as AuthenticatedRequest));
      if (!access) return res.status(404).json({ message: "Session not found" });
      const jobId = randomUUID();
      const sessionId = parseInt(req.params.id);
      if (!await pdfJobRepository.create(jobId, userId, sessionId, {
        ...pdfJobOptions(req),
      })) {
        res.setHeader("Retry-After", "5");
        return res.status(503).json({ failure: getPdfExportFailure("PDF_EXPORT_BUSY") });
      }
      if (!pdfJobs.restore(jobId, { id: jobId, done: 0, total: 0, complete: false, createdAt: Date.now(), userId, sessionId })) {
        await pdfJobRepository.cancel(jobId);
        res.setHeader("Retry-After", "5");
        return res.status(503).json({ failure: getPdfExportFailure(PDF_EXPORT_FAILURE_CODES.PDF_EXPORT_BUSY) });
      }
      res.json({ jobId });
    } catch {
      res.status(500).json({ message: "Failed to create PDF job" });
    }
  });

  // Ownership and current session access are both required; never disclose foreign jobs.
  app.delete("/api/sessions/:id/export/pdf/:jobId", isAuthenticated, async (req: any, res) => {
    try {
      const userId = resolveUserId(req as AuthenticatedRequest);
      const sessionId = parseInt(req.params.id);
      const job = pdfJobs.get(req.params.jobId);
      const access = job && await getCurrentPdfJobAccess(job, sessionId, userId,
        (id, owner) => verifySessionAccess(id, owner, getTesterOwner(req as AuthenticatedRequest)));
      if (!access || pdfJobs.get(req.params.jobId) !== job) {
        return res.status(404).json({ error: "Job not found" });
      }
      job.controller?.abort();
      job.buffer = undefined;
      await pdfJobRepository.cancel(req.params.jobId);
      pdfJobs.delete(req.params.jobId);
      res.status(204).end();
    } catch {
      res.status(500).json({ message: "Failed to cancel PDF export" });
    }
  });

  // GET /api/sessions/:id/export/pdf/progress/:jobId — poll generation progress
  app.get("/api/sessions/:id/export/pdf/progress/:jobId", isAuthenticated, async (req: any, res) => {
    const userId = resolveUserId(req as AuthenticatedRequest);
    const routeSessionId = parseInt(req.params.id);
    const job = pdfJobs.get(req.params.jobId);
    const access = job && await getCurrentPdfJobAccess(
      job,
      routeSessionId,
      userId,
      (sessionId, candidateUserId) => verifySessionAccess(sessionId, candidateUserId, getTesterOwner(req as AuthenticatedRequest)),
    );
    if (job && pdfJobs.get(req.params.jobId) !== job) return res.status(404).json({ error: "Job not found" });
    if (!access) {
      if (job?.userId === userId && job.sessionId === routeSessionId) {
        invalidatePdfJobs(routeSessionId, userId);
      }
      return res.status(404).json({ error: "Job not found" });
    }
    res.json({
      done: job.done,
      total: job.total,
      complete: job.complete,
      failure: job.failure ?? null,
    });
  });

  // Authenticated, renewable access; PDF bytes never pass through a browser Blob.
  app.get("/api/sessions/:id/export/pdf/download/:jobId", isAuthenticated, async (req: any, res) => {
    const userId = resolveUserId(req as AuthenticatedRequest);
    const routeSessionId = parseInt(req.params.id);
    const result = await resolvePdfJobDownload(
      pdfJobs,
      req.params.jobId,
      routeSessionId,
      userId,
      (sessionId, candidateUserId) => verifySessionAccess(sessionId, candidateUserId, getTesterOwner(req as AuthenticatedRequest)),
    );
    if (result.kind === "not_found") {
      return res.status(404).json({ error: "Job not found" });
    }
    if (result.kind === "not_ready") return res.status(202).json({ message: "Not ready" });
    if (result.kind === "failed") return res.status(500).json({ failure: result.failure });
    if (!result.objectPath) return res.status(500).json({ failure: getPdfExportFailure("PDF_EXPORT_STORAGE") });
    let url: string;
    try { url = await pdfOutputStorage.grant(result.objectPath); }
    catch { return res.status(503).json({ failure: getPdfExportFailure("PDF_EXPORT_STORAGE") }); }
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (req.query.access === "1") return res.json({ url });
    res.redirect(302, url);
  });

  app.get("/api/sessions/:id/export/pdf/exploded", isAuthenticated, resourceRateLimiter, async (req: any, res) => {
    return generatePdfReport(req, res, "exploded", readPrivateInventoryFile);
  });

  app.get("/api/sessions/:id/export/pdf", isAuthenticated, resourceRateLimiter, async (req: any, res) => {
    return generatePdfReport(req, res, "standard", readPrivateInventoryFile);
  });
}
