CREATE TABLE IF NOT EXISTS "ai_model_settings" (
  "id" integer PRIMARY KEY NOT NULL,
  "scan_model_id" text NOT NULL,
  "help_chat_model_id" text NOT NULL,
  "updated_by" varchar,
  "updated_at" timestamp NOT NULL DEFAULT now(),
  CONSTRAINT "ai_model_settings_singleton_check" CHECK ("id" = 1)
);
