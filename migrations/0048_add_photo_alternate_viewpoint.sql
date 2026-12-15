ALTER TABLE "photos"
  ADD COLUMN IF NOT EXISTS "is_alternate_viewpoint" boolean NOT NULL DEFAULT false;
