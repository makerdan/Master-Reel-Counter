import type { RequestHandler, Response as ExpressResponse } from "express";
import { z } from "zod";
import type { AuthenticatedRequest } from "./request-types";

export const patchSessionSchema = z.object({
  name: z.string().min(1).max(500).optional(),
  description: z.string().max(5000).nullable().optional(),
  location: z.string().max(500).nullable().optional(),
  status: z.enum(["active", "completed"]).optional(),
  isLocked: z.boolean().optional(),
  completedAt: z.union([z.string().datetime(), z.null()]).optional(),
  lastPhotoIndex: z.number().int().min(0).optional(),
  folderId: z.number().int().nullable().optional(),
  expectedLastUpdatedAt: z.union([z.string().datetime(), z.number()]).optional(),
}).strict();

export const patchPhotoSchema = z.object({
  aisle: z.string().optional(),
  section: z.string().optional(),
  rotation: z.number().optional(),
  notes: z.string().nullable().optional(),
  isDetailShot: z.boolean().optional(),
  isAlternateViewpoint: z.boolean().optional(),
  parentPhotoId: z.number().int().positive().nullable().optional(),
  pinScale: z.number().optional(),
  linkReason: z.string().nullable().optional(),
  linkedPinLabel: z.string().nullable().optional(),
  intentionalUnassigned: z.boolean().optional(),
});

export const patchPinSchema = z.object({
  xPercent: z.number().optional(),
  yPercent: z.number().optional(),
  label: z.string().optional(),
  reelCount: z.number().nullable().optional(),
  wireDetails: z.string().nullable().optional(),
  vendorCode: z.string().nullable().optional(),
  footage: z.number().nullable().optional(),
  entryId: z.number().nullable().optional(),
  flagged: z.boolean().optional(),
  serverUpdatedAt: z.union([z.string(), z.number()]).optional(),
});

export const patchPinFlagSchema = z.object({
  flagged: z.boolean().optional(),
  flagReason: z.string().nullable().optional(),
  serverUpdatedAt: z.union([z.string(), z.number()]).optional(),
});

export const linkPinSchema = z.object({
  parentPinId: z.number().int().positive(),
  keepEntry: z.enum(["child", "parent"]).optional(),
}).strict();

export const patchEntrySchema = z.object({
  aisle: z.string().optional(),
  section: z.string().optional(),
  position: z.string().nullable().optional(),
  palletId: z.string().nullable().optional(),
  reelTag: z.string().nullable().optional(),
  wireType: z.string().nullable().optional(),
  gauge: z.string().nullable().optional(),
  footage: z.number().nullable().optional(),
  reelCount: z.number().nullable().optional(),
  color: z.string().nullable().optional(),
  manufacturer: z.string().nullable().optional(),
  notes: z.string().nullable().optional(),
  conductors: z.string().nullable().optional(),
  photoId: z.number().int().positive().nullable().optional(),
  serverUpdatedAt: z.union([z.string(), z.number()]).optional(),
});

export const entryPinCommitSchema = z.object({
  photoId: z.number().int().positive(),
  draftClientId: z.string().min(1).max(128),
  xPercent: z.number().min(0).max(100),
  yPercent: z.number().min(0).max(100),
  label: z.string().max(128).nullable().optional(),
  reelCount: z.number().int().positive().optional(),
  wireDetails: z.string().nullable().optional(),
  vendorCode: z.string().nullable().optional(),
  footage: z.number().int().nullable().optional(),
  flagged: z.boolean().optional(),
  flagReason: z.string().nullable().optional(),
}).strict();

/**
 * Typed-request wrapper: keeps handler bodies precise without Express's
 * RequestHandler contravariance error at each route registration.
 */
export function typed<TBody = Record<string, unknown>>(
  handler: (req: AuthenticatedRequest<TBody>, res: ExpressResponse) => Promise<any>,
): RequestHandler {
  return handler as unknown as RequestHandler;
}
