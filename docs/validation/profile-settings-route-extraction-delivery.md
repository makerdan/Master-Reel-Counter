# Profile, Settings, and Storage Route Extraction — Delivery

## Context

- Native task: 1524 — Extract Profile, Settings, and Storage Routes.
- Admitted plan: local task `6596692d-e5b4-44c4-8d0c-e4aba8e42475`, revision 1.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Scope: behavior-preserving extraction of profile/avatar/logo, storage usage/backfill/dedupe, settings/encoding, statistics, personal wire catalogs, and feedback routes. Help AI, admin diagnostics/analytics, encryption algorithms, quotas, schemas, storage internals, and client settings were not changed.
- Classification: material compatibility, data-integrity, concurrency/lifecycle, and reliability change.
- Pre-edit admission: `gate:new` sealed revision 1 to `test-standard`; `gate:guard --tier test-standard` passed before implementation and again before dispatch. No plan amendment was made.
- Tested target: HEAD `93c07efad0282d571d3c2cafc7b2ec3b378b103d`, file fingerprint `d6b82f35c3facfbedd1b346d2f3cf7f9ffbb2a5578f5397086bfebc071ac1bb1`. The source target remained unchanged during the run.

## Requirement map

| Label | Recurrence / expected outcome | Planned guard | Actual delivery and evidence | Status |
|---|---|---|---|---|
| R1 | Invalid avatar/logo data must not reach persistence; newest profile-image revisions win and superseded files are cleaned up. | `server/__tests__/routes.test.ts` — production upload validation and profile image revision cases. | The existing mounted route cases ran in the complete `unit-tests` step and passed. The upload admission middleware, content validation, revision replacement, cleanup, and `finally` release remain in the extracted handlers. | Delivered |
| R2 | Storage backfill stays owner-scoped, bounded, and protected against overlapping work; settings and encoding retain their existing locking behavior. | `server/__tests__/bounded-resource-cases.ts` — bounded owner batches and overlapping backfill requests. | The complete `unit-tests` step passed. The extracted backfill handler retains `backfillProtection`; encoding status/toggle retains the in-progress set and PostgreSQL advisory transaction lock. | Delivered |
| R3 | Statistics use the saved timezone, and personal catalogs remain isolated to the requesting account. | `server/__tests__/activity-statistics.test.ts`; `server/__tests__/shared-wire-catalog-cases.ts` — timezone-consistent statistics and actual HTTP catalog authorization/isolation. | The complete `unit-tests` step passed, including these registered test files. | Delivered |
| R4 | Extracted route groups preserve their original position among neighboring route registrars. | Compare moved handler text and the surrounding registration sequence. | A source comparison confirmed exact handler-text preservation in all three extracted groups (apart from the necessary relative import path update), and verified the call order remains profile/settings/storage → external session lookup → stats → collaboration activity → shared catalogs → personal catalogs/feedback → admin feedback. | Delivered |

## Bound validation

- Tier: `test-standard`; plan revision 1; run `00716ce1-fbb8-4a7d-a3a4-888dda89ff9e`.
- Supported command: `TASK_ID=6596692d-e5b4-44c4-8d0c-e4aba8e42475 TASK_PLAN_FILE=.local/tasks/6596692d-e5b4-44c4-8d0c-e4aba8e42475.md npm run gate:run -- --tier test-standard`.
- Result: **PASS**, 241,741 ms; all nine registered steps executed and passed, with no steps not reached and cleanup confirmed.
- Step results: typecheck, storage lint, port-reference scan, storage-lint contract, unit tests, Clerk release contract, Vite HMR tests, validation contracts, and manifest parity all passed.
- The Vite HMR suite reported one skipped subtest; its step passed. No failure-baseline record was used to ignore a failure.
- Separate read-only verification: not selected.

