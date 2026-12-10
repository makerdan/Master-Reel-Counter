ALTER TABLE "session_inventory_files"
  ADD COLUMN IF NOT EXISTS "updated_by_user_id" varchar;
