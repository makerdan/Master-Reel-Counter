# Reviewed catalog publication transition

## Approved scope and root cause

The owner approved a narrowly scoped release-check repair on 2026-11-09.
The failed publishing build compiled successfully, then stopped before browser
tests with `ReleaseSchemaPreflightError` / `target-drift`. Its candidate fingerprint
was `d8c0d7604b22e417c47d973c81bb3ec4d409d3029422ce1c1155cc51ef9e8046`,
but the publishing database fingerprint was
`cfae49acdc69e95753285f0b88e2b3f1cf84824acc3066f4bee025fe2b10b660`.
The existing checker allowed only the historical pre-typed-column target, not
the successfully published typed-column schema.

The complete original publishing log is preserved in the ignored
`generated-artifacts/catalog-publication-transition/publish-failure.json`.
No build warning or unavailable browser diagnostic was treated as the cause.

## Read-only production review and exact delta

A metadata-only production replica query on 2026-11-09 captured public columns,
indexes, role values and retired auth object names. It fetched no application
rows or credentials. The actual `releaseSchemaFingerprint` implementation
calculated the publishing fingerprint above: 226 columns and 68 indexes.
The read-only Publish diff consists of creating `shared_wire_catalogs` and its
unique `(vendor, catalog)` index. No existing table/column removal, truncation,
type conversion or backwards-compatibility warning was reported.

The exported candidate contains exactly twelve additional columns and two
additional indexes (primary key and identity unique index). The existing
`0032_add_shared_wire_catalogs.sql` is executed only in disposable test databases
to prove the exact round-trip. It is not added to startup or deployment DDL.
Production changes remain exclusively in normal Publish.

## Repair and retained protections

Retain the historical exact legacy pair. Register a second exact pair from the
observed typed-column publishing fingerprint to the same catalog candidate.
No arbitrary intermediate schema, subset matching, disabled preflight or generic
additive exemption is accepted. Explicit test transition overrides still select
one pair and cannot accidentally enable default transitions.

The new `reviewed-additive` result has its own pending Publish review message.
It does not display the historical transition's retired-auth deletion guidance.
Already-current schemas continue through the unchanged complete-equality check.
Migration files, schema definitions, application authorization and data are unchanged.

This retains the existing proportional schema guard rather than introducing a
new registry, validation workload, migration service or independent reviewer.

## Revision-bound requirement map

Execution plan: local UUID `27fedb3d-8e50-42e0-bc4c-e2bf4b169f74`, revision 1,
bound to `test-standard`. Unified full contract:
`5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
Regression Guard full contract:
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
Normal coverage: compatibility/release reliability. Baseline catalog has no records.
Independent review was not selected.

| Requirement | Delivered regression guard | Execution evidence |
| --- | --- | --- |
| R1 Accept only the reviewed current production to catalog transition | `release-schema-preflight.test.mjs`: real disposable PostgreSQL pre-catalog metadata matches the fixture and pin, new default accepts it, explicit historical pair rejects it (old-behavior negative control), migration restores exact candidate | Focused contracts, full standard and full release outcomes recorded outside the sealed plan |
| R2 Preserve fail-closed drift protection and historical compatibility | Same PostgreSQL case: both historical and additive pairs accepted; independent type/nullability/default/index/role/legacy-object mutations on both endpoints reject `target-drift`; explicit overrides remain single-pair | Same guarded contract runs |
| R3 Accurate diagnostics and complete release validation | `managed-clerk-release.test.mjs`: additive diagnostic has unchanged-database and pending table/index review instructions with no retired-auth removal guidance | Standard and separately authorized unfiltered `npm run release:build` |

Actual run outcomes, target identities and remaining gaps are recorded in
`generated-artifacts/catalog-publication-transition/handoff.md` and the supported
Unified run records, not by editing the sealed execution plan. An interrupted,
filtered or failed check is never a full-tier PASS. This document records design
and coverage, not a claim that production has been migrated or publishing retried.
