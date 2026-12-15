import type { Photo, Pin } from "@shared/schema";
import { filterDetectionsByAisleSectionGuardrails } from "@shared/autoPinGuardrails";
import {
  createGreenStickerGeometry,
  type GreenStickerGeometry,
} from "@shared/greenStickerGeometry";
import type { LocalPin } from "./types";

export type StickerScanRun = {
  id: string;
  sessionId: number;
  identityId: string | null | undefined;
  cancelled: boolean;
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
  Partial<Pick<Photo, "aisle" | "section" | "isDetailShot">>;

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

async function requestJson<T>(
  method: string,
  url: string,
  body: unknown,
  run: StickerScanRun,
  retryMode: RetryMode,
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (run.cancelled) throw new Error("__sticker_scan_cancelled__");
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: "include",
      });
    } catch (error) {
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
    const deadline = Date.now() + milliseconds;
    const check = () => {
      if (run.cancelled) {
        reject(new Error("__sticker_scan_cancelled__"));
        return;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        resolve();
        return;
      }
      setTimeout(check, Math.min(100, remaining));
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
