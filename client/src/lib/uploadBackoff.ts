// Classifies direct photo-upload replies that mean "try again later" rather
// than "this photo failed". The server's one-at-a-time image admission slot
// answers 503 while another image is being decoded, and any rate limiter or
// proxy may answer 429. Neither says anything about the photo itself, so both
// queue consumers wait and retry the same queued photo without counting a
// failure attempt.

export const UPLOAD_WAIT_BASE_MS = 1_000;
export const UPLOAD_WAIT_MAX_MS = 30_000;
// Upper bound for a server-advertised Retry-After so a malformed or hostile
// header cannot park a photo for hours.
export const UPLOAD_RETRY_AFTER_MAX_MS = 5 * 60 * 1000;
// Positive jitter added on top of Retry-After so several phones told the same
// wait do not all retry at the same instant; never shortens the advertised wait.
export const UPLOAD_RETRY_AFTER_JITTER_MS = 1_000;

export function isUploadWaitStatus(status: number): boolean {
  return status === 429 || status === 503;
}

/** Parses Retry-After (delta-seconds or HTTP date) into milliseconds. */
export function parseRetryAfterMs(header: string | null, now = Date.now()): number | undefined {
  if (header == null) return undefined;
  const value = header.trim();
  if (value.length === 0) return undefined;
  if (/^\d+$/.test(value)) {
    return Math.min(Number(value) * 1000, UPLOAD_RETRY_AFTER_MAX_MS);
  }
  const date = Date.parse(value);
  if (!Number.isFinite(date)) return undefined;
  return Math.min(Math.max(0, date - now), UPLOAD_RETRY_AFTER_MAX_MS);
}

/**
 * Milliseconds to wait before retrying the same photo. Honors Retry-After
 * (plus small positive jitter); otherwise uses capped exponential backoff with
 * jitter between half and the full step.
 */
export function computeUploadWaitMs(
  retryAfterHeader: string | null,
  previousWaits: number,
  random: () => number = Math.random,
  now = Date.now(),
): number {
  const advertised = parseRetryAfterMs(retryAfterHeader, now);
  if (advertised !== undefined) {
    return advertised + Math.floor(random() * UPLOAD_RETRY_AFTER_JITTER_MS);
  }
  const exponent = Math.min(Math.max(0, previousWaits), 10);
  const step = Math.min(UPLOAD_WAIT_MAX_MS, UPLOAD_WAIT_BASE_MS * 2 ** exponent);
  return Math.floor(step / 2 + random() * (step / 2));
}

export class UploadWaitError extends Error {
  readonly waitMs: number;
  readonly status: number;
  constructor(status: number, waitMs: number) {
    super(`Upload deferred after HTTP ${status}`);
    this.name = "UploadWaitError";
    this.status = status;
    this.waitMs = waitMs;
  }
}
