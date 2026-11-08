/**
 * Complete physical schema for Drizzle/Publish preparation.
 *
 * Runtime imports shared/schema.ts, which deliberately does NOT map either
 * legacy column. Their production types contain unrelated legacy values;
 * retaining them here prevents schema push from proposing destructive drops.
 * Never export these extended tables from the runtime schema.
 */
export * from "./schema";
import { boolean, index, pgTable, text } from "drizzle-orm/pg-core";
import { userColumns } from "./models/auth";
import { userSettingsColumns } from "./schema";

export const users = pgTable("users", {
  ...userColumns(),
  // No UNIQUE: this is an obsolete boolean, not a Clerk identity.
  legacyClerkUserId: boolean("clerk_user_id").notNull().default(false),
});

export const userSettings = pgTable("user_settings", {
  ...userSettingsColumns(),
  legacyHelpGuideVersion: text("help_guide_version"),
}, (table) => [
  index("user_settings_user_id_idx").on(table.userId),
]);
