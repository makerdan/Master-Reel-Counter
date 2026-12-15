import type { Photo, Pin } from "@shared/schema";
import { filterDetectionsByAisleSectionGuardrails } from "@shared/autoPinGuardrails";
import {
  createGreenStickerGeometry,
  type GreenStickerGeometry,
} from "@shared/greenStickerGeometry";
import {
  MAX_MULTI_ANGLE_GROUP_PHOTOS,
  partitionAutoPinPhotoGroups,
  type LabelClarityMetrics,
  type MultiAngleDecision,
} from "@shared/multiAngleAutoPin";
import type { LocalPin } from "./types";

export const DEFAULT_AUTO_PIN_CONFIDENCE_THRESHOLD = 0.65;
export const MIN_AUTO_PIN_CONFIDENCE_THRESHOLD = 0.1;
export const MAX_AUTO_PIN_CONFIDENCE_THRESHOLD = 0.99;

const VISION_REEL_DEDUPE_PROXIMITY_PERCENT = 3;

export type StickerScanRun = {
  id: string;
  sessionId: number;
  identityId: string | null | undefined;
  cancelled: boolean;
  abortController?: AbortController;
};

export interface HybridAutoPinDetection {
  source: "green_sticker" | "vision_reel";
  xPercent: number;
  yPercent: number;
  confidence: number;
  clarityScore?: number;
  clarityMetrics?: LabelClarityMetrics;
  labelHint?: string;
  x1Percent?: number;
  y1Percent?: number;
  x2Percent?: number;
  y2Percent?: number;
  leftPx?: number;
  topPx?: number;
  widthPx?: number;
  heightPx?: number;
  stickerGeometry?: GreenStickerGeometry;
}

export interface HybridAutoPinServerSummary {
  totalKept: number;
  foregroundStickersKept: number;
  unstickeredReelsKept: number;
  rejectedBackgroundStickers: number;
  rejectedFalsePositiveStickers: number;
  rejectedLowConfidence: number;
  guardrailExcluded: number;
  duplicateSkipped: number;
  overflowCount: number;
}

export interface HybridAutoPinResponse {
  detections: HybridAutoPinDetection[];
  sourceWidth: number;
  sourceHeight: number;
  rotation?: 0 | 90 | 180 | 270;
  confidenceThreshold?: number;
  model?: string;
  summary?: Partial<HybridAutoPinServerSummary>;
}

export type HybridAutoPinSummary = {
  placed: number;
  placedForegroundStickers: number;
  placedVisionReels: number;
  skippedExisting: number;
  lowConfidenceSkipped: number;
  backgroundExcluded: number;
  falsePositiveExcluded: number;
  guardrailExcluded: number;
  multiAngleConsolidated: number;
  failed: number;
  labelsScanned: number;
  needsReview: number;
};

export type HybridAutoPinProgress = {
  scope: "photo" | "section" | "all";
  status: "running" | "complete" | "cancelled";
  done: number;
  total: number;
  confidenceThreshold: number;
  autoScanLabels: boolean;
  summary: HybridAutoPinSummary;
  currentPhoto?: string;
  warnings?: string[];
};

export type StickerScanSummary = {
  completed: number;
  noStickerOrSkipped: number;
  needsReview: number;
  failed: number;
  guardrailExcluded: number;
  autoLinked?: number;
  autoLinkSkipped?: number;
};

export type StickerScanProgress = {
  scope: "photo" | "all";
  status: "running" | "complete" | "cancelled";
  done: number;
  total: number;
  summary: StickerScanSummary;
  currentPhoto?: string;
  warnings?: string[];
};

export interface StickerPhotoSnapshot {
  photos: Photo[];
  total: number;
  snapshotMaxId: number;
}

export type StickerPhotoTarget = Pick<Photo, "id" | "rotation" | "originalFilename"> &
  Partial<Pick<Photo, "aisle" | "section" | "isDetailShot" | "isAlternateViewpoint">>;

interface StickerDetection {
  xPercent: number;
  yPercent: number;
  leftPx: number;
  topPx: number;
  widthPx: number;
  heightPx: number;
}

interface ScanJsonResult {
  results?: Array<{ pinId: number; pinLabel: string; rawText: string | null; readable: boolean }>;
  detections?: StickerDetection[];
  sourceWidth?: number;
  sourceHeight?: number;
  overflowCount?: number;
  autoLinkSummary?: {
    enabled: boolean;
    linkedCount: number;
    skippedCount: number;
  };
  guardrailExcludedCount?: number;
}

type RetryMode = "read" | "detection" | "ai" | "never";

function detectedDraftClientId(
  photoId: number,
  sourceWidth: number,
  sourceHeight: number,
  sticker: { left: number; top: number; width: number; height: number },
): string {
  return `green-sticker:${photoId}:${sourceWidth}x${sourceHeight}:` +
    `${sticker.left}:${sticker.top}:${sticker.width}:${sticker.height}`;
}

function visionDraftClientId(
  photoId: number,
  sourceWidth: number,
  sourceHeight: number,
  xPercent: number,
  yPercent: number,
): string {
  return `auto-pin-vision:${photoId}:${sourceWidth}x${sourceHeight}:` +
    `${Math.round(xPercent * 10)}:${Math.round(yPercent * 10)}`;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (
    error.name === "AbortError" ||
    error.message === "__sticker_scan_cancelled__"
  );
}

async function requestJson<T>(
  method: string,
  url: string,
  body: unknown,
  run: StickerScanRun,
  retryMode: RetryMode,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (run.cancelled || run.abortController?.signal.aborted) {
      throw new Error("__sticker_scan_cancelled__");
    }
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: "include",
        signal: run.abortController?.signal,
      });
    } catch (error) {
      if (run.cancelled || run.abortController?.signal.aborted || isAbortError(error)) {
        throw new Error("__sticker_scan_cancelled__");
      }
      lastError = error;
      if (retryMode !== "read" || attempt === 2) throw error;
      await wait(350 * (attempt + 1), run);
      continue;
    }

    const payload = await response.json().catch(async () => ({ message: await response.text().catch(() => "") }));
    if (response.ok) return payload as T;
    const retryAfter = Number(response.headers.get("Retry-After"));
    const retryDelayMs = retryAfter * 1000;
    const retryableBusy = (response.status === 429 ||
      (response.status === 503 && retryMode !== "ai" && retryMode !== "never")) &&
      Number.isFinite(retryAfter) && retryAfter > 0 &&
      retryDelayMs <= 120_000 &&
      retryMode !== "never";
    if (retryableBusy && attempt < 2) {
      await wait(retryDelayMs, run);
      continue;
    }
    const message = payload && typeof payload === "object" && "message" in payload
      ? String((payload as { message?: unknown }).message ?? response.statusText)
      : response.statusText;
    throw new Error(`${response.status}: ${message}`);
  }
  throw lastError instanceof Error ? lastError : new Error("Sticker scan request failed.");
}

function wait(milliseconds: number, run: StickerScanRun): Promise<void> {
  return new Promise((resolve, reject) => {
    const signal = run.abortController?.signal;
    if (run.cancelled || signal?.aborted) {
      reject(new Error("__sticker_scan_cancelled__"));
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(new Error("__sticker_scan_cancelled__"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    const deadline = Date.now() + milliseconds;
    const check = () => {
      if (run.cancelled || signal?.aborted) {
        cleanup();
        reject(new Error("__sticker_scan_cancelled__"));
        return;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        cleanup();
        resolve();
        return;
      }
      timer = setTimeout(check, Math.min(100, remaining));
    };
    check();
  });
}

export async function fetchStickerPhotoSnapshot(
  sessionId: number,
  run: StickerScanRun,
): Promise<StickerPhotoSnapshot> {
  const photos: Photo[] = [];
  const seen = new Set<number>();
  let afterId = 0;
  let snapshotMaxId: number | undefined;
  for (;;) {
    const query = new URLSearchParams({
      scanPage: "1",
      limit: "100",
      afterId: String(afterId),
    });
    if (snapshotMaxId !== undefined) query.set("snapshotMaxId", String(snapshotMaxId));
    const page = await requestJson<{
      photos: Photo[];
      total: number;
      snapshotMaxId: number;
    }>("GET", `/api/sessions/${sessionId}/photos?${query}`, undefined, run, "read");
    snapshotMaxId ??= page.snapshotMaxId;
    if (!Array.isArray(page.photos) || page.photos.length === 0) break;
    for (const photo of page.photos) {
      if (photo.id > 0 && photo.id <= snapshotMaxId && !seen.has(photo.id)) {
        photos.push(photo);
        seen.add(photo.id);
      }
    }
    const nextId = page.photos[page.photos.length - 1].id;
    if (!Number.isSafeInteger(nextId) || nextId <= afterId || nextId >= snapshotMaxId) break;
    afterId = nextId;
  }
  return { photos, total: photos.length, snapshotMaxId: snapshotMaxId ?? 0 };
}

interface RunStickerScanOptions {
  sessionId: number;
  photos: StickerPhotoTarget[];
  scope: "photo" | "all";
  run: StickerScanRun;
  getLocalPins: (photoId: number) => LocalPin[];
  onPinsSaved: (photoId: number, pins: Pin[]) => void;
  onSourceDimensions?: (photoId: number, width: number, height: number) => void;
  onResultsSaved?: (photoId: number) => void;
  catalogSuggestionCount: (rawText: string) => number;
  onProgress: (progress: StickerScanProgress) => void;
}

export async function runGreenStickerScan(options: RunStickerScanOptions): Promise<StickerScanProgress> {
  const { photos, scope, run } = options;
  const summary: StickerScanSummary = {
    completed: 0,
    noStickerOrSkipped: 0,
    needsReview: 0,
    failed: 0,
    guardrailExcluded: 0,
  };
  let done = 0;
  const warnings: string[] = [];
  const publish = (currentPhoto?: string) => options.onProgress({
    scope,
    status: "running",
    done,
    total: photos.length,
    summary: { ...summary },
    currentPhoto,
    warnings: [...warnings],
  });
  publish();

  for (const photo of photos) {
    if (run.cancelled) break;
    const photoId = photo.id;
    const photoName = photo.originalFilename || `Photo ${photoId}`;
    publish(photoName);
    try {
      const detected = await requestJson<ScanJsonResult>(
        "POST",
        `/api/photos/${photoId}/detect-received?calibrated=1`,
        {},
        run,
        "detection",
      );
      if (run.cancelled) break;
      if (!Array.isArray(detected.detections)) throw new Error("Sticker detector returned invalid regions.");
      const sourceWidth = detected.sourceWidth;
      const sourceHeight = detected.sourceHeight;
      if (detected.overflowCount !== undefined &&
          (!Number.isSafeInteger(detected.overflowCount) || detected.overflowCount < 0)) {
        throw new Error("Sticker detector returned an invalid overflow count.");
      }
      if (detected.guardrailExcludedCount !== undefined &&
          (!Number.isSafeInteger(detected.guardrailExcludedCount) || detected.guardrailExcludedCount < 0)) {
        throw new Error("Sticker detector returned an invalid guardrail exclusion count.");
      }
      const overflow = detected.overflowCount ?? 0;
      if (overflow > 0) {
        summary.needsReview += overflow;
        warnings.push(`Photo ${photoId}: ${overflow} additional sticker candidate(s) were not prepared. Draw missed boxes manually.`);
      }
      if (Number.isInteger(sourceWidth) && Number.isInteger(sourceHeight)) {
        options.onSourceDimensions?.(photoId, sourceWidth!, sourceHeight!);
      }
      if (!Number.isInteger(sourceWidth) || !Number.isInteger(sourceHeight) ||
          sourceWidth! <= 0 || sourceHeight! <= 0) {
        throw new Error("Sticker detector returned invalid image dimensions.");
      }

      const detectionsWithCenter = detected.detections.map((detection) => ({
        detection,
        xPercent: (detection.leftPx + detection.widthPx / 2) / sourceWidth! * 100,
        yPercent: (detection.topPx + detection.heightPx / 2) / sourceHeight! * 100,
      }));
      const {
        kept: guardrailKeptDetections,
        excludedCount: clientGuardrailExcluded,
      } = filterDetectionsByAisleSectionGuardrails(photo, detectionsWithCenter);
      const detections = guardrailKeptDetections.map((item) => item.detection);
      const guardrailExcludedForPhoto = (detected.guardrailExcludedCount ?? 0) + clientGuardrailExcluded;
      if (guardrailExcludedForPhoto > 0) {
        summary.guardrailExcluded += guardrailExcludedForPhoto;
      }

      const [serverPins, previousResults] = await Promise.all([
        requestJson<Pin[]>("GET", `/api/photos/${photoId}/pins`, undefined, run, "read"),
        requestJson<Array<{
          pinId: number;
          geometryRevision: string | null;
          rawText: string | null;
          readable: boolean | null;
        }>>("GET", `/api/photos/${photoId}/scan-results`, undefined, run, "read"),
      ]);
      if (run.cancelled) break;
      if (!Array.isArray(serverPins) || !Array.isArray(previousResults)) {
        throw new Error("Could not load saved sticker pins and scan results.");
      }

      const drafts = serverPins.filter((pin) => !pin.entryId).map((pin) => toDraft(pin));
      const localPins = options.getLocalPins(photoId);
      const localByKey = new Map(localPins.map((pin) => [
        pin.draftClientId || pin.id,
        pin,
      ]));
      for (const draft of drafts) {
        const local = draft.draftClientId
          ? localByKey.get(draft.draftClientId)
          : draft.pinId
            ? localPins.find((pin) => pin.pinId === draft.pinId)
            : undefined;
        if (local) Object.assign(draft, localPinToDraft(local));
      }
      const draftClientIds = new Set(drafts.map((pin) => pin.draftClientId).filter(Boolean));
      const serverPinIds = new Set(drafts.map((pin) => pin.pinId).filter((id): id is number => Number.isInteger(id)));
      for (const local of localPins) {
        const clientId = local.draftClientId || local.id;
        if (draftClientIds.has(clientId) || (local.pinId && serverPinIds.has(local.pinId))) continue;
        drafts.push(localPinToDraft(local));
        draftClientIds.add(clientId);
      }

      const usedPinKeys = new Set<string>();
      const seenDetections = new Set<string>();
      const regionPins: Array<{ draft: DraftPin; geometry: GreenStickerGeometry }> = [];
      let nextLabel = serverPins.reduce((max, pin) => {
        const value = Number.parseInt(pin.label || "", 10);
        return Number.isFinite(value) ? Math.max(max, value) : max;
      }, 0);

      for (const detection of detections) {
        if (run.cancelled) break;
        const sticker = {
          left: detection.leftPx,
          top: detection.topPx,
          width: detection.widthPx,
          height: detection.heightPx,
        };
        const detectedClientId = detectedDraftClientId(photoId, sourceWidth!, sourceHeight!, sticker);
        if (seenDetections.has(detectedClientId)) continue;
        seenDetections.add(detectedClientId);
        const candidateGeometry = createGreenStickerGeometry(
          sticker,
          sourceWidth!,
          sourceHeight!,
          crypto.randomUUID(),
          crypto.randomUUID(),
          photo.rotation ?? 0,
        );
        const matchedPin = serverPins.find((pin) => pin.draftClientId === detectedClientId &&
          !usedPinKeys.has(`pin:${pin.id}`)) ??
          findNearbyPin(serverPins, candidateGeometry, sourceWidth!, sourceHeight!, usedPinKeys);
        if (matchedPin?.entryId) {
          usedPinKeys.add(`pin:${matchedPin.id}`);
          summary.noStickerOrSkipped++;
          continue;
        }

        let draft = matchedPin
          ? drafts.find((pin) => pin.pinId === matchedPin.id || (pin.draftClientId
              ? pin.draftClientId === matchedPin.draftClientId
              : pin.label && pin.label === matchedPin.label))
          : undefined;
        if (draft) {
          if (matchedPin) usedPinKeys.add(`pin:${matchedPin.id}`);
        } else {
          nextLabel++;
          const id = detectedClientId;
          draft = {
            pinId: undefined,
            xPercent: candidateGeometry.sticker.left + candidateGeometry.sticker.width / 2,
            yPercent: candidateGeometry.sticker.top + candidateGeometry.sticker.height / 2,
            label: String(nextLabel).padStart(3, "0"),
            reelCount: 1,
            wireDetails: null,
            vendorCode: null,
            footage: null,
            flagged: false,
            flagReason: null,
            draftClientId: id,
            stickerGeometry: undefined,
          };
          drafts.push(draft);
          usedPinKeys.add(id);
        }

        // Existing calibrated geometry may include a user's correction. Never
        // replace that correction with the detector's coarse re-estimate.
        const geometry = draft.stickerGeometry ?? createGreenStickerGeometry(
          sticker,
          sourceWidth!,
          sourceHeight!,
          candidateGeometry.regionId,
          candidateGeometry.revision,
          photo.rotation ?? 0,
        );
        draft.xPercent = (geometry.sticker.left + geometry.sticker.width / 2) / sourceWidth! * 100;
        draft.yPercent = (geometry.sticker.top + geometry.sticker.height / 2) / sourceHeight! * 100;
        draft.stickerGeometry = geometry;
        regionPins.push({ draft, geometry });
      }

      // A detector miss must not prevent reading a user's saved/manual box.
      // Include uncommitted calibrated drafts even when no new green cell was found.
      const includedDrafts = new Set(regionPins.map(({ draft }) => draft));
      for (const draft of drafts) {
        const geometry = draft.stickerGeometry;
        if (!geometry || includedDrafts.has(draft)) continue;
        if (geometry.sourceWidth !== sourceWidth || geometry.sourceHeight !== sourceHeight) {
          summary.needsReview++;
          warnings.push(`Photo ${photoId}: a saved sticker box has different image dimensions and needs correction.`);
          continue;
        }
        regionPins.push({ draft, geometry });
      }

      if (!regionPins.length) {
        if (overflow === 0 && guardrailExcludedForPhoto === 0 && !serverPins.some((pin) => pin.entryId)) {
          summary.noStickerOrSkipped++;
        }
        done++;
        publish();
        continue;
      }

      if (run.cancelled) break;
      const savedRows = await requestJson<Pin[]>(
        "PUT",
        `/api/photos/${photoId}/draft-pins`,
        {
          stickerPreparation: true,
          pins: regionPins.map(({ draft: pin }) => ({
            xPercent: pin.xPercent,
            yPercent: pin.yPercent,
            pinId: pin.pinId,
            label: pin.label,
            reelCount: pin.reelCount,
            wireDetails: pin.wireDetails,
            vendorCode: pin.vendorCode,
            footage: pin.footage,
            flagged: pin.flagged,
            flagReason: pin.flagReason,
            draftClientId: pin.draftClientId || (pin.pinId ? `pin-${pin.pinId}` : null),
            stickerGeometry: pin.stickerGeometry ?? null,
          })),
        },
        run,
        "never",
      );
      if (run.cancelled) break;
      if (!Array.isArray(savedRows)) throw new Error("Sticker draft save returned invalid rows.");
      const saved = savedRows;
      options.onPinsSaved(photoId, saved);

      const savedByPinId = new Map(saved.map((pin) => [pin.id, pin]));
      const savedByClientId = new Map(saved.map((pin) => [pin.draftClientId, pin]));
      const savedByLabel = new Map(saved.filter((pin) => pin.label).map((pin) => [pin.label!, pin]));
      const needsRead: Array<{ pin: Pin; geometry: GreenStickerGeometry }> = [];
      for (const candidate of regionPins) {
        const pin = candidate.draft.pinId
          ? savedByPinId.get(candidate.draft.pinId)
          : candidate.draft.draftClientId
            ? savedByClientId.get(candidate.draft.draftClientId)
            : savedByLabel.get(candidate.draft.label || "");
        if (!pin) {
          summary.failed++;
          continue;
        }
        if (!pin.stickerGeometry) {
          summary.failed++;
          continue;
        }
        candidate.geometry = pin.stickerGeometry;
        if (candidate.geometry.needsCorrection) {
          summary.needsReview++;
          continue;
        }
        const prior = previousResults.find((result) => result.pinId === pin.id);
        if (prior && prior.geometryRevision === candidate.geometry.revision) {
          summary.noStickerOrSkipped++;
          if (!prior.readable || !prior.rawText ||
              options.catalogSuggestionCount(prior.rawText) !== 1) summary.needsReview++;
          continue;
        }
        needsRead.push({ pin, geometry: candidate.geometry });
      }

      let photoAutoLinked = false;
      for (let index = 0; index < needsRead.length; index += 20) {
        if (run.cancelled) break;
        const group = needsRead.slice(index, index + 20);
        try {
          const analyzed = await requestJson<ScanJsonResult>(
            "POST",
            `/api/photos/${photoId}/analyze-labels`,
            {
              pins: group.map(({ pin, geometry }) => ({
                pinId: pin.id,
                pinLabel: pin.label || "",
                x: pin.xPercent,
                y: pin.yPercent,
                geometryRevision: geometry.revision,
              })),
            },
            run,
            "ai",
          );
          if (run.cancelled) break;
          options.onResultsSaved?.(photoId);
          if (analyzed.autoLinkSummary?.enabled) {
            summary.autoLinked = (summary.autoLinked ?? 0) + analyzed.autoLinkSummary.linkedCount;
            summary.autoLinkSkipped = (summary.autoLinkSkipped ?? 0) + analyzed.autoLinkSummary.skippedCount;
            if (analyzed.autoLinkSummary.linkedCount > 0) {
              photoAutoLinked = true;
            }
          }
          const results = analyzed.results ?? [];
          const resultByPinId = new Map(results.map((result) => [result.pinId, result]));
          for (const { pin } of group) {
            const result = resultByPinId.get(pin.id);
            if (!result) {
              summary.failed++;
              continue;
            }
            summary.completed++;
            if (!result.readable || !result.rawText ||
                options.catalogSuggestionCount(result.rawText) !== 1) summary.needsReview++;
          }
        } catch (error) {
          if (run.cancelled || (error instanceof Error && error.message === "__sticker_scan_cancelled__")) break;
          summary.failed += group.length;
        }
      }
      if (run.cancelled) break;
      if (photoAutoLinked) {
        try {
          const refreshedPins = await requestJson<Pin[]>("GET", `/api/photos/${photoId}/pins`, undefined, run, "read");
          if (Array.isArray(refreshedPins)) {
            options.onPinsSaved(photoId, refreshedPins);
          } else {
            options.onPinsSaved(photoId, saved);
          }
        } catch {
          options.onPinsSaved(photoId, saved);
        }
      } else {
        options.onPinsSaved(photoId, saved);
      }
      done++;
      publish();
    } catch (error) {
      if (run.cancelled || (error instanceof Error && error.message === "__sticker_scan_cancelled__")) break;
      summary.failed++;
      done++;
      publish();
    }
  }

  const completed: StickerScanProgress = {
    scope,
    status: run.cancelled ? "cancelled" : "complete",
    done,
    total: photos.length,
    summary: { ...summary },
    warnings: [...warnings],
  };
  options.onProgress(completed);
  return completed;
}

interface DraftPin {
  pinId?: number;
  xPercent: number;
  yPercent: number;
  label: string | null;
  reelCount: number;
  wireDetails: string | null;
  vendorCode: string | null;
  footage: number | null;
  flagged: boolean;
  flagReason: string | null;
  draftClientId: string | null;
  stickerGeometry?: GreenStickerGeometry;
}

function toDraft(pin: Pin): DraftPin {
  return {
    pinId: pin.id,
    xPercent: pin.xPercent,
    yPercent: pin.yPercent,
    label: pin.label,
    reelCount: pin.reelCount ?? 1,
    wireDetails: pin.wireDetails,
    vendorCode: pin.vendorCode,
    footage: pin.footage,
    flagged: pin.flagged ?? false,
    flagReason: pin.flagReason,
    draftClientId: pin.draftClientId,
    stickerGeometry: pin.stickerGeometry ?? undefined,
  };
}

function localPinToDraft(pin: LocalPin): DraftPin {
  return {
    pinId: pin.pinId,
    xPercent: pin.x,
    yPercent: pin.y,
    label: pin.label,
    reelCount: pin.reelCount,
    wireDetails: pin.wireDetails ?? null,
    vendorCode: pin.vendorCode ?? null,
    footage: pin.footage ?? null,
    flagged: pin.flagged ?? false,
    flagReason: pin.flagReason ?? null,
    draftClientId: pin.draftClientId || pin.id,
    stickerGeometry: pin.stickerGeometry,
  };
}

function findNearbyPin(
  pins: Pin[],
  geometry: GreenStickerGeometry,
  sourceWidth: number,
  sourceHeight: number,
  used: Set<string>,
): Pin | undefined {
  const centerX = geometry.sticker.left + geometry.sticker.width / 2;
  const centerY = geometry.sticker.top + geometry.sticker.height / 2;
  const threshold = Math.max(geometry.sticker.width, geometry.sticker.height) * 0.8;
  let closest: Pin | undefined;
  let closestDistance = Infinity;
  for (const pin of pins) {
    const key = `pin:${pin.id}`;
    if (used.has(key)) continue;
    const existingCenter = pin.stickerGeometry
      ? {
          x: pin.stickerGeometry.sticker.left + pin.stickerGeometry.sticker.width / 2,
          y: pin.stickerGeometry.sticker.top + pin.stickerGeometry.sticker.height / 2,
        }
      : {
          x: pin.xPercent * sourceWidth / 100,
          y: pin.yPercent * sourceHeight / 100,
        };
    const distance = Math.hypot(existingCenter.x - centerX, existingCenter.y - centerY);
    const allowed = Math.max(threshold, pin.stickerGeometry
      ? Math.max(pin.stickerGeometry.sticker.width, pin.stickerGeometry.sticker.height) * 0.8
      : 0);
    if (distance <= allowed && distance < closestDistance) {
      closest = pin;
      closestDistance = distance;
    }
  }
  return closest;
}

export function clampAutoPinConfidenceThreshold(value?: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return DEFAULT_AUTO_PIN_CONFIDENCE_THRESHOLD;
  }
  return Math.min(
    MAX_AUTO_PIN_CONFIDENCE_THRESHOLD,
    Math.max(MIN_AUTO_PIN_CONFIDENCE_THRESHOLD, value),
  );
}

interface ExistingPinPoint {
  key: string;
  xPercent: number;
  yPercent: number;
  draftClientId: string | null;
  stickerGeometry?: GreenStickerGeometry;
  isCommitted: boolean;
}

function isPointInsideStickerGeometry(
  xPercent: number,
  yPercent: number,
  geometry: GreenStickerGeometry,
): boolean {
  const xPx = (xPercent / 100) * geometry.sourceWidth;
  const yPx = (yPercent / 100) * geometry.sourceHeight;
  return (
    xPx >= geometry.sticker.left &&
    xPx <= geometry.sticker.left + geometry.sticker.width &&
    yPx >= geometry.sticker.top &&
    yPx <= geometry.sticker.top + geometry.sticker.height
  );
}

function hasNearbyExistingPin(
  existingPins: readonly ExistingPinPoint[],
  xPercent: number,
  yPercent: number,
  geometry: GreenStickerGeometry | undefined,
  sourceWidth: number,
  sourceHeight: number,
): boolean {
  const candidateCenterPx = geometry
    ? {
        x: geometry.sticker.left + geometry.sticker.width / 2,
        y: geometry.sticker.top + geometry.sticker.height / 2,
      }
    : {
        x: (xPercent / 100) * sourceWidth,
        y: (yPercent / 100) * sourceHeight,
      };
  const candidateThresholdPx = geometry
    ? Math.max(geometry.sticker.width, geometry.sticker.height) * 0.8
    : 0;

  for (const existing of existingPins) {
    if (
      Math.abs(existing.xPercent - xPercent) < VISION_REEL_DEDUPE_PROXIMITY_PERCENT &&
      Math.abs(existing.yPercent - yPercent) < VISION_REEL_DEDUPE_PROXIMITY_PERCENT
    ) {
      return true;
    }
    if (existing.stickerGeometry && isPointInsideStickerGeometry(xPercent, yPercent, existing.stickerGeometry)) {
      return true;
    }
    if (geometry && isPointInsideStickerGeometry(existing.xPercent, existing.yPercent, geometry)) {
      return true;
    }
    if (geometry || existing.stickerGeometry) {
      const existingCenterPx = existing.stickerGeometry
        ? {
            x: existing.stickerGeometry.sticker.left + existing.stickerGeometry.sticker.width / 2,
            y: existing.stickerGeometry.sticker.top + existing.stickerGeometry.sticker.height / 2,
          }
        : {
            x: (existing.xPercent / 100) * sourceWidth,
            y: (existing.yPercent / 100) * sourceHeight,
          };
      const existingThresholdPx = existing.stickerGeometry
        ? Math.max(existing.stickerGeometry.sticker.width, existing.stickerGeometry.sticker.height) * 0.8
        : 0;
      const allowedPx = Math.max(candidateThresholdPx, existingThresholdPx);
      if (allowedPx > 0) {
        const distPx = Math.hypot(
          existingCenterPx.x - candidateCenterPx.x,
          existingCenterPx.y - candidateCenterPx.y,
        );
        if (distPx <= allowedPx) return true;
      }
    }
  }
  return false;
}

export interface RunHybridAutoPinOptions {
  sessionId: number;
  photos: StickerPhotoTarget[];
  scope: "photo" | "section" | "all";
  run: StickerScanRun;
  confidenceThreshold?: number;
  autoScanLabels?: boolean;
  getLocalPins: (photoId: number) => LocalPin[];
  onPinsSaved: (photoId: number, pins: Pin[]) => void;
  onSourceDimensions?: (photoId: number, width: number, height: number) => void;
  onResultsSaved?: (photoId: number) => void;
  catalogSuggestionCount?: (rawText: string) => number;
  onProgress: (progress: HybridAutoPinProgress) => void;
}

interface ConsolidateAutoPinResponse {
  decisions: MultiAngleDecision[];
  consolidatedCount: number;
  committedPrecedenceCount: number;
}

interface PreparedPhotoDetections {
  photo: StickerPhotoTarget;
  photoName: string;
  sourceWidth: number;
  sourceHeight: number;
  detections: HybridAutoPinDetection[];
}

export async function runHybridAutoPinScan(
  options: RunHybridAutoPinOptions,
): Promise<HybridAutoPinProgress> {
  const { photos, scope, run } = options;
  const confidenceThreshold = clampAutoPinConfidenceThreshold(options.confidenceThreshold);
  const autoScanLabels = options.autoScanLabels === true;

  const summary: HybridAutoPinSummary = {
    placed: 0,
    placedForegroundStickers: 0,
    placedVisionReels: 0,
    skippedExisting: 0,
    lowConfidenceSkipped: 0,
    backgroundExcluded: 0,
    falsePositiveExcluded: 0,
    guardrailExcluded: 0,
    multiAngleConsolidated: 0,
    failed: 0,
    labelsScanned: 0,
    needsReview: 0,
  };
  let done = 0;
  const warnings: string[] = [];

  const publish = (currentPhoto?: string) => options.onProgress({
    scope,
    status: "running",
    done,
    total: photos.length,
    confidenceThreshold,
    autoScanLabels,
    summary: { ...summary },
    currentPhoto,
    warnings: [...warnings],
  });
  publish();

  const detectPhoto = async (photo: StickerPhotoTarget): Promise<PreparedPhotoDetections | null> => {
    const photoId = photo.id;
    const photoName = photo.originalFilename || `Photo ${photoId}`;
    publish(photoName);

    const response = await requestJson<HybridAutoPinResponse>(
      "POST",
      `/api/photos/${photoId}/auto-pin`,
      { confidenceThreshold },
      run,
      "detection",
    );
    if (run.cancelled || run.abortController?.signal.aborted) return null;

    if (!Array.isArray(response.detections)) {
      throw new Error("Auto-pin endpoint returned invalid detections.");
    }
    const { sourceWidth, sourceHeight } = response;
    if (!Number.isInteger(sourceWidth) || !Number.isInteger(sourceHeight) ||
        sourceWidth <= 0 || sourceHeight <= 0) {
      throw new Error("Auto-pin endpoint returned invalid image dimensions.");
    }
    options.onSourceDimensions?.(photoId, sourceWidth, sourceHeight);

    const serverSummary = response.summary;
    if (serverSummary) {
      if (typeof serverSummary.rejectedLowConfidence === "number" && serverSummary.rejectedLowConfidence > 0) {
        summary.lowConfidenceSkipped += serverSummary.rejectedLowConfidence;
      }
      if (typeof serverSummary.rejectedBackgroundStickers === "number" && serverSummary.rejectedBackgroundStickers > 0) {
        summary.backgroundExcluded += serverSummary.rejectedBackgroundStickers;
      }
      if (typeof serverSummary.rejectedFalsePositiveStickers === "number" && serverSummary.rejectedFalsePositiveStickers > 0) {
        summary.falsePositiveExcluded += serverSummary.rejectedFalsePositiveStickers;
      }
      if (typeof serverSummary.guardrailExcluded === "number" && serverSummary.guardrailExcluded > 0) {
        summary.guardrailExcluded += serverSummary.guardrailExcluded;
      }
      if (typeof serverSummary.duplicateSkipped === "number" && serverSummary.duplicateSkipped > 0) {
        summary.skippedExisting += serverSummary.duplicateSkipped;
      }
      if (typeof serverSummary.overflowCount === "number" && serverSummary.overflowCount > 0) {
        warnings.push(
          `${photoName}: ${serverSummary.overflowCount} additional candidate(s) exceeded the per-photo cap.`,
        );
      }
    }

    const {
      kept: guardrailKept,
      excludedCount: clientGuardrailExcluded,
    } = filterDetectionsByAisleSectionGuardrails(photo, response.detections, {
      coordinatesAlreadyRotated: false,
    });
    if (clientGuardrailExcluded > 0) {
      summary.guardrailExcluded += clientGuardrailExcluded;
    }

    const confidentDetections: HybridAutoPinDetection[] = [];
    for (const detection of guardrailKept) {
      if (detection.confidence < confidenceThreshold) {
        summary.lowConfidenceSkipped++;
        continue;
      }
      confidentDetections.push(detection);
    }

    return {
      photo,
      photoName,
      sourceWidth,
      sourceHeight,
      detections: confidentDetections,
    };
  };

  const saveDetectionsForPhoto = async (prepared: PreparedPhotoDetections): Promise<void> => {
    const { photo, photoName, sourceWidth, sourceHeight, detections } = prepared;
    const photoId = photo.id;
    if (detections.length === 0) return;

    const [serverPins, previousResults] = autoScanLabels
      ? await Promise.all([
          requestJson<Pin[]>("GET", `/api/photos/${photoId}/pins`, undefined, run, "read"),
          requestJson<Array<{
            pinId: number;
            geometryRevision: string | null;
            rawText: string | null;
            readable: boolean | null;
          }>>("GET", `/api/photos/${photoId}/scan-results`, undefined, run, "read"),
        ])
      : [
          await requestJson<Pin[]>("GET", `/api/photos/${photoId}/pins`, undefined, run, "read"),
          [],
        ];
    if (run.cancelled || run.abortController?.signal.aborted) return;
    if (!Array.isArray(serverPins)) {
      throw new Error("Could not load existing pins for photo.");
    }

    const localPins = options.getLocalPins(photoId);
    const existingPoints: ExistingPinPoint[] = [];
    const existingClientIds = new Set<string>();
    const serverPinIds = new Set<number>();

    let nextLabel = 0;
    const trackLabel = (label: string | null | undefined) => {
      const value = Number.parseInt(label || "", 10);
      if (Number.isFinite(value) && value > nextLabel) nextLabel = value;
    };

    for (const pin of serverPins) {
      serverPinIds.add(pin.id);
      trackLabel(pin.label);
      if (pin.draftClientId) existingClientIds.add(pin.draftClientId);
      existingPoints.push({
        key: `pin:${pin.id}`,
        xPercent: pin.xPercent,
        yPercent: pin.yPercent,
        draftClientId: pin.draftClientId ?? null,
        stickerGeometry: pin.stickerGeometry ?? undefined,
        isCommitted: pin.entryId != null,
      });
    }

    for (const local of localPins) {
      trackLabel(local.label);
      const clientId = local.draftClientId || local.id;
      if (existingClientIds.has(clientId) || (local.pinId && serverPinIds.has(local.pinId))) {
        const match = existingPoints.find((pt) =>
          (local.pinId && pt.key === `pin:${local.pinId}`) || pt.draftClientId === clientId);
        if (match && !match.isCommitted) {
          match.xPercent = local.x;
          match.yPercent = local.y;
          if (local.stickerGeometry) match.stickerGeometry = local.stickerGeometry;
        }
        continue;
      }
      existingClientIds.add(clientId);
      existingPoints.push({
        key: `local:${clientId}`,
        xPercent: local.x,
        yPercent: local.y,
        draftClientId: clientId,
        stickerGeometry: local.stickerGeometry,
        isCommitted: false,
      });
    }

    const newDrafts: Array<{ draft: DraftPin; source: "green_sticker" | "vision_reel" }> = [];

    for (const detection of detections) {
      if (run.cancelled || run.abortController?.signal.aborted) break;

      if (detection.source === "green_sticker") {
        let geometry = detection.stickerGeometry;
        if (!geometry &&
            typeof detection.leftPx === "number" &&
            typeof detection.topPx === "number" &&
            typeof detection.widthPx === "number" &&
            typeof detection.heightPx === "number") {
          geometry = createGreenStickerGeometry(
            {
              left: detection.leftPx,
              top: detection.topPx,
              width: detection.widthPx,
              height: detection.heightPx,
            },
            sourceWidth,
            sourceHeight,
            crypto.randomUUID(),
            crypto.randomUUID(),
            photo.rotation ?? 0,
          );
        }

        const centerX = geometry
          ? ((geometry.sticker.left + geometry.sticker.width / 2) / geometry.sourceWidth) * 100
          : detection.xPercent;
        const centerY = geometry
          ? ((geometry.sticker.top + geometry.sticker.height / 2) / geometry.sourceHeight) * 100
          : detection.yPercent;

        const clientId = geometry
          ? detectedDraftClientId(photoId, geometry.sourceWidth, geometry.sourceHeight, geometry.sticker)
          : visionDraftClientId(photoId, sourceWidth, sourceHeight, centerX, centerY);

        if (
          existingClientIds.has(clientId) ||
          hasNearbyExistingPin(existingPoints, centerX, centerY, geometry, sourceWidth, sourceHeight)
        ) {
          summary.skippedExisting++;
          continue;
        }

        nextLabel++;
        const draft: DraftPin = {
          pinId: undefined,
          xPercent: centerX,
          yPercent: centerY,
          label: String(nextLabel).padStart(3, "0"),
          reelCount: 1,
          wireDetails: null,
          vendorCode: null,
          footage: null,
          flagged: false,
          flagReason: null,
          draftClientId: clientId,
          stickerGeometry: geometry,
        };
        newDrafts.push({ draft, source: "green_sticker" });
        existingClientIds.add(clientId);
        existingPoints.push({
          key: `new:${clientId}`,
          xPercent: centerX,
          yPercent: centerY,
          draftClientId: clientId,
          stickerGeometry: geometry,
          isCommitted: false,
        });
      } else {
        const clientId = visionDraftClientId(
          photoId,
          sourceWidth,
          sourceHeight,
          detection.xPercent,
          detection.yPercent,
        );
        if (
          existingClientIds.has(clientId) ||
          hasNearbyExistingPin(
            existingPoints,
            detection.xPercent,
            detection.yPercent,
            undefined,
            sourceWidth,
            sourceHeight,
          )
        ) {
          summary.skippedExisting++;
          continue;
        }

        nextLabel++;
        const draft: DraftPin = {
          pinId: undefined,
          xPercent: detection.xPercent,
          yPercent: detection.yPercent,
          label: String(nextLabel).padStart(3, "0"),
          reelCount: 1,
          wireDetails: null,
          vendorCode: null,
          footage: null,
          flagged: false,
          flagReason: null,
          draftClientId: clientId,
          stickerGeometry: undefined,
        };
        newDrafts.push({ draft, source: "vision_reel" });
        existingClientIds.add(clientId);
        existingPoints.push({
          key: `new:${clientId}`,
          xPercent: detection.xPercent,
          yPercent: detection.yPercent,
          draftClientId: clientId,
          stickerGeometry: undefined,
          isCommitted: false,
        });
      }
    }

    if (run.cancelled || run.abortController?.signal.aborted) return;
    if (newDrafts.length === 0) return;

    const savedRows = await requestJson<Pin[]>(
      "PUT",
      `/api/photos/${photoId}/draft-pins`,
      {
        pins: newDrafts.map(({ draft }) => ({
          xPercent: draft.xPercent,
          yPercent: draft.yPercent,
          label: draft.label,
          reelCount: draft.reelCount,
          wireDetails: draft.wireDetails,
          vendorCode: draft.vendorCode,
          footage: draft.footage,
          flagged: draft.flagged,
          flagReason: draft.flagReason,
          draftClientId: draft.draftClientId,
          stickerGeometry: draft.stickerGeometry ?? null,
        })),
      },
      run,
      "never",
    );
    if (run.cancelled || run.abortController?.signal.aborted) return;
    if (!Array.isArray(savedRows)) {
      throw new Error("Auto-pin draft save returned invalid rows.");
    }

    options.onPinsSaved(photoId, savedRows);

    const savedByClientId = new Map(savedRows.map((pin) => [pin.draftClientId, pin]));
    const savedByLabel = new Map(savedRows.filter((pin) => pin.label).map((pin) => [pin.label!, pin]));
    const eligibleForLabelScan: Pin[] = [];

    for (const { draft, source } of newDrafts) {
      const savedPin = (draft.draftClientId ? savedByClientId.get(draft.draftClientId) : undefined) ??
        (draft.label ? savedByLabel.get(draft.label) : undefined);
      if (!savedPin) {
        summary.failed++;
        continue;
      }
      summary.placed++;
      if (source === "green_sticker") {
        summary.placedForegroundStickers++;
      } else {
        summary.placedVisionReels++;
      }

      if (autoScanLabels) {
        if (savedPin.stickerGeometry?.needsCorrection) {
          summary.needsReview++;
          continue;
        }
        const prior = previousResults.find((result) => result.pinId === savedPin.id);
        if (
          prior &&
          savedPin.stickerGeometry &&
          prior.geometryRevision === savedPin.stickerGeometry.revision
        ) {
          continue;
        }
        eligibleForLabelScan.push(savedPin);
      }
    }

    if (autoScanLabels && eligibleForLabelScan.length > 0) {
      for (let index = 0; index < eligibleForLabelScan.length; index += 20) {
        if (run.cancelled || run.abortController?.signal.aborted) break;
        const group = eligibleForLabelScan.slice(index, index + 20);
        try {
          const analyzed = await requestJson<ScanJsonResult>(
            "POST",
            `/api/photos/${photoId}/analyze-labels`,
            {
              pins: group.map((pin) => ({
                pinId: pin.id,
                pinLabel: pin.label || "",
                x: pin.xPercent,
                y: pin.yPercent,
                ...(pin.stickerGeometry ? { geometryRevision: pin.stickerGeometry.revision } : {}),
              })),
            },
            run,
            "ai",
          );
          if (run.cancelled || run.abortController?.signal.aborted) break;
          options.onResultsSaved?.(photoId);
          const results = analyzed.results ?? [];
          const resultByPinId = new Map(results.map((result) => [result.pinId, result]));
          for (const pin of group) {
            const result = resultByPinId.get(pin.id);
            if (!result) {
              summary.failed++;
              continue;
            }
            summary.labelsScanned++;
            if (
              !result.readable ||
              !result.rawText ||
              (options.catalogSuggestionCount && options.catalogSuggestionCount(result.rawText) !== 1)
            ) {
              summary.needsReview++;
            }
          }
        } catch (error) {
          if (run.cancelled || run.abortController?.signal.aborted || isAbortError(error)) break;
          summary.failed += group.length;
          warnings.push(`${photoName}: label scanning failed for ${group.length} newly placed pin(s).`);
        }
      }
    }
  };

  const workUnits = partitionAutoPinPhotoGroups(photos);

  for (const unit of workUnits) {
    if (run.cancelled || run.abortController?.signal.aborted) break;

    if (unit.kind === "single") {
      const photo = unit.photo;
      const photoName = photo.originalFilename || `Photo ${photo.id}`;
      try {
        const prepared = await detectPhoto(photo);
        if (run.cancelled || run.abortController?.signal.aborted || !prepared) break;
        await saveDetectionsForPhoto(prepared);
        if (run.cancelled || run.abortController?.signal.aborted) break;
        done++;
        publish();
      } catch (error) {
        if (run.cancelled || run.abortController?.signal.aborted || isAbortError(error)) break;
        summary.failed++;
        const message = error instanceof Error ? error.message : "Auto-pin request failed.";
        warnings.push(`${photoName}: ${message}`);
        done++;
        publish();
      }
      continue;
    }

    // Multi-angle section group: detect each angle photo, consolidate overlapping
    // reels across angles so each reel lands on the clearest viewpoint, then save.
    const preparedGroup: PreparedPhotoDetections[] = [];
    for (const photo of unit.photos) {
      if (run.cancelled || run.abortController?.signal.aborted) break;
      const photoName = photo.originalFilename || `Photo ${photo.id}`;
      try {
        const prepared = await detectPhoto(photo);
        if (run.cancelled || run.abortController?.signal.aborted) break;
        if (prepared) preparedGroup.push(prepared);
      } catch (error) {
        if (run.cancelled || run.abortController?.signal.aborted || isAbortError(error)) break;
        summary.failed++;
        const message = error instanceof Error ? error.message : "Auto-pin request failed.";
        warnings.push(`${photoName}: ${message}`);
        done++;
        publish();
      }
    }

    if (run.cancelled || run.abortController?.signal.aborted) break;

    const hasAlternateInPrepared = preparedGroup.some((item) => item.photo.isAlternateViewpoint === true);
    const hasAnyDetections = preparedGroup.some((item) => item.detections.length > 0);
    if (preparedGroup.length >= 2 && hasAlternateInPrepared && hasAnyDetections) {
      const cappedGroup = preparedGroup.slice(0, MAX_MULTI_ANGLE_GROUP_PHOTOS);
      if (preparedGroup.length > MAX_MULTI_ANGLE_GROUP_PHOTOS) {
        warnings.push(
          `Aisle ${unit.aisle} Section ${unit.section}: multi-angle consolidation compared the first ${MAX_MULTI_ANGLE_GROUP_PHOTOS} viewpoints.`,
        );
      }
      publish(`Consolidating Aisle ${unit.aisle} Sec ${unit.section} (${cappedGroup.length} angles)`);
      try {
        const consolidated = await requestJson<ConsolidateAutoPinResponse>(
          "POST",
          `/api/sessions/${options.sessionId}/auto-pin/consolidate`,
          {
            photos: cappedGroup.map((item) => ({
              photoId: item.photo.id,
              sourceWidth: item.sourceWidth,
              sourceHeight: item.sourceHeight,
              detections: item.detections.map((det) => ({
                source: det.source,
                xPercent: det.xPercent,
                yPercent: det.yPercent,
                confidence: det.confidence,
                ...(typeof det.clarityScore === "number" ? { clarityScore: det.clarityScore } : {}),
                ...(det.labelHint ? { labelHint: det.labelHint } : {}),
                ...(typeof det.leftPx === "number" ? { leftPx: det.leftPx } : {}),
                ...(typeof det.topPx === "number" ? { topPx: det.topPx } : {}),
                ...(typeof det.widthPx === "number" ? { widthPx: det.widthPx } : {}),
                ...(typeof det.heightPx === "number" ? { heightPx: det.heightPx } : {}),
              })),
            })),
          },
          run,
          "detection",
        );
        if (run.cancelled || run.abortController?.signal.aborted) break;

        if (Array.isArray(consolidated.decisions)) {
          const decisionMap = new Map<string, MultiAngleDecision>();
          for (const d of consolidated.decisions) {
            decisionMap.set(`${d.photoId}:${d.candidateIndex}`, d);
          }
          for (const item of cappedGroup) {
            item.detections = item.detections.filter((_det, idx) => {
              const decision = decisionMap.get(`${item.photo.id}:${idx}`);
              return !decision || decision.status === "keep";
            });
          }
          if (typeof consolidated.consolidatedCount === "number" && consolidated.consolidatedCount > 0) {
            summary.multiAngleConsolidated += consolidated.consolidatedCount;
          }
        }
      } catch (error) {
        if (run.cancelled || run.abortController?.signal.aborted || isAbortError(error)) break;
        const message = error instanceof Error ? error.message : "Multi-angle consolidation failed.";
        warnings.push(
          `Aisle ${unit.aisle} Section ${unit.section}: kept all angle detections (${message})`,
        );
      }
    }

    for (const prepared of preparedGroup) {
      if (run.cancelled || run.abortController?.signal.aborted) break;
      try {
        await saveDetectionsForPhoto(prepared);
        if (run.cancelled || run.abortController?.signal.aborted) break;
        done++;
        publish();
      } catch (error) {
        if (run.cancelled || run.abortController?.signal.aborted || isAbortError(error)) break;
        summary.failed++;
        const message = error instanceof Error ? error.message : "Auto-pin draft save failed.";
        warnings.push(`${prepared.photoName}: ${message}`);
        done++;
        publish();
      }
    }
  }

  const completed: HybridAutoPinProgress = {
    scope,
    status: run.cancelled || run.abortController?.signal.aborted ? "cancelled" : "complete",
    done,
    total: photos.length,
    confidenceThreshold,
    autoScanLabels,
    summary: { ...summary },
    warnings: [...warnings],
  };
  options.onProgress(completed);
  return completed;
}
