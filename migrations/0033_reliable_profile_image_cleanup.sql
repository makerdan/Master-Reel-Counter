CREATE TABLE IF NOT EXISTS "profile_image_revisions" (
  "user_id" varchar NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "image_type" varchar(16) NOT NULL,
  "revision" integer NOT NULL DEFAULT 0,
  "updated_at" timestamp NOT NULL DEFAULT now(),
  CONSTRAINT "profile_image_revisions_type_check" CHECK ("image_type" IN ('avatar', 'logo')),
  CONSTRAINT "profile_image_revisions_revision_check" CHECK ("revision" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "profile_image_revisions_user_type_unique"
  ON "profile_image_revisions" ("user_id", "image_type");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "profile_image_cleanup_jobs" (
  "id" serial PRIMARY KEY NOT NULL,
  "object_path" text NOT NULL,
  "retry_count" integer NOT NULL DEFAULT 0,
  "next_attempt_at" timestamp,
  "created_at" timestamp NOT NULL DEFAULT now(),
  CONSTRAINT "profile_image_cleanup_jobs_object_path_unique" UNIQUE ("object_path"),
  CONSTRAINT "profile_image_cleanup_jobs_retry_count_check" CHECK ("retry_count" >= 0)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "profile_image_cleanup_jobs_due_idx"
  ON "profile_image_cleanup_jobs" ("next_attempt_at", "id");
