# Admin Analytics Error-Response Test Delivery

## Context

- Native task: 1562, “Prevent database errors from leaking into reports.”
- Bound Unified task: `b34f9894-3d0c-464e-b975-d099304170ee`, revision 1.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Scope: test-only coverage for the existing generic error responses from the
  protected summary, AI-usage, and page-view reports. Database schema, analytics
  SQL, route behavior, and client retry behavior remain unchanged.
- Classification: self-satisfying; the entire implementation is the test itself.
- Admission: `gate:new` provisioned and sealed the test-standard plan; the
  pre-edit and pre-dispatch guards both returned `ADMITTED`.
- Separate read-only verification: not selected.

## Requirement map

| Requirement | Planned assertion | Delivered evidence | Status |
|---|---|---|---|
| R1 Summary read failures stay generic | Inject a private error and SQL text; require HTTP 500, exact generic JSON, and no private text. | `server/__tests__/admin-analytics.test.ts` rejects the summary route's database read with `PRIVATE_SUMMARY_DB_SENTINEL` and SQL-like text, then checks the exact `{ message: "Internal error" }` body and absence of both private values. | Delivered |
| R2 AI-usage read failures stay generic | Inject a distinct private error and SQL text; require HTTP 500, exact generic JSON, and no private text. | The same test uses `PRIVATE_AI_USAGE_DB_SENTINEL` and checks the route's response contract and body contents. | Delivered |
| R3 Page-view read failures stay generic | Inject a third private error and SQL text; require HTTP 500, exact generic JSON, and no private text. | The same test uses `PRIVATE_PAGE_VIEWS_DB_SENTINEL` and checks the route's response contract and body contents. | Delivered |

## Validation

- Bound tier: `test-standard`, whose registered `unit-tests` step runs
  `npm run test:unit` and includes `server/__tests__/admin-analytics.test.ts`.
- An initial complete bound run, `f5b85a8c-1eb2-4637-accd-700e4afbd545`,
  passed all nine steps in 254,085 ms against target
  `04cbfcff3794a755d45d80f85a8a805e4c58b8a1` / files hash
  `1c8f7afc018b8678086b4ab87c92fd1ceb635ca3fdcc1f92368d8fca663589c4`.
  That run preceded the final fixture refinement from a synchronous throw to a
  rejected database-read promise and preceded this delivery record.
- The final source snapshot must be verified by the latest complete bound
  `test-standard` record for task
  `b34f9894-3d0c-464e-b975-d099304170ee`; that record is authoritative for
  this final snapshot.
