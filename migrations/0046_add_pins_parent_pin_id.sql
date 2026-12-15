ALTER TABLE "pins"
  ADD COLUMN IF NOT EXISTS "parent_pin_id" integer REFERENCES "pins"("id") ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS "pins_parent_pin_id_idx" ON "pins" ("parent_pin_id");
