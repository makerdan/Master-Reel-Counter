import { z } from "zod";

export const SCANNER_APPLY_MAX_ITEMS = 500;
export const SCANNER_APPLY_IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9._:-]{1,128}$/;

export const scannerApplyJobStatusSchema = z.enum(["queued", "running", "completed", "failed"]);
export type ScannerApplyJobStatus = z.infer<typeof scannerApplyJobStatusSchema>;

export const scannerApplyJobItemSchema = z.object({
  pinId: z.number().int().positive(),
  photoId: z.number().int().positive(),
  isDraft: z.boolean(),
  xPercent: z.number().finite().min(0).max(100),
  yPercent: z.number().finite().min(0).max(100),
  label: z.string().max(128).nullable().optional().default(null),
  reelCount: z.number().int().min(1).max(10_000).optional().default(1),
  entryId: z.number().int().positive().nullable().optional().default(null),
  draftClientId: z.string().max(128).nullable().optional().default(null),
  flagged: z.boolean().optional().default(false),
  wireDetails: z.string().max(256).optional().default(""),
  vendorCode: z.string().max(128).optional().default(""),
  footage: z.number().finite().min(0).max(10_000_000).nullable().optional().default(null),
  wireType: z.string().max(128).nullable().optional().default(null),
  gauge: z.string().max(128).nullable().optional().default(null),
  color: z.string().max(128).nullable().optional().default(null),
  conductors: z.string().max(128).nullable().optional().default(null),
});

export type ScannerApplyJobItem = z.infer<typeof scannerApplyJobItemSchema>;

export const createScannerApplyJobSchema = z.object({
  items: z.array(scannerApplyJobItemSchema).max(SCANNER_APPLY_MAX_ITEMS),
  blocked: z.array(z.string().max(256)).max(SCANNER_APPLY_MAX_ITEMS).optional().default([]),
  idempotencyKey: z.string().regex(SCANNER_APPLY_IDEMPOTENCY_KEY_REGEX).optional(),
}).refine(
  (data) => data.items.length > 0 || data.blocked.length > 0,
  { message: "At least one item or blocked card must be provided" },
);

export type CreateScannerApplyJobInput = z.infer<typeof createScannerApplyJobSchema>;

export interface ScannerApplyJobSummary {
  id: string;
  sessionId: number;
  userId: string;
  status: ScannerApplyJobStatus;
  totalItems: number;
  processedItems: number;
  successCount: number;
  succeededPinIds: number[];
  photoIds: number[];
  failures: string[];
  blocked: string[];
  errorMessage: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  updatedAt: string;
  expiresAt: string;
}

export function isScannerApplyJobActive(status: ScannerApplyJobStatus | undefined | null): boolean {
  return status === "queued" || status === "running";
}

export function isScannerApplyJobTerminal(status: ScannerApplyJobStatus | undefined | null): boolean {
  return status === "completed" || status === "failed";
}
