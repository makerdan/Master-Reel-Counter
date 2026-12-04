CREATE TABLE IF NOT EXISTS "pdf_export_jobs" (
  "id" text PRIMARY KEY,
  "user_id" text NOT NULL,
  "session_id" integer NOT NULL,
  "state" text NOT NULL DEFAULT 'queued',
  "runner" text,
  "object_path" text,
  "stored_bytes" bigint NOT NULL DEFAULT 0,
  "reserved_bytes" bigint NOT NULL DEFAULT 0,
  "payload" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "expires_at" timestamp NOT NULL,
  "completed_at" timestamp,
  "cleanup_pending" boolean NOT NULL DEFAULT false,
  "cleanup_attempt_count" integer NOT NULL DEFAULT 0,
  "cleanup_next_attempt_at" timestamp NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "pdf_export_jobs_expiry_idx" ON "pdf_export_jobs" ("expires_at");
CREATE INDEX IF NOT EXISTS "pdf_export_jobs_owner_idx" ON "pdf_export_jobs" ("user_id");
