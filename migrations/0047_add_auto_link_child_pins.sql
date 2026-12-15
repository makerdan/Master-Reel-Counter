ALTER TABLE "user_settings"
  ADD COLUMN IF NOT EXISTS "auto_link_child_pins" boolean NOT NULL DEFAULT false;
