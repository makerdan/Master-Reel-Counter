import {
  AISLE_SECTION_AUTO_PIN_GUARDRAILS,
  isAisleSectionPhoto,
  normalizeQuarterTurnRotation,
  projectPhotoPointToDisplayPercent,
  type GuardrailPhotoTarget,
} from "./autoPinGuardrails";

export const MULTI_ANGLE_MATCH_THRESHOLD = 0.78;
export const MULTI_ANGLE_AMBIGUITY_MARGIN = 0.08;
export const MAX_MULTI_ANGLE_GROUP_PHOTOS = 6;
export const MAX_CROSS_ANGLE_COMPARISONS = 24;

const MAX_NORMALIZED_SHELF_DY = 0.16;
const MAX_NORMALIZED_HORIZONTAL_DX = 0.22;
const MAX_GLOBAL_SHIFT_X = 0.22;
const SPATIAL_PLAUSIBILITY_GATE = 0.45;

export interface LabelClarityMetrics {
  sharpness: number;
  glareFree: number;
  contrast: number;
  angleScore: number;
  visionClarity?: number;
}

export interface MultiAnglePhotoTarget extends GuardrailPhotoTarget {
  id: number;
  isAlternateViewpoint?: boolean | null;
  originalFilename?: string | null;
}

export type AutoPinPhotoWorkUnit<T extends MultiAnglePhotoTarget> =
  | {
      kind: "single";
      photo: T;
    }
  | {
      kind: "multi_angle";
      sectionKey: string;
      aisle: string;
      section: string;
      photos: T[];
    };

export interface MultiAngleCandidateInput {
  photoId: number;
  candidateIndex: number;
  source: "green_sticker" | "vision_reel" | "committed_pin";
  xPercent: number;
  yPercent: number;
  normX: number;
  normY: number;
  confidence: number;
  clarityScore: number;
  labelHint?: string | null;
  isAlternateViewpoint: boolean;
  isCommitted?: boolean;
  committedPinId?: number | null;
}

export interface PlausibleCrossAnglePair {
  photoAId: number;
  candidateAIndex: number;
  photoBId: number;
  candidateBIndex: number;
  spatialScore: number;
  labelScore: number | null;
  priority: number;
}

export interface CrossAngleVisualScore {
  photoAId: number;
  candidateAIndex: number;
  photoBId: number;
  candidateBIndex: number;
  visualSimilarity: number;
}

export interface MultiAngleDecision {
  photoId: number;
  candidateIndex: number;
  status: "keep" | "suppress_duplicate" | "suppress_committed";
  winnerPhotoId?: number;
  winnerCandidateIndex?: number;
  matchConfidence?: number;
}

export interface MultiAngleConsolidationResult {
  decisions: MultiAngleDecision[];
  consolidatedCount: number;
  committedPrecedenceCount: number;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

/**
 * Returns a canonical pairing key for non-detail photos that have both a
 * non-empty aisle and a non-empty section. Returns null otherwise.
 */
export function normalizeMultiAngleSectionKey(
  photo: Pick<MultiAnglePhotoTarget, "aisle" | "section" | "isDetailShot"> | null | undefined,
): string | null {
  if (!photo || photo.isDetailShot) return null;
  const aisle = (photo.aisle ?? "").trim().toLowerCase();
  const section = (photo.section ?? "").trim().toLowerCase();
  if (!aisle || !section) return null;
  return `${aisle}\0${section}`;
}

/**
 * Partitions photos into standalone single-photo runs and multi-angle section
 * groups. Two or more non-detail photos sharing the same non-empty aisle and
 * section are paired ONLY when at least one photo in that section is marked
 * `isAlternateViewpoint === true`, preventing false merges of separate normal
 * shots of a wide section.
 */
export function partitionAutoPinPhotoGroups<T extends MultiAnglePhotoTarget>(
  photos: readonly T[],
): AutoPinPhotoWorkUnit<T>[] {
  const groupsByKey = new Map<string, T[]>();
  for (const photo of photos) {
    const key = normalizeMultiAngleSectionKey(photo);
    if (!key) continue;
    const bucket = groupsByKey.get(key);
    if (bucket) {
      bucket.push(photo);
    } else {
      groupsByKey.set(key, [photo]);
    }
  }

  const qualifyingKeys = new Set<string>();
  groupsByKey.forEach((bucket, key) => {
    if (bucket.length >= 2 && bucket.some((p) => p.isAlternateViewpoint === true)) {
      qualifyingKeys.add(key);
    }
  });

  const emittedKeys = new Set<string>();
  const units: AutoPinPhotoWorkUnit<T>[] = [];

  for (const photo of photos) {
    const key = normalizeMultiAngleSectionKey(photo);
    if (key && qualifyingKeys.has(key)) {
      if (emittedKeys.has(key)) continue;
      emittedKeys.add(key);
      const groupPhotos = groupsByKey.get(key)!;
      units.push({
        kind: "multi_angle",
        sectionKey: key,
        aisle: (groupPhotos[0].aisle ?? "").trim(),
        section: (groupPhotos[0].section ?? "").trim(),
        photos: groupPhotos,
      });
    } else {
      units.push({ kind: "single", photo });
    }
  }

  return units;
}

/**
 * Projects a canonical photo point into upright display coordinates and
 * normalizes it into [0, 1] x [0, 1] over the active scroll-strip guardrail zone.
 */
export function normalizeActiveZonePoint(
  photo: GuardrailPhotoTarget,
  xPercent: number,
  yPercent: number,
): { normX: number; normY: number; displayXPercent: number; displayYPercent: number } {
  const rotation = normalizeQuarterTurnRotation(photo.rotation);
  const display = projectPhotoPointToDisplayPercent(xPercent, yPercent, rotation);
  const hasGuardrails = isAisleSectionPhoto(photo);
  const minX = hasGuardrails ? AISLE_SECTION_AUTO_PIN_GUARDRAILS.leftPercent : 0;
  const maxX = hasGuardrails ? 100 - AISLE_SECTION_AUTO_PIN_GUARDRAILS.rightPercent : 100;
  const spanX = Math.max(1, maxX - minX);
  return {
    normX: clamp01((display.xPercent - minX) / spanX),
    normY: clamp01(display.yPercent / 100),
    displayXPercent: display.xPercent,
    displayYPercent: display.yPercent,
  };
}

function normalizeLabelAlnum(text: string | null | undefined): string {
  if (!text) return "";
  return text.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function extractLabelTokens(text: string | null | undefined): string[] {
  if (!text) return [];
  return text
    .toUpperCase()
    .replace(/[^A-Z0-9\s/-]/g, " ")
    .split(/[\s/-]+/)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2);
}

/**
 * Compares two optional label text hints.
 * Returns `{ score: null, conflict: false }` when either label is unreadable/empty
 * so glare on one viewpoint does not block cross-angle visual/spatial matching.
 * Returns `{ score: 0, conflict: true }` when both hints are substantial and
 * clearly contradict each other.
 */
export function computeLabelHintSimilarity(
  hintA: string | null | undefined,
  hintB: string | null | undefined,
): { score: number | null; conflict: boolean } {
  const alnumA = normalizeLabelAlnum(hintA);
  const alnumB = normalizeLabelAlnum(hintB);
  if (alnumA.length < 3 || alnumB.length < 3) {
    return { score: null, conflict: false };
  }
  if (alnumA === alnumB) {
    return { score: 1.0, conflict: false };
  }
  if (alnumA.length >= 4 && alnumB.length >= 4 && (alnumA.includes(alnumB) || alnumB.includes(alnumA))) {
    const ratio = Math.min(alnumA.length, alnumB.length) / Math.max(alnumA.length, alnumB.length);
    return { score: 0.78 + 0.2 * ratio, conflict: false };
  }

  const tokensA = new Set(extractLabelTokens(hintA));
  const tokensB = new Set(extractLabelTokens(hintB));
  if (tokensA.size === 0 || tokensB.size === 0) {
    return { score: null, conflict: false };
  }
  let shared = 0;
  tokensA.forEach((token) => {
    if (tokensB.has(token)) shared++;
  });
  const union = tokensA.size + tokensB.size - shared;
  const jaccard = union > 0 ? shared / union : 0;

  if (shared === 0 && alnumA.length >= 5 && alnumB.length >= 5) {
    return { score: 0, conflict: true };
  }
  if (jaccard >= 0.5) {
    return { score: 0.65 + 0.35 * jaccard, conflict: false };
  }
  return { score: jaccard * 0.8, conflict: false };
}

export function computeCandidateWinnerScore(
  candidate: Pick<MultiAngleCandidateInput, "clarityScore" | "confidence">,
): number {
  return 0.7 * clamp01(candidate.clarityScore) + 0.3 * clamp01(candidate.confidence);
}

function pairKey(photoAId: number, idxA: number, photoBId: number, idxB: number): string {
  if (photoAId < photoBId || (photoAId === photoBId && idxA <= idxB)) {
    return `${photoAId}:${idxA}|${photoBId}:${idxB}`;
  }
  return `${photoBId}:${idxB}|${photoAId}:${idxA}`;
}

function candidateKey(photoId: number, candidateIndex: number): string {
  return `${photoId}:${candidateIndex}`;
}

function estimateHorizontalShift(
  candidatesA: readonly MultiAngleCandidateInput[],
  candidatesB: readonly MultiAngleCandidateInput[],
): number {
  const shifts: number[] = [];
  for (const a of candidatesA) {
    for (const b of candidatesB) {
      if (Math.abs(a.normY - b.normY) <= 0.1) {
        const diff = b.normX - a.normX;
        if (Math.abs(diff) <= MAX_GLOBAL_SHIFT_X) {
          shifts.push(diff);
        }
      }
    }
  }
  if (shifts.length === 0) return 0;
  shifts.sort((x, y) => x - y);
  const mid = Math.floor(shifts.length / 2);
  const median = shifts.length % 2 === 1 ? shifts[mid] : (shifts[mid - 1] + shifts[mid]) / 2;
  return Math.max(-MAX_GLOBAL_SHIFT_X, Math.min(MAX_GLOBAL_SHIFT_X, median));
}

function computeSpatialScore(
  a: Pick<MultiAngleCandidateInput, "normX" | "normY">,
  b: Pick<MultiAngleCandidateInput, "normX" | "normY">,
  shiftX: number,
): number {
  const dy = Math.abs(a.normY - b.normY);
  if (dy > MAX_NORMALIZED_SHELF_DY) return 0;
  const directDx = Math.abs(a.normX - b.normX);
  const shiftedDx = Math.abs(a.normX + shiftX - b.normX);
  const effectiveDx = Math.min(directDx, shiftedDx);
  if (effectiveDx > MAX_NORMALIZED_HORIZONTAL_DX) return 0;

  const yScore = 1 - dy / MAX_NORMALIZED_SHELF_DY;
  const xScore = 1 - effectiveDx / MAX_NORMALIZED_HORIZONTAL_DX;
  return clamp01(0.55 * yScore + 0.45 * xScore);
}

/**
 * Generates bounded, spatially plausible cross-photo candidate pairs for
 * visual comparison. Rejects pairs on different shelves, outside horizontal
 * tolerance, or with clearly contradicting readable labels.
 */
export function buildPlausibleCrossAnglePairs(
  candidates: readonly MultiAngleCandidateInput[],
  maxPairs = MAX_CROSS_ANGLE_COMPARISONS,
): PlausibleCrossAnglePair[] {
  const byPhoto = new Map<number, MultiAngleCandidateInput[]>();
  for (const c of candidates) {
    const bucket = byPhoto.get(c.photoId);
    if (bucket) bucket.push(c);
    else byPhoto.set(c.photoId, [c]);
  }
  const photoIds = Array.from(byPhoto.keys()).sort((a, b) => a - b);
  const pairs: PlausibleCrossAnglePair[] = [];

  for (let i = 0; i < photoIds.length; i++) {
    for (let j = i + 1; j < photoIds.length; j++) {
      const listA = byPhoto.get(photoIds[i])!;
      const listB = byPhoto.get(photoIds[j])!;
      const shiftX = estimateHorizontalShift(listA, listB);

      for (const a of listA) {
        for (const b of listB) {
          const labelSim = computeLabelHintSimilarity(a.labelHint, b.labelHint);
          if (labelSim.conflict) continue;
          const spatialScore = computeSpatialScore(a, b, shiftX);
          if (spatialScore < SPATIAL_PLAUSIBILITY_GATE) continue;
          const priority = labelSim.score !== null
            ? 0.5 * spatialScore + 0.5 * labelSim.score
            : spatialScore;
          pairs.push({
            photoAId: a.photoId,
            candidateAIndex: a.candidateIndex,
            photoBId: b.photoId,
            candidateBIndex: b.candidateIndex,
            spatialScore,
            labelScore: labelSim.score,
            priority,
          });
        }
      }
    }
  }

  pairs.sort((a, b) => b.priority - a.priority);
  return pairs.slice(0, Math.max(0, maxPairs));
}

/**
 * Matches overlapping physical reels across multiple viewpoints of the same
 * section, selects the best-clarity winner (with committed-pin precedence),
 * and suppresses redundant lower-clarity drafts only when match confidence
 * cleanly clears the threshold without ambiguity.
 */
export function consolidateMultiAngleCandidates(args: {
  candidates: readonly MultiAngleCandidateInput[];
  visualScores?: readonly CrossAngleVisualScore[];
  matchThreshold?: number;
  ambiguityMargin?: number;
  maxPairs?: number;
}): MultiAngleConsolidationResult {
  const matchThreshold = args.matchThreshold ?? MULTI_ANGLE_MATCH_THRESHOLD;
  const ambiguityMargin = args.ambiguityMargin ?? MULTI_ANGLE_AMBIGUITY_MARGIN;
  const candidatesByKey = new Map<string, MultiAngleCandidateInput>();
  for (const c of args.candidates) {
    candidatesByKey.set(candidateKey(c.photoId, c.candidateIndex), c);
  }

  const visualMap = new Map<string, number>();
  for (const v of args.visualScores ?? []) {
    visualMap.set(
      pairKey(v.photoAId, v.candidateAIndex, v.photoBId, v.candidateBIndex),
      clamp01(v.visualSimilarity),
    );
  }

  const plausiblePairs = buildPlausibleCrossAnglePairs(args.candidates, args.maxPairs);

  interface ScoredEdge {
    aKey: string;
    bKey: string;
    photoAId: number;
    photoBId: number;
    confidence: number;
  }

  const scoredEdges: ScoredEdge[] = [];
  for (const pair of plausiblePairs) {
    const visual = visualMap.get(
      pairKey(pair.photoAId, pair.candidateAIndex, pair.photoBId, pair.candidateBIndex),
    );
    let confidence: number;
    if (visual !== undefined) {
      if (pair.labelScore !== null) {
        confidence = 0.35 * pair.spatialScore + 0.35 * visual + 0.3 * pair.labelScore;
      } else {
        confidence = 0.4 * pair.spatialScore + 0.6 * visual;
      }
    } else if (pair.labelScore !== null) {
      confidence = 0.45 * pair.spatialScore + 0.55 * pair.labelScore;
    } else {
      // Conservative fallback: never suppress a reel on spatial proximity alone
      // when neither readable label text nor visual crop comparison is available.
      confidence = 0.55 * pair.spatialScore;
    }

    if (confidence >= matchThreshold) {
      scoredEdges.push({
        aKey: candidateKey(pair.photoAId, pair.candidateAIndex),
        bKey: candidateKey(pair.photoBId, pair.candidateBIndex),
        photoAId: pair.photoAId,
        photoBId: pair.photoBId,
        confidence,
      });
    }
  }

  // Ambiguity guard: if a candidate has two competing matches on the same other
  // photo within `ambiguityMargin`, drop both competing edges conservatively.
  const edgesBySide = new Map<string, ScoredEdge[]>();
  for (const edge of scoredEdges) {
    const k1 = `${edge.aKey}->${edge.photoBId}`;
    const k2 = `${edge.bKey}->${edge.photoAId}`;
    const l1 = edgesBySide.get(k1);
    if (l1) l1.push(edge);
    else edgesBySide.set(k1, [edge]);
    const l2 = edgesBySide.get(k2);
    if (l2) l2.push(edge);
    else edgesBySide.set(k2, [edge]);
  }
  const ambiguousEdges = new Set<ScoredEdge>();
  edgesBySide.forEach((list) => {
    if (list.length < 2) return;
    const sorted = [...list].sort((a, b) => b.confidence - a.confidence);
    if (sorted[0].confidence - sorted[1].confidence < ambiguityMargin) {
      for (const edge of sorted) ambiguousEdges.add(edge);
    }
  });

  const eligibleEdges = scoredEdges
    .filter((edge) => !ambiguousEdges.has(edge))
    .sort((a, b) => b.confidence - a.confidence);

  // Union-find clusters enforcing at most one candidate per photoId per cluster.
  const clusterOf = new Map<string, string[]>();
  const clusterConfidence = new Map<string, number>();
  for (const key of Array.from(candidatesByKey.keys())) {
    clusterOf.set(key, [key]);
  }

  for (const edge of eligibleEdges) {
    const clusterA = clusterOf.get(edge.aKey);
    const clusterB = clusterOf.get(edge.bKey);
    if (!clusterA || !clusterB || clusterA === clusterB) continue;

    // Ensure no photoId appears in both clusters (preserves 1-to-1 per photo pair)
    const photosA = new Set(clusterA.map((k) => candidatesByKey.get(k)!.photoId));
    const hasPhotoOverlap = clusterB.some((k) => photosA.has(candidatesByKey.get(k)!.photoId));
    if (hasPhotoOverlap) continue;

    const merged = [...clusterA, ...clusterB];
    const minConf = Math.min(
      clusterConfidence.get(clusterA[0]) ?? edge.confidence,
      clusterConfidence.get(clusterB[0]) ?? edge.confidence,
      edge.confidence,
    );
    for (const k of merged) {
      clusterOf.set(k, merged);
    }
    clusterConfidence.set(merged[0], minConf);
  }

  const seenClusters = new Set<string[]>();
  const decisionByKey = new Map<string, MultiAngleDecision>();
  let consolidatedCount = 0;
  let committedPrecedenceCount = 0;

  for (const c of args.candidates) {
    const key = candidateKey(c.photoId, c.candidateIndex);
    const cluster = clusterOf.get(key)!;
    if (seenClusters.has(cluster)) continue;
    seenClusters.add(cluster);

    if (cluster.length === 1) {
      decisionByKey.set(key, {
        photoId: c.photoId,
        candidateIndex: c.candidateIndex,
        status: "keep",
      });
      continue;
    }

    const members = cluster.map((k) => candidatesByKey.get(k)!);
    const conf = clusterConfidence.get(cluster[0]) ?? matchThreshold;
    const committedMember = members.find((m) => m.isCommitted === true);

    if (committedMember) {
      for (const member of members) {
        const mKey = candidateKey(member.photoId, member.candidateIndex);
        if (member.isCommitted) {
          decisionByKey.set(mKey, {
            photoId: member.photoId,
            candidateIndex: member.candidateIndex,
            status: "keep",
          });
        } else {
          consolidatedCount++;
          committedPrecedenceCount++;
          decisionByKey.set(mKey, {
            photoId: member.photoId,
            candidateIndex: member.candidateIndex,
            status: "suppress_committed",
            winnerPhotoId: committedMember.photoId,
            winnerCandidateIndex: committedMember.candidateIndex,
            matchConfidence: conf,
          });
        }
      }
      continue;
    }

    // Pick highest-clarity winner (tie-breaker: primary photo first, then earlier photoId, then higher confidence).
    const ranked = [...members].sort((a, b) => {
      const scoreDiff = computeCandidateWinnerScore(b) - computeCandidateWinnerScore(a);
      if (Math.abs(scoreDiff) > 1e-6) return scoreDiff;
      const altDiff = (a.isAlternateViewpoint ? 1 : 0) - (b.isAlternateViewpoint ? 1 : 0);
      if (altDiff !== 0) return altDiff;
      if (a.photoId !== b.photoId) return a.photoId - b.photoId;
      const confDiff = b.confidence - a.confidence;
      if (Math.abs(confDiff) > 1e-6) return confDiff;
      return a.candidateIndex - b.candidateIndex;
    });

    const winner = ranked[0];
    for (const member of members) {
      const mKey = candidateKey(member.photoId, member.candidateIndex);
      if (member === winner) {
        decisionByKey.set(mKey, {
          photoId: member.photoId,
          candidateIndex: member.candidateIndex,
          status: "keep",
          winnerPhotoId: winner.photoId,
          winnerCandidateIndex: winner.candidateIndex,
          matchConfidence: conf,
        });
      } else {
        consolidatedCount++;
        decisionByKey.set(mKey, {
          photoId: member.photoId,
          candidateIndex: member.candidateIndex,
          status: "suppress_duplicate",
          winnerPhotoId: winner.photoId,
          winnerCandidateIndex: winner.candidateIndex,
          matchConfidence: conf,
        });
      }
    }
  }

  const decisions = args.candidates.map((c) => {
    const key = candidateKey(c.photoId, c.candidateIndex);
    return decisionByKey.get(key) ?? {
      photoId: c.photoId,
      candidateIndex: c.candidateIndex,
      status: "keep" as const,
    };
  });

  return {
    decisions,
    consolidatedCount,
    committedPrecedenceCount,
  };
}
