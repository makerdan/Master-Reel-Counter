# Safe release cleanup delivery

## Context

Assigned scope: release-owned process teardown, primary/cleanup failure separation,
bounded PostgreSQL recovery and preservation of separately owned databases.
Material classification: lifecycle, reliability, resource ownership and error handling.
The existing shell and database lifecycle helpers are retained; no new service,
validation tier, schema change, deployment or independent verifier is introduced.

Admitted local identity: `15e2165a-8598-4e35-b216-e8fcbc67d9c4`, revision 1.
Full Unified contract:
`5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
Regression Guard:
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
The sealed plan is retained through the existing partitioned registry and can
be restored through `gate:restore-plan`. Source specification:
`docs/plans/safe-release-cleanup.spec.json`. Agent-first guard returned ADMITTED
before implementation.

## Requirement map

All named cases are in `scripts/__tests__/managed-clerk-release.test.mjs` unless
otherwise specified.

| Label | Recurrence | Actual delivery and detecting guard |
|---|---|---|
| R1 | An application remains active when database cleanup begins, or an unrelated process is killed | `owned live release apps stop before failed database cleanup without masking the primary exit` launches two real HTTP applications as release-shell children. Candidate drains after SIGTERM; proxy ignores it and requires SIGKILL. The lifecycle cleanup command checks both recorded PIDs are gone before marking its invocation. The test also independently checks both have exited, and a separate unrelated process stays alive. `failed EXIT diagnostics keep the release status and leave external PIDs untouched` proves external PID values never become teardown authority. |
| R2 | Cleanup replaces a primary release failure or loses retry evidence | The same live-app test injects primary status 23 and cleanup status 73, requires status 23, separate cleanup reporting and retained private state. Existing `database creation and cleanup failures block release without leaking credentials` also checks cleanup-only failure returns nonzero. Diagnostic failures remain separately reported without suppressing teardown. |
| R3 | PostgreSQL stalls indefinitely or recovery deletes another database | `real PostgreSQL stalls are bounded and cleanup retries only its owned database` uses actual PostgreSQL clients, observes an active pg_sleep through pg_stat_activity, exhausts exactly two bounded attempts, then recovers a transient stall on a fresh client. Independent pg_database reads prove the intended database disappears and a separately created database remains. An unowned state causes no additional connection. `release cleanup rejects unowned or malformed targets before connecting and never retries permission failures` checks malformed states, publication equality and non-retryable permission errors. Existing connection-stall/query/shutdown deadline guards in `scripts/__tests__/release-schema-preflight.test.mjs` remain covered with valid owned-name fixtures. |

The old shell behavior would either accept external PIDs as authority or replace
exit 23 with 1 after failed cleanup. Unconditional database retry would connect
for explicit targets or retry permission failures. Missing retry would fail the
transient-stall case. Skipping DROP would leave both databases present; dropping
the separate fixture would fail the independent catalog assertion. These are
detecting assertions, not source-order-only checks.

## Validation and evidence

Assigned tier: `test-standard`, selected because its `clerk-release-contract`
step runs both owning test files, alongside typecheck, unit, storage, port and
live HMR checks. No browser authentication or full release deployment is needed
to test this teardown boundary.

Supported full invocation:

```sh
TASK_ID=15e2165a-8598-4e35-b216-e8fcbc67d9c4 \
TASK_PLAN_FILE=.local/tasks/15e2165a-8598-4e35-b216-e8fcbc67d9c4.md \
npm run gate:run -- --tier test-standard
```

The authoritative result is the matching final **bound-tier** run in the
existing registry, including target fingerprint and per-step observations.
Diagnostic runs are not full-tier PASS evidence. Initial diagnostics exposed a
test expectation using older isolation-error wording and an unrealistically
short 500 ms DDL budget. The revised real-stall case uses a 2-second query
deadline and a 12-second total assertion, still below pg_sleep(10) across its
two attempts. Focused diagnostics then passed both ownership validation and
real stalled-query/recovery cases. Live app ordering and external-PID cases
also passed. Earlier failures remain in run history; no baseline was added.

Final execution observations:

- Full bound-tier run `3210fe18-2784-46b7-86cd-24fc07689388` stopped at
  `unit-tests` (389 passed, 2 failed, 1 skipped). Typecheck, storage lint,
  port references and storage-lint contracts passed. Later tier steps were
  not reached; this is **not a full-tier PASS**.
- Both failures were reproduced through bound diagnostics:
  `portable locked installs retain fixed Zod and compatible adapters` in
  `scripts/__tests__/dependency-tooling-security.test.mjs` and
  `portable locked install resolves only patched Multer copies` in
  `server/__tests__/dependency-media-security.test.ts`.
  The npm clean-install logs report `E403`, `Blocked by Security Policy`,
  for Vite `7.3.7`. Root and artifact dependency manifests/locks and those
  two tests are unchanged by this repair. This is an external package-access
  blocker, not permission to change dependencies or skip/waive checks.
- Whole-step release-contract run
  `db9feeb1-2bb3-423d-a83d-ba24a38db83d` executed
  `npm run test:managed-clerk-release-contract` and exited **0**, without
  filtering out any of its constituent tests. It includes every guard in the
  requirement map. As a step diagnostic its administrative run state remains
  INCOMPLETE, not a substitute for the full tier.
- `gate:merge-guard` reported READY; whitespace and shell syntax checks passed.
  Public preview rendered. No signed-in UI was verified.

Delivery assessment: implementation and detecting guards delivered; overall
validation **BLOCKED** on the package service's Vite download denial. Resolve
that access policy or authorize an independently scoped dependency repair,
then rerun the unchanged full bound tier. Do not mark the two install failures
as passing merely because release-specific checks pass.

Baseline catalog was valid and empty at admission. Separate verification was
not selected. Production data, deployment and signed-in UI are outside this
script-only repair and were not exercised.
