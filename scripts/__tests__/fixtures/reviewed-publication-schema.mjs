// Metadata-only production shape observed read-only on 2026-11-09.
// No row values, identities or credentials are retained here.
export function reviewedAdditivePublicationFixture(candidate) {
  const beforeShared = structuredClone(candidate);
  beforeShared.databaseName = "reviewed_additive_publication_fixture";
  beforeShared.schemaState.columns = beforeShared.schemaState.columns.filter(
    (c) => !["shared_wire_catalogs", "storage_cleanup_retries", "profile_image_revisions", "profile_image_cleanup_jobs"].includes(c.table_name),
  );
  beforeShared.schemaState.indexes = beforeShared.schemaState.indexes.filter(
    (i) => ![
      "shared_wire_catalogs_pkey",
      "shared_wire_catalogs_identity_unique",
      "storage_cleanup_retries_pkey",
      "storage_cleanup_retries_next_attempt_at_idx",
      "profile_image_revisions_user_type_unique",
      "profile_image_cleanup_jobs_pkey",
      "profile_image_cleanup_jobs_object_path_unique",
      "profile_image_cleanup_jobs_due_idx",
    ].includes(i.indexname),
  );
  return beforeShared;
}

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
