// Metadata-only production shape observed read-only on 2026-11-08.
// No row values, identities or credentials are retained here.
export function reviewedPublicationFixture(candidate) {
  return {
    ...structuredClone(candidate),
    databaseName: "reviewed_publication_fixture",
    missingColumns: ["clerk_identity_id"],
    missingRoleValues: [],
    legacyObjects: [],
    schemaState: {
      columns: candidate.schemaState.columns.filter(c =>
        !(c.table_name === "users" && c.column_name === "clerk_identity_id") &&
        !(c.table_name === "user_settings" && c.column_name === "help_guide_revision")),
      indexes: candidate.schemaState.indexes.map(i =>
        i.indexname === "users_clerk_identity_id_unique"
          ? { indexname: "users_clerk_user_id_unique",
              indexdef: "CREATE UNIQUE INDEX users_clerk_user_id_unique ON public.users USING btree (clerk_user_id)" }
          : { ...i }),
    },
  };
}
