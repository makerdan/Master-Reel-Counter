CREATE TABLE IF NOT EXISTS "scanner_apply_jobs" (
  "id" text PRIMARY KEY NOT NULL,
  "session_id" integer NOT NULL REFERENCES "counting_sessions"("id") ON DELETE CASCADE,
  "user_id" varchar NOT NULL,
  "username" text,
  "idempotency_key" varchar(128),
  "status" text NOT NULL DEFAULT 'queued',
  "total_items" integer NOT NULL DEFAULT 0,
  "processed_items" integer NOT NULL DEFAULT 0,
  "success_count" integer NOT NULL DEFAULT 0,
  "items" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "succeeded_pin_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "failures" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "blocked" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "error_message" text,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "started_at" timestamp,
  "completed_at" timestamp,
  "updated_at" timestamp NOT NULL DEFAULT now(),
  "expires_at" timestamp NOT NULL,
  CONSTRAINT "scanner_apply_jobs_status_check" CHECK ("status" IN ('queued', 'running', 'completed', 'failed'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "scanner_apply_jobs_session_created_idx" ON "scanner_apply_jobs" ("session_id", "created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "scanner_apply_jobs_expires_at_idx" ON "scanner_apply_jobs" ("expires_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "scanner_apply_jobs_session_user_idempotency_unique" ON "scanner_apply_jobs" ("session_id", "user_id", "idempotency_key");
