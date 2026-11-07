# Pixel sampling resource hardening

Scope: existing pixel-sampling endpoint only; security and resource reliability.
No new user flows, authentication changes, upload changes, or deployment.

Plan: `1499cae0-4a9c-483f-8885-b504f3b3a79d`, sealed revision 1,
test-standard. Pre-implementation guard: ADMITTED.
Failure Gate full-contract pin:
`5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
Regression Guard pin:
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.

Disposition: retain and reuse existing OCR bounds and resource protection.
No additional protection framework or independent review is selected.

| Requirement | Guard and delivery | Evidence |
|---|---|---|
| R1: compressed images cannot cause enormous raw decode | Production route passes OCR's explicit 20M input-pixel cap to Sharp, caps compressed reads at 64 MiB with the existing timed stream reader, and sets a 10-second processing timeout. `server/__tests__/sample-pixel-cases.ts` sends a compact 5000×4001 PNG through real HTTP and expects 413. | Bound test-standard run recorded in Unified registry/history for this plan revision. |
| R2: repeated and overlapping requests cannot multiply image work | Existing protection limits each user to 10 requests/minute, one in-flight operation, and two operations globally, before lookup/loading. Route tests require 429 without additional reads, including with an E2E header, and successful work after completion/failure. Existing bounded-resource tests cover shared helper's global concurrency and release behavior. | Same bound run, unit-tests step. |
| R3: preserve successful sampling | Real Sharp PNG through production HTTP must return unchanged exact RGB, 5×5 average, full dimensions and click coordinates. Authorization code and rotation pipeline remain unchanged. | Same bound run, unit-tests step. |

Validation invocation:
`TASK_ID=1499cae0-4a9c-483f-8885-b504f3b3a79d TASK_PLAN_FILE=.local/tasks/1499cae0-4a9c-483f-8885-b504f3b3a79d.md npm run gate:run -- --tier test-standard`.

Observed final outcomes are in the registry's revision-bound run records rather
than inferred from this requirement map. Missing or interrupted runs are not PASS.
The signed-in UI is unchanged and is not visually verified; HTTP tests exercise
the actual protected route using the established approved-user fixture.
