# Page-View Midnight Boundary Test Delivery

## Context

- Native task: 1561, “Keep visitor totals correct at midnight.”
- Admitted Unified task: `82fafcbb-3863-4d95-bcb6-1d9c956db8ac`, revision 1.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: pure test-only, self-satisfying; no report SQL, authorization behavior, collector behavior, or schema changed.
- Pre-implementation `gate:guard -- --tier test-standard`: **ADMITTED**.
- Source change: `server/__tests__/admin-analytics.test.ts` only.

## Requirement map

| Requirement | Actual delivery and evidence | Result |
|---|---|---|
| R1: Fix the database timezone and isolate the boundary case | The fixture pool reports `UTC`. After the existing page-view aggregate checks, the test truncates only its disposable `page_views` table and inserts one shared visitor hash at one microsecond before `CURRENT_DATE`, exactly at `CURRENT_DATE`, and one hour afterward. | Delivered. |
| R2: Assign events to the correct database date | The test calls the registered `/api/admin/page-views` route and asserts `totalViews: 3`, `uniqueVisitorsToday: 1`, three views for the boundary path, one trend view on the preceding date, and two on the current date. | Delivered; included in the passing bound-tier run. |
| R3: Preserve existing access and collector coverage | Existing report assertions, non-Admin `403` and no-query assertions, and the public page-view collector request remain unchanged. The complete unit suite passed. | Preserved and passed. |

## Validation

- Bound invocation: `TASK_ID=82fafcbb-3863-4d95-bcb6-1d9c956db8ac TASK_PLAN_FILE=.local/tasks/82fafcbb-3863-4d95-bcb6-1d9c956db8ac.md npm run gate:run -- --tier test-standard`
- Run `a51eaec6-7b3a-48a6-8b30-a02b98ad1fe0`: **PASS**, 276,630 ms.
- All nine registered steps passed: typecheck, storage lint, port-reference scan, storage-lint contract, unit tests, Clerk release contract, Vite HMR tests, validation contracts, and manifest parity.
- Unit tests: 657 tests, 655 passed, 0 failed, and 2 skipped; the unit-test step passed.
- Tested target: commit `04cbfcff3794a755d45d80f85a8a805e4c58b8a1`, files hash `74f637a8159454653223a7df55349a69d35d38cacdf8d7897747a0ba5c6afa63`.
- No baseline failures were ignored or repaired. No validation step was omitted or left unreached.
- Separate read-only verification was not selected.
