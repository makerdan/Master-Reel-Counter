# Reliable profile-image cleanup — additive schema evidence

## Scope

Migration `0033_reliable_profile_image_cleanup.sql` adds two tables:

- `profile_image_revisions` records the latest avatar or logo replacement
  requested for a user, so a slower older upload cannot overwrite a newer one.
- `profile_image_cleanup_jobs` stores superseded object keys, bounded retry
  counts, and the next retry time. Exhausted rows remain recorded and are not
  automatically retried further.

Both additions are separate from existing account and image data. The migration
does not alter or remove existing columns, rows, or indexes. Production has not
been queried, migrated, or deployed for this change.

## Candidate provenance

The migration contract creates the full Drizzle candidate in an owned disposable
PostgreSQL database, removes only the additive feature tables to reproduce the
previously observed production fingerprint, then executes migration 0032 and
both 0033 migrations (photo-storage retries and profile-image cleanup) and
compares the result to the candidate metadata.

- Existing read-only production fingerprint, recorded 2026-11-09:
  `cfae49acdc69e95753285f0b88e2b3f1cf84824acc3066f4bee025fe2b10b660`
- Candidate fingerprint after the additive catalog, photo-storage retry, and profile-image migrations:
  `475a6fcbb49db6c20a9cf93c9c773934d94cab5eb6dc3cdaa5ba5e80cc28783f`

The publication preflight retains exact pairs from the previously reviewed
legacy schema, the observed production schema, the catalog-only schema, and
main's photo-cleanup candidate (`5dc0315385d92aa1e9deff52429446323f37af4b82b6bcdd592fc16bfa2f08c0`)
to this candidate. The isolated contract also proves that applying only the
profile-image migration to main's candidate reconstructs the combined schema. It does not
accept arbitrary intermediate schemas. The migration round-trip is covered by
`scripts/__tests__/release-schema-preflight.test.mjs`.
