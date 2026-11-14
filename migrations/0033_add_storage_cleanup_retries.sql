-- Persist object deletion retries so transient storage outages do not leave
-- photo files orphaned after their final database reference is removed.
CREATE TABLE IF NOT EXISTS "storage_cleanup_retries" (
  "object_path" text PRIMARY KEY,
  "attempt_count" integer NOT NULL DEFAULT 0,
  "next_attempt_at" timestamp DEFAULT now() NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "storage_cleanup_retries_next_attempt_at_idx"
  ON "storage_cleanup_retries" ("next_attempt_at");
