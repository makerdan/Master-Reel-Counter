# Admin Analytics Report Test Delivery

## Context

- Native task: 1553, “Catch admin analytics changes before reports drift.”
- Admitted Unified task: `fbf07dae-be34-4556-9b3e-6b69641ccc79`, revision 1.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Scope: deterministic regression tests and registration in the existing unit suite. No analytics SQL, production schema, auth behavior, or report UI changed.
- Classification: genuinely self-satisfying test-only work.
- The approved design is recorded in `docs/superpowers/specs/2026-12-11-admin-analytics-tests-design.md`.
- Admission used the supported `gate:new` provisioner and `gate:guard --tier test-standard`; the guard admitted revision 1 before implementation.

## Requirement map

| Requirement | Actual delivery and evidence | Result |
|---|---|---|
| R1 Summary fields, rolling windows, and authorization | `server/__tests__/admin-analytics.test.ts` mounts the actual summary route against a disposable PostgreSQL schema. Fixtures at 1, 6, 8, 15, 29, and 31 days assert the exact fields and totals; a non-Admin gets `403` without a report query. | Delivered; included in the passing bound-tier run. |
| R2 AI usage filters, aggregates, and authorization | Controlled rows at 1, 2, 3, 25, and 31 days assert totals, feature/user/provider groups, tokens, latency, retries, daily trend, and the top-20 user cap. A non-Admin gets `403` without report queries. | Delivered; included in the passing bound-tier run. |
| R3 Page-view reports and public collector separation | Controlled page views at 1, 25, and 31 days assert totals, unique visitors today, daily trend, path counts, and the top-15 path cap. A non-Admin gets `403` without report queries. A non-Admin POST to the public collector remains separate and returns `{ "ok": true }`; the existing public collector privacy tests remain in `server/__tests__/support-ops.test.ts`. | Delivered; included in the passing bound-tier run. |

The test injects a fixture identity at the authentication boundary so it can
exercise the real route-level Admin role check without contacting Clerk. It does
not claim to test Clerk authentication itself.

## Validation

- Bound command: `TASK_ID=fbf07dae-be34-4556-9b3e-6b69641ccc79 TASK_PLAN_FILE=.local/tasks/fbf07dae-be34-4556-9b3e-6b69641ccc79.md npm run gate:run -- --tier test-standard`
- Final run: `c9e993a4-99c9-4be8-b1e2-b343a2e2dec7` — **PASS**, 256,269 ms.
- All nine registered steps completed: typecheck, storage lint, port-reference scan, storage-lint contract, unit tests, Clerk release contract, Vite HMR tests, validation contracts, and manifest parity.
- Tested source target: `3b858f982654a4fa199989773c94625e1f11cbce`, files hash `778fd84df04e2c37745878c2912f86d4a39cd7f288db032f081e649d85cceaba`.
- Focused route-test diagnostic: `92d063c2-aec4-402f-b988-97b512912018` executed the case and passed; as a filtered diagnostic, it is not the full-tier acceptance result.
- No baseline failures were ignored or repaired.
- Separate read-only verification was not selected.

## Remaining gaps

No planned requirement remains uncovered. The test suite does not exercise the
external Clerk provider; the protected route role check and requested report
contracts are covered at the server route boundary.
