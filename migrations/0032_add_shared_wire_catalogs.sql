-- Additive only: existing personal user_wire_categories and built-ins are untouched.
CREATE TABLE "shared_wire_catalogs" (
  "id" serial PRIMARY KEY NOT NULL,
  "catalog" text NOT NULL,
  "vendor" text NOT NULL,
  "reel_length" integer NOT NULL,
  "description" text,
  "color" text,
  "jacket_type" text,
  "conductors" text,
  "ground_size" text,
  "wire_type" text,
  "created_by" varchar NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "shared_wire_catalogs_codes_check" CHECK (
    "vendor" ~ '^[A-Z0-9]{1,32}$' AND "catalog" ~ '^[A-Z0-9]{1,128}$'
  ),
  CONSTRAINT "shared_wire_catalogs_length_check" CHECK ("reel_length" > 0),
  CONSTRAINT "shared_wire_catalogs_fields_check" CHECK (
    char_length("description") <= 1000 AND char_length("color") <= 64 AND
    char_length("jacket_type") <= 128 AND char_length("conductors") <= 64 AND
    char_length("ground_size") <= 64 AND char_length("wire_type") <= 128
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX "shared_wire_catalogs_identity_unique" ON "shared_wire_catalogs" ("vendor", "catalog");
