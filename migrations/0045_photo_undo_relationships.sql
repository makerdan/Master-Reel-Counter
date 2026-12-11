ALTER TABLE "upload_intents"
  ADD COLUMN IF NOT EXISTS "restore_metadata" jsonb;
