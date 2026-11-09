# Shared Wire Catalogs — additive schema evidence

## Scope

Migration `0032_add_shared_wire_catalogs.sql` adds one separate table. Personal
`user_wire_categories`, built-in catalogs, auth fields, retained legacy columns,
existing reel records and existing indexes are not replaced or migrated.
Production has not been queried, migrated or deployed for this change.

The new table has twelve columns: identity `id`, normalized `catalog` and
`vendor`, integer feet `reel_length`, six nullable descriptive fields
(`description`, `color`, `jacket_type`, `conductors`, `ground_size`, `wire_type`),
and server-owned audit fields `created_by` and `created_at`. It adds a primary
key and a unique `(vendor, catalog)` index. Database checks bound codes and
metadata and require positive feet. The shared catalog survives account deletion:
the audit creator is not a personal ownership/cascade key.

## Candidate provenance

The executed release-schema test exports the complete migration schema to a
run-owned PostgreSQL database, reads its metadata through `readReleaseSchema`
and calculates fingerprints through `releaseSchemaFingerprint`. It then:

1. Starts a transaction and drops **only that disposable database's**
   `shared_wire_catalogs` table.
2. Verifies the result is exactly the previously reviewed candidate fingerprint
   `cfae49acdc69e95753285f0b88e2b3f1cf84824acc3066f4bee025fe2b10b660`.
3. Executes migration 0032 and verifies columns/indexes equal the complete
   exported candidate, then rolls back the transaction.
4. Reconstructs the historical typed-column transition from the pre-shared
   snapshot and retains the existing previous-candidate and legacy assertions.
5. Checks both sides of the accepted publication pair with negative drift
   controls for types, nullability, defaults, indexes, roles and legacy objects.

Observed new candidate fingerprint:
`d8c0d7604b22e417c47d973c81bb3ec4d409d3029422ce1c1155cc51ef9e8046`.
Observed metadata delta: only the twelve shared columns and two shared indexes
listed above. The legacy production fingerprint remains unchanged:
`9b605fe3851fd0942a62a67403d963f16f2c67bcb76640f8b2bc70d4535c401f`.
This is preservation of prior read-only production evidence, not a claim that
production has been rechecked or that an arbitrary intermediate schema is safe.
The exact-pair preflight remains fail-closed for any other schema.

## Executed coverage and delivery

- `scripts/__tests__/release-schema-preflight.test.mjs`, executed by the registered
  `release-schema-contract` step: physical schema/migration round-trip and
  historical transition preservation.
- `server/__tests__/shared-wire-catalog-cases.ts`, explicitly registered through
  `server/__tests__/routes.test.ts`: migration executes in an isolated schema,
  personal rows remain identical, malformed data cannot persist, and concurrent
  normalized shared creates leave exactly one row.
- `tests/shared-wire-catalogs.spec.ts`: real shared POST/read/reload, feet/meters,
  preserved failure inputs and conflicts; lookup in manual, photo, scanner and
  flagged flows, and retryable degraded reads.

Revision-bound R1–R5 mapping, actual run outcomes and unresolved gaps are in the
delivery record under `.local/tasks/`; named cases here are coverage locations,
not an assertion of a passing full tier. Only the additive SQL has been applied
to the development database. Normal Publish schema preparation must preserve
the legacy fields and apply the reviewed additive table; no runtime DDL was added.
