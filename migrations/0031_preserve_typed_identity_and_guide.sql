-- Development-only transition from the verified integer/varchar schema.
-- Production is migrated ONLY by Replit Publish's introspected schema diff.
-- Do not execute this file during application startup or deployment.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = current_schema() AND table_name = 'users'
               AND column_name = 'clerk_identity_id')
     OR EXISTS (SELECT 1 FROM information_schema.columns
                WHERE table_schema = current_schema() AND table_name = 'user_settings'
                  AND column_name = 'help_guide_revision') THEN
    RAISE EXCEPTION 'Expansion already started/applied; inspect schema rather than replaying';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                 WHERE table_schema = current_schema() AND table_name = 'users'
                   AND column_name = 'clerk_user_id' AND udt_name = 'varchar')
     OR NOT EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema = current_schema() AND table_name = 'user_settings'
                      AND column_name = 'help_guide_version' AND udt_name = 'int4') THEN
    RAISE EXCEPTION 'Development expansion requires the verified varchar/integer source';
  END IF;
END $$;

ALTER TABLE "users" RENAME COLUMN "clerk_user_id" TO "clerk_identity_id";
ALTER TABLE "users" RENAME CONSTRAINT "users_clerk_user_id_unique" TO "users_clerk_identity_id_unique";
ALTER TABLE "users" ADD COLUMN "clerk_user_id" boolean NOT NULL DEFAULT false;
ALTER TABLE "user_settings" RENAME COLUMN "help_guide_version" TO "help_guide_revision";
ALTER TABLE "user_settings" ADD COLUMN "help_guide_version" text;
COMMIT;
