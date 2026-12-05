-- A development checkout may already have applied the original branch-local
-- sticker migration. Preserve those columns/data after journal regeneration.
ALTER TABLE "pins"
  ADD COLUMN IF NOT EXISTS "sticker_geometry" jsonb;

ALTER TABLE "scan_results"
  ADD COLUMN IF NOT EXISTS "geometry_revision" text;