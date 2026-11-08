# Make startup safe without stopping unrelated services

## Task identity
**Task ID:** e55d5093-2bf0-4e6b-8b46-f40852ae96e6
**Revision:** 1
**Skill pin:** 5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b

## Scope
Approved narrow startup redesign for native task 1098. Replace pre-start reclaim with non-signaling fail-closed inventory, bounded unavailable-port failure, exact owned-child teardown before restart, bounded real /api/healthz readiness and test-owned browser services without silent reuse. Preserve database identity/version preflight, candidate identity checks, existing serialization/resources/priorities/reentry, heavy coverage and 900000ms parent budget. No pre-existing listener signals, live service restart, advanced controls, gate maintenance, workload changes, production or deployment operations. Freeze C01 authority/current pins; C02 non-signaling busy/unknown; C03 invalid/production/disabled/recursive non-success; C04 configured ports and real health; C05 retain existing serialization, no new lease; C06 finite startup/probe/termination within parent supervision; C07 exact owned incarnations and verified descendants before replacement; C08 raw result and cleanup non-success; C09 preserve uncertain recovery evidence, no lease deletion; C10 unchanged gate/coverage; C11 two consecutive authorized full heavy host runs at same delivered snapshot without intervention; C12 per-caller staged/tested/activated claims. Required cases: unrelated/shared/replaced busy listener remains live and receives zero signals; incomplete discovery never FREE; busy/bind race fails finitely; child crash/restart/cancellation and late descendants bounded with cleanup uncertainty non-success; reject HTML200, redirect, malformed/wrong-media/unhealthy/oversize/stalled responses and connection failure; accept HTTP200 bounded JSON ok:true; wrong candidate identity remains rejected; wrong-database existing server cannot be reused and uncertain cleanup retains test database. Keep scanner, collision, lock and real HMR recovery assertions. Requirement handoff outside seal records planned/delivered cases, tested snapshot, raw exit/signal, deadlines/cleanup, gaps. Existing services remain untouched; exact disruption requires separate approval.

## Regression classification
**Guard contract:** 1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3
**Form:** normal
**Material scope:** true
**Rationale:** Material existing concurrency/lifecycle, reliability, error-path and compatibility changes at startup/readiness/browser ownership boundaries.

## Approval evidence
**Reference:** Active conversation owner response to scoped implementation question
**Owner direction:** Approve scoped implementation
**Applicability:** Local admission, narrow implementation and two consecutive admitted test-heavy acceptance runs with disposable test-owned services; no pre-existing service stop or restart.

## Pre-existing failures to ignore
None known at plan time. Treat every failure as a potential regression.

**Flaky-test rule:** A passing retry establishes intermittency, not pre-existing provenance.

## Validation
**Command:** `test-heavy`
**Why:** Startup, smoke and browser lifecycle changes require startup boundaries, owned process tests, port/lock harnesses and real HMR recovery with browser coverage.
**Coverage evidence:** docs/validation/manifest.json; docs/validation/manifest.json test-heavy startup-smoke, startup-smoke-boundaries, unit-tests, vite-hmr-recovery-tests, port-authority-tests, serial-lock-tests, port-reference-scan, manifest-parity, nested-tier-regression, collision-smoke and browser-tests. Existing discovered suites extended without registration changes. Retain timeoutMs 900000.; supported invocation: TASK_ID=e55d5093-2bf0-4e6b-8b46-f40852ae96e6 TASK_PLAN_FILE=.local/tasks/e55d5093-2bf0-4e6b-8b46-f40852ae96e6.md npm run gate:run -- --id e55d5093-2bf0-4e6b-8b46-f40852ae96e6 --tier test-heavy
**Do not switch tiers:** This task ID is strictly bound to this tier. Other tiers will block execution; changes require a supported amendment.

## Planned guard assertions
- Non-signaling fail-closed startup inventory — scripts/port-authority-test.mjs asserts busy/shared/replacement liveness, zero signals, complete free discovery and invalid/prohibited/disabled/recursive/unknown non-success.
- Finite startup and exact owned cleanup before replacement — scripts/__tests__/dev-supervisor.test.mjs and scripts/__tests__/browser-validation-lifecycle.test.mjs assert bounded busy/bind race, crash recovery, cancellation, descendants and cleanup failure non-success with preserved database.
- Actual bounded backend health, not a root-page response — scripts/__tests__/dev-supervisor.test.mjs and scripts/__tests__/github-actions-empty-database.test.mjs reject HTML200, redirects, wrong media, malformed, oversized, unhealthy, stalled headers/body and connection failures; accept HTTP200 JSON ok:true.
- No wrong-database browser reuse and retained surviving contracts — scripts/__tests__/playwright-config-coverage.test.mjs and browser lifecycle tests require owned configured server and reuse false; preserve smoke PostgreSQL identity/version, candidate identity and server/__tests__/vite.test.ts real update/restart assertions.

## Regression Guard
**Covers:** Startup killing unrelated or replaced listeners, false FREE, endless retries, unverified descendant cleanup/restart success, false/stalled health and wrong-database browser server reuse.
**Test location:** scripts/port-authority-test.mjs; scripts/__tests__/dev-supervisor.test.mjs; scripts/__tests__/github-actions-empty-database.test.mjs; scripts/__tests__/browser-validation-lifecycle.test.mjs; scripts/__tests__/playwright-config-coverage.test.mjs; server/__tests__/vite.test.ts
**What it checks:** Zero signals and unrelated-listener liveness; unknown and all denial states nonzero; finite startup/probe/teardown and no replacement/success until exact owned work is stopped; actual bounded HTTP200 JSON ok:true with no redirects; wrong-server reuse refused and uncertain browser cleanup retains database; retain identity/version, scanner, lock/collision and HMR checks.
