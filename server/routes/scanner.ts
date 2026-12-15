import type { Express, Response as ExpressResponse } from "express";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

import { storage } from "../storage";
import { canonicalPhysicalObjectKey, objectStorageClient } from "../replit_integrations/object_storage";
import {
  IMAGE_DECODE_MAX_PIXELS,
  IMAGE_DECODE_TIMEOUT_SECONDS,
  IMAGE_UPLOAD_MAX_BYTES,
} from "../lib/imageUpload";
import { authorizeLabelScanPins } from "../lib/labelScanAuthorization";
import {
  acquireLabelScanSlot,
  LabelScanResourceError,
  LABEL_SCAN_LIMITS,
  prepareLabelScan,
  readBoundedScanImage,
} from "../lib/labelScanResources";
import { taskTracker } from "../lib/taskTracker";
import {
  getPoeProvider,
  PoeProviderError,
  selectPoeModel,
} from "../providers/poe";
import {
  deriveAdvisoryLockKeys,
  acquireSharedEncodingLock,
  canEdit,
  checkLocked,
  getEncryptionKey,
  getTesterOwner,
  isAuthenticated,
  logActivity,
  resolveUserId,
  verifySessionAccess,
} from "./context";
import { broadcastToSession } from "./realtime";
import {
  cropAiRateLimiter,
  detectReceivedProtection,
  samplePixelProtection,
} from "./rate-limiters";
import {
  MAX_PINS_PER_CROP_REQUEST,
  resolveStickerScanPins,
  StaleStickerGeometryError,
  StickerNeedsCorrectionError,
} from "./sticker-scan";
import type { AuthenticatedRequest } from "./request-types";
import {
  scannerApplyJobRepository,
  toScannerApplyJobSummary,
} from "../lib/scannerApplyJobRepository";
import { startScannerApplyJobInBackground } from "../lib/scannerApplyRunner";
import {
  createScannerApplyJobSchema,
  SCANNER_APPLY_IDEMPOTENCY_KEY_REGEX,
} from "@shared/scannerApply";
import {
  autoLinkChildPinsForPhoto,
  type AutoLinkSummary,
  type VisionConfirmInput,
} from "../lib/childPinAutoLinker";

import { filterDetectionsByAisleSectionGuardrails } from "@shared/autoPinGuardrails";

import { createChildPinVisionConfirm } from "../lib/childPinVisionConfirm";

import {
  buildHybridAutoPinPrompt,
  detectGreenStickerBlobs,
  MAX_AUTO_PIN_DETECTIONS,
  mergeHybridAutoPinResults,
  parseAutoPinConfidenceThreshold,
  prepareOrientedAutoPinImage,
  selectStickerCandidatesForVision,
} from "../lib/hybridAutoPin";

export type ScanResult = {
  pinId: number;
  pinLabel: string;
  rawText: string | null;
  readable: boolean;
};

export const SCAN_RESULTS_PERSISTENCE_ERROR = Object.freeze({
  message: "Label analysis completed, but the results could not be saved. Please retry.",
  code: "scan_results_persistence",
  retryable: true,
});

/**
 * Turn a provider response into persisted scan rows only after checking that it
 * contains one string result for every crop. Keeping this boundary separate
 * makes it impossible for malformed provider output to reach storage and
 * preserves the request order used by the scanner UI.
 */
export function buildScanResultsForPins(
  pins: Array<{ pinId: number; pinLabel: string }>,
  orderedCrops: Array<{ pinId: number }>,
  labels: unknown,
): ScanResult[] {
  if (
    !Array.isArray(labels) ||
    labels.length !== orderedCrops.length ||
    labels.some((label) => typeof label !== "string")
  ) {
    throw new PoeProviderError("validation", "Poe returned invalid structured output.", 502);
  }

  const labelsByPinId = new Map(
    orderedCrops.map((crop, index) => [crop.pinId, labels[index] as string]),
  );
  return pins.map((pin) => {
    const rawText = labelsByPinId.has(pin.pinId)
      ? (labelsByPinId.get(pin.pinId) || null)
      : null;
    return {
      pinId: pin.pinId,
      pinLabel: pin.pinLabel,
      rawText,
      readable: rawText !== null,
    };
  });
}

export function respondWithScanResultsPersistenceFailure(
  res: Pick<ExpressResponse, "status">,
): ReturnType<ExpressResponse["status"]> {
  return res.status(503).json(SCAN_RESULTS_PERSISTENCE_ERROR);
}

export type ScannerRouteContext = {
  uploadsDir: string;
  bucketName: string;
  toStorageObjectName: (key: string) => string;
};

export function registerScannerRoutes(app: Express, context: ScannerRouteContext): void {
  const { uploadsDir: UPLOADS_DIR, bucketName: BUCKET_NAME, toStorageObjectName } = context;
  const labelResultsCache = new Map<number, {
    results: Array<{ pinId: number; pinLabel: string; rawText: string | null; readable: boolean }>;
  }>();

  async function loadPhotoBuffer(photoKey: string, maxBytes?: number): Promise<Buffer> {
    const physicalPhotoKey = canonicalPhysicalObjectKey(photoKey);
    const photoFilename = physicalPhotoKey.startsWith("/uploads/")
      ? physicalPhotoKey.slice("/uploads/".length)
      : physicalPhotoKey.replace(/^\/+/, "");
    const skipGcsInIsolatedBrowserTest =
      process.env.NODE_ENV !== "production" &&
      process.env.BROWSER_TEST_ISOLATED === "1" &&
      process.env.BROWSER_TEST_LOCAL_IMAGE_STORAGE === "1";
    if (!skipGcsInIsolatedBrowserTest) {
      try {
        const gcsFile = objectStorageClient.bucket(BUCKET_NAME).file(toStorageObjectName(photoKey));
        const [existsInGcs] = await Promise.race([
          gcsFile.exists(),
          new Promise<[boolean]>(resolve => setTimeout(() => {
            console.warn("[GCS] exists() timed out for photo key %s — treating as not found", photoKey);
            resolve([false]);
          }, 5000)),
        ]);
        if (existsInGcs) {
          if (maxBytes !== undefined) {
            return await readBoundedScanImage(gcsFile.createReadStream(), maxBytes);
          }
          const [downloaded] = await gcsFile.download();
          return downloaded;
        }
      } catch (error) {
        if (error instanceof LabelScanResourceError) throw error;
      }
    }
    if (maxBytes !== undefined) {
      return readBoundedScanImage(createReadStream(path.join(UPLOADS_DIR, photoFilename)), maxBytes);
    }
    return fs.readFile(path.join(UPLOADS_DIR, photoFilename));
  }

  async function preparePinComparisonCrops(
    sessionId: number,
    input: VisionConfirmInput,
  ): Promise<[string, string] | null> {
    // Only server-owned positions/geometry and the real parent relationship may
    // select images. Never trust client crop geometry for the parent candidate.
    const [child, parent] = await Promise.all([
      storage.getPin(input.childPin.id),
      storage.getPin(input.parentPin.id),
    ]);
    if (!child || !parent || child.photoId !== input.childPin.photoId ||
        parent.photoId !== input.parentPin.photoId) return null;
    const [childPhoto, parentPhoto] = await Promise.all([
      storage.getPhoto(child.photoId), storage.getPhoto(parent.photoId),
    ]);
    if (!childPhoto || !parentPhoto || childPhoto.sessionId !== sessionId ||
        parentPhoto.sessionId !== sessionId || !childPhoto.isDetailShot ||
        childPhoto.parentPhotoId !== parentPhoto.id || parentPhoto.isDetailShot ||
        parentPhoto.parentPhotoId != null || child.parentPinId != null || parent.parentPinId != null) return null;
    const pins = await resolveStickerScanPins([child, parent].map((pin) => ({
      pinId: pin.id, photoId: pin.photoId,
      x: pin.xPercent, y: pin.yPercent, zoomLevel: 0.15,
    })), undefined, sessionId);
    await authorizeLabelScanPins(sessionId, pins, (id) => storage.getPin(id), (id) => storage.getPhoto(id));
    const prepared = await prepareLabelScan(sessionId, pins, (id) => storage.getPhoto(id), loadPhotoBuffer);
    const childCrop = prepared.crops.find((crop) => crop.pinId === child.id);
    const parentCrop = prepared.crops.find((crop) => crop.pinId === parent.id);
    return childCrop && parentCrop ? [childCrop.base64, parentCrop.base64] : null;
  }

  app.post("/api/photos/:photoId/analyze-labels", isAuthenticated, cropAiRateLimiter, async (req: any, res) => {
    taskTracker.increment();
    let _sid: number | null = null;
    let releaseScan: (() => void) | undefined;
    try {
      const photoId = parseInt(req.params.photoId);
      const photo = await storage.getPhoto(photoId);
      if (!photo) return res.status(404).json({ message: "Photo not found" });
      const access = await verifySessionAccess(
        photo.sessionId,
        (req as AuthenticatedRequest).user.claims.sub,
        getTesterOwner(req as AuthenticatedRequest),
      );
      if (!access) return res.status(404).json({ message: "Photo not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to analyze labels" });
      _sid = photo.sessionId;
      taskTracker.startSession(_sid, "scan");

      const { pins: pinData } = (req.body ?? {}) as any;
      if (!Array.isArray(pinData) || pinData.length === 0) {
        return res.status(400).json({ message: "pins array is required" });
      }
      if (pinData.length > MAX_PINS_PER_CROP_REQUEST) {
        return res.status(400).json({ message: `Too many pins: maximum ${MAX_PINS_PER_CROP_REQUEST} per request.` });
      }

      const scanPins = await resolveStickerScanPins(pinData, photoId, photo.sessionId);
      if (scanPins.some((pin: any) => pin.sourceRect)) {
        const lockMsg = checkLocked(access.session, access.role);
        if (lockMsg) return res.status(403).json({ message: lockMsg });
      }
      await authorizeLabelScanPins(
        photo.sessionId,
        scanPins,
        (id) => storage.getPin(id),
        (id) => storage.getPhoto(id),
      );
      releaseScan = acquireLabelScanSlot();
      const prepared = await prepareLabelScan(
        photo.sessionId,
        scanPins,
        async () => photo,
        loadPhotoBuffer,
      );

      const { scanModelId } = await storage.getAiModelSettings();
      selectPoeModel("vision-json", "label-scan", scanModelId);

      const MAX_BATCH = 20;
      const allResults: Array<{ pinId: number; pinLabel: string; rawText: string | null; readable: boolean }> = [];
      const anyTruncated = prepared.truncated;
      const totalSkipped = prepared.skippedCount;

      for (let i = 0; i < pinData.length; i += MAX_BATCH) {
        const batch = pinData.slice(i, i + MAX_BATCH);
        try {
          const crops = batch
            .map((pin: any) => prepared.crops.find((crop) => crop.pinId === pin.pinId)!)
            .filter(Boolean);

          const imageMessages = crops.map((crop) => ({
            type: "image_url" as const,
            image_url: { url: `data:image/jpeg;base64,${crop.base64}`, detail: "high" as const },
          }));

          const response = await getPoeProvider().completeVision({
            messages: [
              {
                role: "user",
                content: [
                  {
                    type: "text",
                    text: `Read the text on each of these ${crops.length} wire reel label images. Respond with ONLY raw JSON matching {"labels":[...]} with exactly ${crops.length} strings in the same order. Do not include markdown code fences, prose, or extra text. Use an empty string when a label is unreadable.`,
                  },
                  ...imageMessages,
                ],
              },
            ],
            expectedLabels: crops.length,
            useCase: "label-scan",
            modelId: scanModelId,
            maxTokens: 2000,
            userId: (req as AuthenticatedRequest).user?.claims?.sub ?? null,
          });
          allResults.push(...buildScanResultsForPins(
            batch.map((pin, index) => ({
              pinId: pin.pinId,
              pinLabel: pin.pinLabel || `P${String(index + i + 1).padStart(3, "0")}`,
            })),
            crops,
            response.labels,
          ));
        } catch (subErr) {
          if (subErr instanceof PoeProviderError) throw subErr;
          for (let j = 0; j < batch.length; j++) {
            allResults.push({
              pinId: batch[j].pinId,
              pinLabel: batch[j].pinLabel || `P${String(j + i + 1).padStart(3, "0")}`,
              rawText: null,
              readable: false,
            });
          }
        }
      }

      const resultsWithGeometry = allResults.map((result) => ({
        ...result,
        geometryRevision: scanPins.find((pin: any) => pin.pinId === result.pinId)?.geometryRevision ?? null,
      }));
      const cacheEntry = { results: resultsWithGeometry };

      try {
        const scanResultRows = resultsWithGeometry.map((r) => ({
          sessionId: photo.sessionId,
          photoId,
          pinId: r.pinId,
          pinLabel: r.pinLabel,
          rawText: r.rawText,
          readable: r.readable,
          scannedBy: (req as AuthenticatedRequest).user?.claims?.sub || null,
          geometryRevision: r.geometryRevision,
        }));
        await storage.upsertScanResults(scanResultRows);
        labelResultsCache.set(photoId, cacheEntry);
        broadcastToSession(photo.sessionId, { type: "sync", entity: "scan_results", sessionId: photo.sessionId });
      } catch (e) {
        if (e instanceof Error && e.message === "Sticker region changed while scan was running") {
          return res.status(409).json({ message: "Sticker region changed during analysis. The old result was not saved." });
        }
        console.error("[analyze-labels] Failed to persist scan results:", e);
        return respondWithScanResultsPersistenceFailure(res);
      }

      let autoLinkSummary: AutoLinkSummary | undefined;
      if (photo.isDetailShot && photo.parentPhotoId != null && !checkLocked(access.session, access.role)) {
        try {
          const actorUserId = resolveUserId(req as AuthenticatedRequest);
          const actorUsername = (req as AuthenticatedRequest).user?.claims?.first_name
            || (req as AuthenticatedRequest).user?.claims?.email
            || actorUserId;
          const summary = await autoLinkChildPinsForPhoto({
            sessionId: photo.sessionId,
            childPhotoId: photoId,
            actor: { userId: actorUserId, username: actorUsername },
            targetChildPinIds: resultsWithGeometry.map((r) => r.pinId),
            requireSettingEnabled: true,
            visionConfirm: createChildPinVisionConfirm({
              modelId: scanModelId,
              useCase: "label-scan",
              userId: actorUserId,
              prepareCrops: (input) => preparePinComparisonCrops(photo.sessionId, input),
            }),
          });
          if (summary.enabled) {
            autoLinkSummary = summary;
          }
        } catch (autoLinkError) {
          console.error("[analyze-labels] Auto-link child pins failed:", autoLinkError);
        }
      }

      res.json({
        ...cacheEntry,
        truncated: anyTruncated,
        truncatedCount: totalSkipped,
        ...(autoLinkSummary ? { autoLinkSummary } : {}),
      });
    } catch (error) {
      if (error instanceof StaleStickerGeometryError) return res.status(409).json({ message: error.message });
      if (error instanceof StickerNeedsCorrectionError) return res.status(422).json({ message: error.message });
      if (error instanceof Error && /Sticker geometry|Sticker bounds/.test(error.message)) {
        return res.status(400).json({ message: error.message });
      }
      if (error instanceof LabelScanResourceError) {
        if (error.statusCode === 429) res.setHeader("Retry-After", "5");
        return res.status(error.statusCode).json({ message: error.message });
      }
      if (error instanceof PoeProviderError) {
        console.error("[analyze-labels] Poe provider error:", error.code);
        return res.status(error.statusCode).json({ message: "Label analysis is temporarily unavailable", code: error.code });
      }
      console.error("Error analyzing labels:", error instanceof Error ? error.message : "unknown error");
      res.status(500).json({ message: "Failed to analyze labels" });
    } finally {
      releaseScan?.();
      taskTracker.decrement();
      if (_sid !== null) taskTracker.endSession(_sid, "scan");
    }
  });

  app.post("/api/sessions/:sessionId/analyze-labels", isAuthenticated, cropAiRateLimiter, async (req: any, res) => {
    const _sid = parseInt(req.params.sessionId);
    taskTracker.increment();
    let releaseScan: (() => void) | undefined;
    try {
      const sessionId = parseInt(req.params.sessionId);
      const access = await verifySessionAccess(
        sessionId,
        (req as AuthenticatedRequest).user.claims.sub,
        getTesterOwner(req as AuthenticatedRequest),
      );
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "You don't have permission to analyze labels" });
      taskTracker.startSession(_sid, "scan");

      const { pins: pinData } = (req.body ?? {}) as any;
      if (!Array.isArray(pinData) || pinData.length === 0) {
        return res.status(400).json({ message: "pins array is required" });
      }
      if (pinData.length > MAX_PINS_PER_CROP_REQUEST) {
        return res.status(400).json({ message: `Too many pins: maximum ${MAX_PINS_PER_CROP_REQUEST} per request.` });
      }

      const scanPins = await resolveStickerScanPins(pinData, undefined, sessionId);
      if (scanPins.some((pin: any) => pin.sourceRect)) {
        const lockMsg = checkLocked(access.session, access.role);
        if (lockMsg) return res.status(403).json({ message: lockMsg });
      }
      await authorizeLabelScanPins(
        sessionId,
        scanPins,
        (id) => storage.getPin(id),
        (id) => storage.getPhoto(id),
      );
      releaseScan = acquireLabelScanSlot();
      const prepared = await prepareLabelScan(sessionId, scanPins, (id) => storage.getPhoto(id), loadPhotoBuffer);
      const allCropRequests = prepared.requests;

      const { scanModelId } = await storage.getAiModelSettings();
      selectPoeModel("vision-json", "session-scan", scanModelId);

      const MAX_BATCH = 20;
      const allResults: Array<{ pinId: number; pinLabel: string; rawText: string | null; readable: boolean }> = [];
      const totalBatches = Math.ceil(allCropRequests.length / MAX_BATCH);
      const anyTruncated = prepared.truncated;
      const totalSkipped = prepared.skippedCount;

      for (let i = 0; i < allCropRequests.length; i += MAX_BATCH) {
        const batch = allCropRequests.slice(i, i + MAX_BATCH);
        try {
          const cropOrder = batch.map((b) => b.pinId);
          const orderedCrops = cropOrder
            .map((pid) => prepared.crops.find((c) => c.pinId === pid)!)
            .filter(Boolean);

          const imageMessages = orderedCrops.map((crop) => ({
            type: "image_url" as const,
            image_url: { url: `data:image/jpeg;base64,${crop.base64}`, detail: "high" as const },
          }));

          const response = await getPoeProvider().completeVision({
            messages: [{
              role: "user",
              content: [
                {
                  type: "text",
                  text: `Read the text on each of these ${orderedCrops.length} wire reel label images. Respond with ONLY raw JSON matching {"labels":[...]} with exactly ${orderedCrops.length} strings in the same order. Do not include markdown code fences, prose, or extra text. Use an empty string when a label is unreadable.`,
                },
                ...imageMessages,
              ],
            }],
            expectedLabels: orderedCrops.length,
            useCase: "session-scan",
            modelId: scanModelId,
            maxTokens: 2000,
            userId: (req as AuthenticatedRequest).user?.claims?.sub ?? null,
          });
          allResults.push(...buildScanResultsForPins(
            batch.map((pin) => ({ pinId: pin.pinId, pinLabel: pin.pinLabel })),
            orderedCrops,
            response.labels,
          ));
        } catch (subErr) {
          if (subErr instanceof PoeProviderError) throw subErr;
          for (let j = 0; j < batch.length; j++) {
            allResults.push({
              pinId: batch[j].pinId,
              pinLabel: batch[j].pinLabel,
              rawText: null,
              readable: false,
            });
          }
        }

        const batchIndex = Math.floor(i / MAX_BATCH) + 1;
        broadcastToSession(sessionId, { type: "label_progress", sessionId, done: batchIndex, total: totalBatches });
      }

      const resultsWithGeometry = allResults.map((result) => ({
        ...result,
        geometryRevision: allCropRequests.find((pin) => pin.pinId === result.pinId)?.geometryRevision ?? null,
      }));
      try {
        const scanResultRows = resultsWithGeometry.map((r) => {
          const pinEntry = allCropRequests.find((p) => p.pinId === r.pinId)!;
          return {
            sessionId,
            photoId: pinEntry.photoId,
            pinId: r.pinId,
            pinLabel: r.pinLabel,
            rawText: r.rawText,
            readable: r.readable,
            scannedBy: (req as AuthenticatedRequest).user?.claims?.sub || null,
            geometryRevision: r.geometryRevision,
          };
        });
        await storage.upsertScanResults(scanResultRows);
        broadcastToSession(sessionId, { type: "sync", entity: "scan_results", sessionId });
      } catch (e) {
        if (e instanceof Error && e.message === "Sticker region changed while scan was running") {
          return res.status(409).json({ message: "Sticker region changed during analysis. The old result was not saved." });
        }
        console.error("[session-analyze-labels] Failed to persist scan results:", e);
        return respondWithScanResultsPersistenceFailure(res);
      }

      let autoLinkSummary: AutoLinkSummary | undefined;
      if (!checkLocked(access.session, access.role)) {
        try {
          const actorUserId = resolveUserId(req as AuthenticatedRequest);
          const actorSettings = await storage.getUserSettings(actorUserId);
          if (actorSettings?.autoLinkChildPins) {
            const actorUsername = (req as AuthenticatedRequest).user?.claims?.first_name
              || (req as AuthenticatedRequest).user?.claims?.email
              || actorUserId;
            const pinIdsByPhoto = new Map<number, number[]>();
            for (const entry of allCropRequests) {
              if (!pinIdsByPhoto.has(entry.photoId)) pinIdsByPhoto.set(entry.photoId, []);
              pinIdsByPhoto.get(entry.photoId)!.push(entry.pinId);
            }
            const combinedLinked: AutoLinkSummary["linked"] = [];
            const combinedSkipped: AutoLinkSummary["skipped"] = [];
            const visionConfirm = createChildPinVisionConfirm({
              modelId: scanModelId,
              useCase: "session-scan",
              userId: actorUserId,
              prepareCrops: (input) => preparePinComparisonCrops(sessionId, input),
            });
            for (const [pid, targetPinIds] of pinIdsByPhoto.entries()) {
              const childSummary = await autoLinkChildPinsForPhoto({
                sessionId,
                childPhotoId: pid,
                actor: { userId: actorUserId, username: actorUsername },
                targetChildPinIds: targetPinIds,
                requireSettingEnabled: false,
                visionConfirm,
              });
              combinedLinked.push(...childSummary.linked);
              combinedSkipped.push(...childSummary.skipped);
            }
            if (combinedLinked.length > 0 || combinedSkipped.length > 0) {
              autoLinkSummary = {
                enabled: true,
                linkedCount: combinedLinked.length,
                skippedCount: combinedSkipped.length,
                linked: combinedLinked,
                skipped: combinedSkipped,
              };
            }
          }
        } catch (autoLinkError) {
          console.error("[session-analyze-labels] Auto-link child pins failed:", autoLinkError);
        }
      }

      res.json({
        results: resultsWithGeometry,
        totalBatches,
        truncated: anyTruncated,
        truncatedCount: totalSkipped,
        ...(autoLinkSummary ? { autoLinkSummary } : {}),
      });
    } catch (error) {
      if (error instanceof StaleStickerGeometryError) return res.status(409).json({ message: error.message });
      if (error instanceof StickerNeedsCorrectionError) return res.status(422).json({ message: error.message });
      if (error instanceof Error && /Sticker geometry|Sticker bounds/.test(error.message)) {
        return res.status(400).json({ message: error.message });
      }
      if (error instanceof LabelScanResourceError) {
        if (error.statusCode === 429) res.setHeader("Retry-After", "5");
        return res.status(error.statusCode).json({ message: error.message });
      }
      if (error instanceof PoeProviderError) {
        console.error("[session-analyze-labels] Poe provider error:", error.code);
        return res.status(error.statusCode).json({ message: "Label analysis is temporarily unavailable", code: error.code });
      }
      console.error("Error analyzing session labels:", error instanceof Error ? error.message : "unknown error");
      res.status(500).json({ message: "Failed to analyze labels" });
    } finally {
      releaseScan?.();
      taskTracker.decrement();
      taskTracker.endSession(_sid, "scan");
    }
  });

  app.post("/api/photos/:photoId/sample-pixel", isAuthenticated, samplePixelProtection.limiter, samplePixelProtection.wrap(async (req: any, res) => {
    try {
      const photoId = parseInt(req.params.photoId);
      const photo = await storage.getPhoto(photoId);
      if (!photo) return res.status(404).json({ message: "Photo not found" });
      const access = await verifySessionAccess(
        photo.sessionId,
        (req as AuthenticatedRequest).user.claims.sub,
        getTesterOwner(req as AuthenticatedRequest),
      );
      if (!access) return res.status(404).json({ message: "Photo not found" });

      const { xPercent, yPercent } = (req.body ?? {}) as any;
      if (typeof xPercent !== "number" || typeof yPercent !== "number") {
        return res.status(400).json({ message: "xPercent and yPercent required" });
      }

      // Match OCR's input bounds before native decoding. The pixel cap also
      // bounds the raw output; concurrency protection bounds simultaneous work.
      const photoBuffer = await loadPhotoBuffer(photo.objectStorageKey, LABEL_SCAN_LIMITS.inputBytes);
      let pipeline = sharp(photoBuffer, { limitInputPixels: LABEL_SCAN_LIMITS.photoPixels }).rotate();
      const manualRotation = (photo.rotation ?? 0) % 360;
      if (manualRotation !== 0) pipeline = pipeline.rotate(manualRotation);

      const { data, info } = await pipeline.timeout({ seconds: 10 }).raw().toBuffer({ resolveWithObject: true });
      const { width, height, channels } = info;

      const px = Math.round((xPercent / 100) * (width - 1));
      const py = Math.round((yPercent / 100) * (height - 1));
      const idx = (py * width + px) * channels;
      const r = data[idx];
      const g = data[idx + 1];
      const b = data[idx + 2];

      // Also sample a 5x5 area around the click for a better average
      const samples: { r: number; g: number; b: number }[] = [];
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const sx = Math.max(0, Math.min(width - 1, px + dx));
          const sy = Math.max(0, Math.min(height - 1, py + dy));
          const si = (sy * width + sx) * channels;
          samples.push({ r: data[si], g: data[si + 1], b: data[si + 2] });
        }
      }
      const avg = {
        r: Math.round(samples.reduce((s, p) => s + p.r, 0) / samples.length),
        g: Math.round(samples.reduce((s, p) => s + p.g, 0) / samples.length),
        b: Math.round(samples.reduce((s, p) => s + p.b, 0) / samples.length),
      };

      console.log(`[sample-pixel] (${xPercent.toFixed(1)}%, ${yPercent.toFixed(1)}%) → exact rgb(${r},${g},${b}) | 5x5 avg rgb(${avg.r},${avg.g},${avg.b})`);
      res.json({ exact: { r, g, b }, avg, width, height, px, py });
    } catch (error) {
      if (error instanceof LabelScanResourceError) {
        return res.status(error.statusCode).json({ message: "Photo is too large or unavailable for pixel sampling." });
      }
      if (error instanceof Error && /pixel limit/i.test(error.message)) {
        return res.status(413).json({ message: "Photo exceeds the 20 million pixel sampling limit." });
      }
      console.error("Error sampling pixel:", error);
      res.status(500).json({ message: "Failed to sample pixel" });
    }
  }));

  app.post("/api/photos/:photoId/detect-received", isAuthenticated, detectReceivedProtection.limiter, detectReceivedProtection.wrap(async (req: any, res) => {
    try {
      const photoId = parseInt(req.params.photoId);
      const photo = await storage.getPhoto(photoId);
      if (!photo) return res.status(404).json({ message: "Photo not found" });
      const access = await verifySessionAccess(
        photo.sessionId,
        (req as AuthenticatedRequest).user.claims.sub,
        getTesterOwner(req as AuthenticatedRequest),
      );
      if (!access) return res.status(404).json({ message: "Photo not found" });

      const photoBuffer = await loadPhotoBuffer(photo.objectStorageKey, IMAGE_UPLOAD_MAX_BYTES);

      let pipeline = sharp(photoBuffer, { limitInputPixels: IMAGE_DECODE_MAX_PIXELS }).rotate();
      const manualRotation = (photo.rotation ?? 0) % 360;
      const calibrated = req.query.calibrated === "1";
      if (!calibrated && manualRotation !== 0) pipeline = pipeline.rotate(manualRotation);
      pipeline = pipeline.resize(1200, 1200, { fit: "inside", withoutEnlargement: true });

      const { data, info } = await pipeline.timeout({ seconds: IMAGE_DECODE_TIMEOUT_SECONDS }).raw().toBuffer({ resolveWithObject: true });
      const { width, height, channels } = info;
      const rawMetadata = await sharp(photoBuffer, { limitInputPixels: IMAGE_DECODE_MAX_PIXELS }).metadata();
      const isExifQuarterTurn = rawMetadata.orientation != null && rawMetadata.orientation >= 5 && rawMetadata.orientation <= 8;
      const sourceWidth = isExifQuarterTurn ? rawMetadata.height! : rawMetadata.width!;
      const sourceHeight = isExifQuarterTurn ? rawMetadata.width! : rawMetadata.height!;

      // --- HSV green detection on raw pixels (hue ~90–160°, sat >40%, val >25%) ---
      const totalPixels = width * height;
      const greenMask = new Uint8Array(totalPixels);
      for (let i = 0; i < totalPixels; i++) {
        const rf = data[i * channels] / 255;
        const gf = data[i * channels + 1] / 255;
        const bf = data[i * channels + 2] / 255;
        const cmax = Math.max(rf, gf, bf);
        const cmin = Math.min(rf, gf, bf);
        const delta = cmax - cmin;

        const val = cmax;
        const sat = cmax === 0 ? 0 : delta / cmax;

        if (val < 0.25 || sat < 0.40) continue;

        let hue = 0;
        if (delta === 0) continue;
        if (cmax === rf) {
          hue = 60 * (((gf - bf) / delta) % 6);
          if (hue < 0) hue += 360;
        } else if (cmax === gf) {
          hue = 60 * ((bf - rf) / delta + 2);
        } else {
          hue = 60 * ((rf - gf) / delta + 4);
        }

        if (hue >= 90 && hue <= 160) {
          greenMask[i] = 1;
        }
      }

      const CELL = 20;
      const gridW = Math.ceil(width / CELL);
      const gridH = Math.ceil(height / CELL);
      const greenCells = new Uint8Array(gridW * gridH);

      for (let cy = 0; cy < gridH; cy++) {
        for (let cx = 0; cx < gridW; cx++) {
          let greenCount = 0, totalCount = 0;
          const px0 = cx * CELL, px1 = Math.min((cx + 1) * CELL, width);
          const py0 = cy * CELL, py1 = Math.min((cy + 1) * CELL, height);
          for (let py = py0; py < py1; py++) {
            for (let px = px0; px < px1; px++) {
              greenCount += greenMask[py * width + px];
              totalCount++;
            }
          }
          if (totalCount > 0 && greenCount / totalCount > 0.08) {
            greenCells[cy * gridW + cx] = 1;
          }
        }
      }

      const visited = new Uint8Array(gridW * gridH);
      const blobs: Array<{
        count: number; sumX: number; sumY: number; minX: number; maxX: number; minY: number; maxY: number;
        minPixelX: number; maxPixelX: number; minPixelY: number; maxPixelY: number;
      }> = [];

      for (let cy = 0; cy < gridH; cy++) {
        for (let cx = 0; cx < gridW; cx++) {
          const idx = cy * gridW + cx;
          if (!greenCells[idx] || visited[idx]) continue;
          const queue: number[] = [idx];
          visited[idx] = 1;
          let count = 0, sumX = 0, sumY = 0;
          let minX = cx, maxX = cx, minY = cy, maxY = cy;
          let minPixelX = width, maxPixelX = -1, minPixelY = height, maxPixelY = -1;
          while (queue.length > 0) {
            const cur = queue.shift()!;
            count++;
            const curX = cur % gridW;
            const curY = Math.floor(cur / gridW);
            sumX += curX;
            sumY += curY;
            if (curX < minX) minX = curX;
            if (curX > maxX) maxX = curX;
            if (curY < minY) minY = curY;
            if (curY > maxY) maxY = curY;
            for (let py = curY * CELL; py < Math.min((curY + 1) * CELL, height); py++) {
              for (let px = curX * CELL; px < Math.min((curX + 1) * CELL, width); px++) {
                if (!greenMask[py * width + px]) continue;
                minPixelX = Math.min(minPixelX, px);
                maxPixelX = Math.max(maxPixelX, px);
                minPixelY = Math.min(minPixelY, py);
                maxPixelY = Math.max(maxPixelY, py);
              }
            }
            const neighbors = [
              curY > 0 ? (curY - 1) * gridW + curX : -1,
              curY < gridH - 1 ? (curY + 1) * gridW + curX : -1,
              curX > 0 ? curY * gridW + (curX - 1) : -1,
              curX < gridW - 1 ? curY * gridW + (curX + 1) : -1,
            ];
            for (const n of neighbors) {
              if (n >= 0 && greenCells[n] && !visited[n]) {
                visited[n] = 1;
                queue.push(n);
              }
            }
          }
          blobs.push({ count, sumX, sumY, minX, maxX, minY, maxY, minPixelX, maxPixelX, minPixelY, maxPixelY });
        }
      }

      // Known label: 3"x5". Accept aspect ratios 0.4–4.5 to cover portrait,
      // landscape, and perspective distortion. Reject obvious false positives.
      const MIN_ASPECT = 0.4;
      const MAX_ASPECT = 4.5;

      const orderedCandidates = blobs
        .filter(b => {
          if (b.count < 1 || b.maxPixelX < b.minPixelX || b.maxPixelY < b.minPixelY) return false;
          const blobW = b.maxPixelX - b.minPixelX + 1;
          const blobH = b.maxPixelY - b.minPixelY + 1;
          const aspect = blobW / blobH;
          return aspect >= MIN_ASPECT && aspect <= MAX_ASPECT;
        })
        .sort((a, b) => b.count - a.count);
      const MAX_DETECTIONS = 500;
      const detectionScaleX = sourceWidth / width;
      const detectionScaleY = sourceHeight / height;
      const mappedCandidates = orderedCandidates.map(b => ({
        xPercent: ((b.minPixelX + b.maxPixelX + 1) / 2) / width * 100,
        yPercent: ((b.minPixelY + b.maxPixelY + 1) / 2) / height * 100,
        x1Percent: b.minPixelX / width * 100,
        y1Percent: b.minPixelY / height * 100,
        x2Percent: (b.maxPixelX + 1) / width * 100,
        y2Percent: (b.maxPixelY + 1) / height * 100,
        leftPx: b.minPixelX * detectionScaleX,
        topPx: b.minPixelY * detectionScaleY,
        widthPx: (b.maxPixelX + 1 - b.minPixelX) * detectionScaleX,
        heightPx: (b.maxPixelY + 1 - b.minPixelY) * detectionScaleY,
      }));
      const { kept: eligibleCandidates, excludedCount: guardrailExcludedCount } =
        filterDetectionsByAisleSectionGuardrails(photo, mappedCandidates, {
          coordinatesAlreadyRotated: !calibrated,
        });
      const detections = eligibleCandidates.slice(0, MAX_DETECTIONS);

      res.json({
        detections,
        sourceWidth,
        sourceHeight,
        overflowCount: Math.max(0, eligibleCandidates.length - detections.length),
        guardrailExcludedCount,
      });
    } catch (error) {
      if (error instanceof LabelScanResourceError) {
        if (error.statusCode === 429 || error.statusCode === 503) res.setHeader("Retry-After", "5");
        return res.status(error.statusCode).json({ message: "Photo is too large or unavailable for label detection." });
      }
      if (error instanceof Error && /pixel limit/i.test(error.message)) {
        return res.status(413).json({ message: "Photo exceeds the 20 million pixel label detection limit." });
      }
      console.error("Error detecting received labels:", error);
      res.status(500).json({ message: "Failed to detect labels" });
    }
  }));

  app.post("/api/photos/:photoId/auto-pin", isAuthenticated, cropAiRateLimiter, async (req: any, res) => {
    taskTracker.increment();
    let _sid: number | null = null;
    let releaseScan: (() => void) | undefined;
    try {
      const photoId = Number.parseInt(req.params.photoId, 10);
      if (!Number.isInteger(photoId) || photoId <= 0) {
        return res.status(400).json({ message: "Invalid photo ID" });
      }
      const parsedThreshold = parseAutoPinConfidenceThreshold((req.body ?? {}).confidenceThreshold);
      if (!parsedThreshold.ok) {
        return res.status(400).json({ message: parsedThreshold.message });
      }
      const confidenceThreshold = parsedThreshold.value;

      const photo = await storage.getPhoto(photoId);
      if (!photo) return res.status(404).json({ message: "Photo not found" });
      const access = await verifySessionAccess(
        photo.sessionId,
        (req as AuthenticatedRequest).user.claims.sub,
        getTesterOwner(req as AuthenticatedRequest),
      );
      if (!access) return res.status(404).json({ message: "Photo not found" });
      if (!canEdit(access.role)) {
        return res.status(403).json({ message: "You don't have permission to auto-pin photos" });
      }

      _sid = photo.sessionId;
      taskTracker.startSession(_sid, "scan");

      const { scanModelId } = await storage.getAiModelSettings();
      selectPoeModel("vision-json", "auto-pin", scanModelId);

      releaseScan = acquireLabelScanSlot();
      const photoBuffer = await loadPhotoBuffer(photo.objectStorageKey, IMAGE_UPLOAD_MAX_BYTES);

      const { candidates: rawStickerCandidates, sourceWidth, sourceHeight } =
        await detectGreenStickerBlobs(photoBuffer, {
          manualRotation: photo.rotation,
          applyManualRotation: false,
        });

      const {
        candidates: stickerCandidates,
        guardrailExcludedCount,
        overflowCount: stickerOverflowCount,
      } = selectStickerCandidatesForVision(photo, rawStickerCandidates);

      const oriented = await prepareOrientedAutoPinImage(photoBuffer, photo.rotation);
      const prompt = buildHybridAutoPinPrompt(photo, stickerCandidates);

      const provider = getPoeProvider();
      if (!provider.completeVisionAutoPin) {
        throw new PoeProviderError("capability", "Auto-pin vision detection is not available.", 503);
      }

      const visionResponse = await provider.completeVisionAutoPin({
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              {
                type: "image_url",
                image_url: { url: `data:image/jpeg;base64,${oriented.base64}`, detail: "high" },
              },
            ],
          },
        ],
        expectedCandidateIds: stickerCandidates.map((c) => c.candidateId),
        useCase: "auto-pin",
        modelId: scanModelId,
        maxTokens: 2000,
        maxAdditionalReels: MAX_AUTO_PIN_DETECTIONS,
        userId: (req as AuthenticatedRequest).user?.claims?.sub ?? null,
      });

      const merged = mergeHybridAutoPinResults({
        photo,
        sourceWidth,
        sourceHeight,
        stickerCandidates,
        initialGuardrailExcluded: guardrailExcludedCount,
        stickerOverflowCount,
        visionResult: visionResponse.result,
        confidenceThreshold,
        model: visionResponse.model,
      });

      res.json(merged);
    } catch (error) {
      if (error instanceof LabelScanResourceError) {
        if (error.statusCode === 429 || error.statusCode === 503) res.setHeader("Retry-After", "5");
        return res.status(error.statusCode).json({ message: error.message });
      }
      if (error instanceof Error && /pixel limit/i.test(error.message)) {
        return res.status(413).json({ message: "Photo exceeds the 20 million pixel auto-pin limit." });
      }
      if (error instanceof PoeProviderError) {
        console.error("[auto-pin] Poe provider error:", error.code);
        return res.status(error.statusCode).json({
          message: "Auto-pin detection is temporarily unavailable",
          code: error.code,
        });
      }
      console.error("Error running hybrid auto-pin:", error instanceof Error ? error.message : "unknown error");
      res.status(500).json({ message: "Failed to run auto-pin detection" });
    } finally {
      releaseScan?.();
      taskTracker.decrement();
      if (_sid !== null) taskTracker.endSession(_sid, "scan");
    }
  });

  app.get("/api/photos/:photoId/label-cache", isAuthenticated, async (req: any, res) => {
    try {
      const photoId = parseInt(req.params.photoId);
      const photo = await storage.getPhoto(photoId);
      if (!photo) return res.status(404).json({ message: "Photo not found" });
      const access = await verifySessionAccess(
        photo.sessionId,
        (req as AuthenticatedRequest).user.claims.sub,
        getTesterOwner(req as AuthenticatedRequest),
      );
      if (!access) return res.status(404).json({ message: "Photo not found" });

      const cached = labelResultsCache.get(photoId);
      if (cached) return res.json(cached);
      res.json({ results: null });
    } catch {
      res.status(500).json({ message: "Failed to fetch label cache" });
    }
  });

  app.get("/api/sessions/:id/scan-results", isAuthenticated, async (req: any, res) => {
    try {
      const sessionId = parseInt(req.params.id);
      const access = await verifySessionAccess(
        sessionId,
        (req as AuthenticatedRequest).user.claims.sub,
        getTesterOwner(req as AuthenticatedRequest),
      );
      if (!access) return res.status(404).json({ message: "Session not found" });
      const results = await storage.getSessionScanResults(sessionId);
      res.json(results);
    } catch {
      res.status(500).json({ message: "Failed to fetch scan results" });
    }
  });

  app.get("/api/photos/:photoId/scan-results", isAuthenticated, async (req: any, res) => {
    try {
      const photoId = parseInt(req.params.photoId);
      const photo = await storage.getPhoto(photoId);
      if (!photo) return res.status(404).json({ message: "Photo not found" });
      const access = await verifySessionAccess(
        photo.sessionId,
        (req as AuthenticatedRequest).user.claims.sub,
        getTesterOwner(req as AuthenticatedRequest),
      );
      if (!access) return res.status(404).json({ message: "Photo not found" });
      res.json(await storage.getPhotoScanResults(photoId));
    } catch {
      res.status(500).json({ message: "Failed to fetch photo scan results" });
    }
  });

  app.delete("/api/sessions/:id/scan-results", isAuthenticated, async (req: any, res) => {
    try {
      const sessionId = parseInt(req.params.id);
      const access = await verifySessionAccess(
        sessionId,
        (req as AuthenticatedRequest).user.claims.sub,
        getTesterOwner(req as AuthenticatedRequest),
      );
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!canEdit(access.role)) return res.status(403).json({ message: "No permission" });
      const lockMsg = checkLocked(access.session, access.role);
      if (lockMsg) return res.status(403).json({ message: lockMsg });
      await storage.deleteSessionScanResults(sessionId);
      broadcastToSession(sessionId, { type: "sync", entity: "scan_results", sessionId });
      res.json({ success: true });
    } catch {
      res.status(500).json({ message: "Failed to delete scan results" });
    }
  });

  app.post("/api/sessions/:sessionId/scanner-apply-jobs", isAuthenticated, async (req: any, res) => {
    const r = req as AuthenticatedRequest;
    try {
      const sessionId = Number.parseInt(r.params.sessionId as string, 10);
      if (!Number.isSafeInteger(sessionId) || sessionId < 1) {
        return res.status(400).json({ message: "Invalid session ID" });
      }
      const userId = resolveUserId(r);
      const access = await verifySessionAccess(sessionId, userId, getTesterOwner(r));
      if (!access) return res.status(404).json({ message: "Session not found" });
      if (!canEdit(access.role)) {
        return res.status(403).json({ message: "You don't have permission to apply scanner results" });
      }
      const lockMsg = checkLocked(access.session, access.role);
      if (lockMsg) return res.status(403).json({ message: lockMsg });

      const headerKey = r.get("Idempotency-Key");
      if (headerKey !== undefined && !SCANNER_APPLY_IDEMPOTENCY_KEY_REGEX.test(headerKey)) {
        return res.status(400).json({ message: "Invalid Idempotency-Key" });
      }

      const parsed = createScannerApplyJobSchema.safeParse(r.body);
      if (!parsed.success) {
        return res.status(400).json({
          message: "Invalid scanner apply payload",
          errors: parsed.error.flatten().fieldErrors,
        });
      }

      const idempotencyKey = headerKey ?? parsed.data.idempotencyKey ?? null;
      const username = r.user.claims.first_name || r.user.claims.email || userId;
      const { job, created, conflict } = await scannerApplyJobRepository.createOrReuse({
        sessionId: access.session.id,
        userId,
        username,
        idempotencyKey,
        items: parsed.data.items,
        blocked: parsed.data.blocked,
      });

      const summary = toScannerApplyJobSummary(job);
      if (conflict) {
        return res.status(409).json({
          message: "An AI Scan apply job is already running for this session",
          job: summary,
        });
      }

      if (created && job.status === "queued") {
        startScannerApplyJobInBackground(
          {
            job,
            sessionOwnerUserId: access.session.userId,
            actorRole: access.role,
          },
          {
            deriveAdvisoryLockKeys,
            acquireSharedEncodingLock,
            getEncryptionKey,
            broadcastToSession,
            logActivity,
            touchSession: async (sid) => {
              await storage.updateSession(sid, {});
            },
            checkLocked,
          },
        );
      }

      res.status(job.status === "queued" || job.status === "running" ? 202 : 200).json(summary);
    } catch (error) {
      console.error("Error creating scanner apply job:", error);
      res.status(500).json({ message: "Failed to start apply job" });
    }
  });

  app.get("/api/sessions/:sessionId/scanner-apply-jobs/latest", isAuthenticated, async (req: any, res) => {
    const r = req as AuthenticatedRequest;
    try {
      const sessionId = Number.parseInt(r.params.sessionId as string, 10);
      if (!Number.isSafeInteger(sessionId) || sessionId < 1) {
        return res.status(400).json({ message: "Invalid session ID" });
      }
      const userId = resolveUserId(r);
      const access = await verifySessionAccess(sessionId, userId, getTesterOwner(r));
      if (!access) return res.status(404).json({ message: "Session not found" });

      const job = await scannerApplyJobRepository.getLatestForSession(access.session.id);
      if (!job) return res.json(null);
      res.json(toScannerApplyJobSummary(job));
    } catch (error) {
      console.error("Error fetching latest scanner apply job:", error);
      res.status(500).json({ message: "Failed to fetch apply job status" });
    }
  });

  app.get("/api/sessions/:sessionId/scanner-apply-jobs/:jobId", isAuthenticated, async (req: any, res) => {
    const r = req as AuthenticatedRequest;
    try {
      const sessionId = Number.parseInt(r.params.sessionId as string, 10);
      if (!Number.isSafeInteger(sessionId) || sessionId < 1) {
        return res.status(400).json({ message: "Invalid session ID" });
      }
      const userId = resolveUserId(r);
      const access = await verifySessionAccess(sessionId, userId, getTesterOwner(r));
      if (!access) return res.status(404).json({ message: "Session not found" });

      const job = await scannerApplyJobRepository.getById(r.params.jobId as string, access.session.id);
      if (!job) return res.status(404).json({ message: "Apply job not found" });
      res.json(toScannerApplyJobSummary(job));
    } catch (error) {
      console.error("Error fetching scanner apply job:", error);
      res.status(500).json({ message: "Failed to fetch apply job status" });
    }
  });
}
