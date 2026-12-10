CREATE TABLE IF NOT EXISTS "session_inventory_files" (
  "session_id" integer PRIMARY KEY NOT NULL REFERENCES "counting_sessions"("id") ON DELETE CASCADE,
  "object_path" text NOT NULL CONSTRAINT "session_inventory_files_object_path_unique" UNIQUE,
  "original_filename" text NOT NULL,
  "file_size" integer NOT NULL,
  "created_at" timestamp NOT NULL DEFAULT now(),
  "updated_at" timestamp NOT NULL DEFAULT now()
);
