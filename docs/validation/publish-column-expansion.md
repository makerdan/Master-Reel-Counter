# Publish column expansion

Owner-approved repair, 2026-11-08. Production remains read-only; only Publish
may apply its generated production diff. No startup/deploy DDL was added.

## Cause and design

The development database and original runtime model used an integer guide version
and varchar Clerk identity. Read-only production inspection instead found nullable
text for the guide version and a unique, required boolean for the identity.
The text was not numeric; no sensitive value is recorded here. Historical tester
fields have matching types, but the cause of the earlier rename is not proven.

New physical fields are `help_guide_revision` and `clerk_identity_id`.
Application property names remain unchanged. The migration-only schema includes
the retained legacy columns; runtime tables omit them entirely. Do not import
the migration-only tables into runtime code. The legacy boolean has no unique
constraint; the new string identity remains unique.

The development-only 0031 transition renames the previously correct typed
columns, preserving data and constraints, and adds empty legacy-shaped columns.
It refuses replay or incompatible source types. It is not a production migration
script and must not be wired into deployment. Post-merge schema push uses the
complete migration schema.

## Observed Publish diff

1. Drop the obsolete boolean identity uniqueness constraint.
2. Add integer `help_guide_revision`, required with default 0.
3. Add nullable varchar `clerk_identity_id`.
4. Add uniqueness to the new identity column.

There are no type conversions, data-column removals, table drops or truncations.
Publish still flags possible rollout incompatibility. The retained old fields
are intentionally not usable by older application code as the new typed fields.
Do not choose a rename from either legacy column when Publish asks.

## Exact schema review

Production metadata was queried read-only, without row values, and fingerprinted
through `releaseSchemaFingerprint`. The candidate fingerprint was computed from
development metadata and is checked against a fresh isolated schema export.
The exact pair is recorded in the release preflight; unrelated drift still fails.
Earlier migration files and historical evidence remain unchanged.

## Requirement map and validation

- R1: Development value preservation and production-shaped additive expansion:
  `server/__tests__/integrity-release-schema.test.ts`.
- R2: Runtime selects and returning projections exclude synthetic sensitive
  legacy markers, including settings results returned by the existing API.
- R3: Multiple distinct identities coexist with default-false legacy values;
  duplicate new identities fail in PostgreSQL.
- R4: Exact pair and negative schema drift checks:
  `scripts/__tests__/release-schema-preflight.test.mjs`; read-only Publish diff.

Local admission: `625fd4fc-e5ed-4eaa-9754-287887400677`, revision 1,
`test-standard`. Independent review not selected.
Execution evidence is retained in `generated-artifacts/publish-column-expansion/`;
completion results are reported separately, not inferred from this plan.

## Rollback boundary

Do not deploy the old application against the expanded schema or automatically
reverse the development SQL. A rollback must preserve newly written identity and
guide values and the retained legacy fields. Use a reviewed source/schema recovery
through the normal development and Publish flow; never reset production.
