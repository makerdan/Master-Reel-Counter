# Live photo registration across tabs

## Original scope and admission (revision 1)

- Pure browser regression coverage for unchanged product behavior; no product,
  claim age, retry, storage, deployment or workload changes.
- Specification: `docs/plans/live-photo-registration.spec.json`.
- Provisioned identity: `46357719-5c74-4a8f-912a-758a27be4fc9`, revision 1;
  sealed plan hash `22afa53c420b5511567b71a35c640339b9a6a954c19ef94c5ccfce6cef49ba55`.
- Pre-implementation `gate:guard -- --tier test-heavy`: ADMITTED.
- Unified contract: `adf23227add37a8fe513f7907baacfbe63cc9c5cf1eb1bed1b6aaa27401657b5`;
  Regression Guard: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Baseline catalog inspected: one non-ignored intermittent watch for settings
  restoration in another case of this suite. No ignored or owned baselines.
- Retain the existing trace and atomic claim/recovery helpers: they exercise
  the actual boundary without introducing another harness or synchronization layer.
- The supplied design/plan already specifies the barrier, scope and acceptance.
  No new design decision or independent verification was selected.

## Requirement map

| Requirement | Planned guard | Actual delivery | Evidence / disposition |
| --- | --- | --- | --- |
| R1: Exclude another live tab during persisted-upload registration | Self-satisfying browser test | `tests/mobile-photo-upload.spec.ts`, `two live same-account tabs respect a persisted-upload registration claim` | Holds only first POST registration; proves real upload path persisted and no API photo before release. Second live same-context page completes real recovery and atomic claim attempt; unchanged fresh claim, owner, key and path; no competing upload or registration. Release must yield one API photo with original key/path and both queue views empty. Bound execution recorded by gate history. |

The barrier continues the original request to the real endpoint; authentication,
storage upload, IndexedDB, recovery, claim transactions and registration are not
replaced with fake successful responses. The test never ages the claim.
The existing trace also checks path persistence before registration and deletion
after the registration response.

## Detection argument

If recovery releases a fresh persisted-upload claim, the competing claim either
succeeds, changes its timestamp/state, or allows another registration. Each fails
an explicit assertion before release. A second byte upload, missing original key,
wrong saved path, duplicated photo, or uncleared queue also fails after release.
This is executor reasoning, not a claimed executed product mutation.

## Validation

Bound tier: `test-heavy`, unchanged `docs/validation/manifest.json`.
Use `TASK_ID=46357719-5c74-4a8f-912a-758a27be4fc9` and
`TASK_PLAN_FILE=.local/tasks/46357719-5c74-4a8f-912a-758a27be4fc9.md`
with `npm run gate:run -- --tier test-heavy`.
Observed results are retained in the gate's revision/workload/target-bound history.
No PASS is asserted before completion of that workload.

Focused diagnostic `7d17a983-b049-4f81-b80a-7a7bb68adc54` executed the new
Chromium case once and passed: one selected, one executed, one passed, zero
failed/skipped/cancelled. Typechecking completed within that supervised route.
Cleanup was confirmed. The filtered diagnostic is SUCCEEDED, not a full-tier
PASS; its expected overall INCOMPLETE exit does not indicate a failed assertion.

## Full validation result and scope stop

Full bound run `3a450afa-8025-4b4c-b19f-9ee8e6eaa040` finished **FAIL**:
all 18 preceding non-browser steps passed, then browser-tests reported
259 passed, 4 failed and 2 skipped. The new persisted-upload registration test
passed again. The run was not timed out or interrupted; cleanup was confirmed.
Workload hash: `2e719de508c6cb6ecb2776ba0a18be40f2243ec75132ccd358eca3ab0da13840`.
Tested target: HEAD `d3b1227e887211ead0e3d965b2bc4a35cd854c88` plus
files hash `8ca7b9f59ebbc85f1f1f6d036c1b4528914dcd48a0c75b73465b908b417e93ff`.

All failures are in unchanged `tests/dashboard-actions.spec.ts`:

- `individual completion honors a saved unassigned photo decision after reload and reopen`
- `sessions without unresolved detail photos complete without a review prompt`
- `completion remains possible while a linked photo is still unresolved`
- `completion review opens the existing editor to assign a detail photo pin`

Each expected a `completed` session badge but observed `active`.
Supported isolated diagnostic `9111fe29-ad90-4e40-9f60-174dce8a94ed`
selected the three titles containing `completion`: all three failed again;
the additional selected bulk-completion control passed.
Diagnostic `712a12db-439a-435e-ac7f-50d9f23fea84` selected the remaining
`sessions without unresolved detail photos complete without a review prompt`
case and failed again. These are persistent failures, not passing intermittent
retries. An initial combined selector was rejected before dispatch for invalid
selector length; the supported shorter selections above actually executed.

The dashboard tests and dashboard product files match HEAD, whose latest commit
introduced the detail-photo completion flow. This task changes only a later
browser case and its admission/delivery records, not dashboard behavior, shared
fixtures or configuration. No ignored baseline was added, no full-tier PASS is
claimed, and no unrelated product repair was attempted.

Per the approved test-only scope, stop for scoped approval before repairing
dashboard completion. The guard itself is delivered and observed passing, but
the task remains incomplete because required full validation failed.
`git diff --check` and the registry merge guard passed.
The public signed-out preview rendered; it is not evidence of authenticated
dashboard completion. Local WebKit remains outside the enabled browser matrix.
This results-only handoff update does not claim that its new documentation bytes
were part of the earlier measured target.

## Authorized dashboard repair (revision 2)

The owner answered **Authorize dashboard repair** to the scoped question after
the four reproduced failures. Before product changes, supported `gate:amend`
retained the identity and `test-heavy` binding and sealed revision 2 with plan
hash `c49a5a0556989260a9fb855113f3972a9cd8390a7a60e6e56fa3a150dfd3a671`.
`gate:guard` returned ADMITTED for revision 2.
The classification is now **normal / material**, covering the added session
data-integrity/concurrency repair as well as the original registration guard.
No deployment, migration, upload-claim/retry or workload changes were authorized
or performed.

### Cause and implementation

Browser diagnostic `eb79c660-9977-4914-b607-cde0a082c29b` explicitly observed
HTTP 409 `SESSION_VERSION_CONFLICT` completing a fresh session with no competing
writer. PostgreSQL timestamp defaults retain microseconds, while the Date-based
API version retains only milliseconds; exact timestamp equality rejected that
round-tripped version.

`server/storage.ts` compares the CAS token at client-visible millisecond
precision. Both normal and CAS session content updates atomically issue a
strictly newer millisecond version using the greater of current UTC time and
the stored visible version plus one millisecond. This is necessary alongside
the precision correction: merely truncating the comparison would allow two
writes to consume the same visible version. Ownership checks and conflict
responses remain unchanged.

| Requirement | Guard and actual delivery | Evidence |
| --- | --- | --- |
| R2: valid dashboard completion, without stale/concurrent overwrites | `server/__tests__/routes.test.ts`, `session versions round-trip database precision and reject stale concurrent updates`: isolated PostgreSQL schema with a deterministic microsecond timestamp ahead of the clock; real storage updates accept its serialized version, issue a newer version, reject stale tokens, admit one concurrent writer, and invalidate old versions after a non-CAS write. | Full registered unit step diagnostic `6f915eeb-3c92-49e8-92a4-cf4ba1d69e89`: PASS step, 480 passed, zero failed, two skipped; overall INCOMPLETE by diagnostic design. |
| R2: dashboard success paths actually persist | `tests/dashboard-actions.spec.ts`: existing four individual completion cases plus bulk control. The empty-session case now explicitly requires a successful real PATCH. Reopen waits for mutation/refetch and actual menu-lock release; pin-link assertion matches the existing `Detail of P035` badge and checks its `Pin P035` title. No UI copy was changed. | Diagnostic `81cf833e-047c-495f-914f-d79e7706bac0`: five selected/executed/passed, zero failed/skipped/cancelled; SUCCEEDED, not a full-tier PASS. |
| R1: registration exclusion remains intact | Original persisted-upload registration browser guard retained unchanged. | Rechecked by the fresh complete bound tier below, rather than treating earlier evidence as a substitute for the repaired target. |

The first focused Node selection reported one failing case but could not produce
complete structured runner evidence (`20126ad7-5d53-48d4-9a7a-47f03780637a`);
it is not claimed as accepted case-level red evidence. The subsequent entire
registered unit step is the passing execution evidence.
Intermediate browser run `e9994e28-9ae5-4c08-a410-04d2e3257ab3` passed the
empty/unresolved/bulk cases and exposed the previously unreached menu lifecycle
and incorrect badge-text assertion. After correcting those test boundaries,
all five passed as recorded above.

The preview workflow restarted cleanly after the backend batch and its public
landing page rendered. Signed-in completion is established by the real browser
cases, not that signed-out screenshot. Independent review was not selected.

### Fresh full-tier validation

Run the same admitted `test-heavy` workload from the start for the revision-2
target. The earlier revision-1 failed run and filtered diagnostics cannot
substitute for a full-tier result; no steps or failures are waived.

**Final observed result: PASS.** Full bound run
`06e34aca-e8af-4fb8-9f3c-85fa99ae830a` executed revision 2 on
2026-12-04 from 13:02:30 to 13:31:33 UTC. All 19 steps passed, with no
unreached steps, interruption or unconfirmed cleanup. Browser tests reported
263 passed and two skipped, including the registration-phase live-tab guard
and dashboard completion cases.

The measured target was HEAD
`b99c7c187f2ae9d6f317f1a9239f92d4193b4434` plus working-tree fingerprint
`0ae202dccc096b1088c330a30bfbe1c92577f5187bb1f0db2e1a871d0301c1e2`;
the before/after fingerprints matched. The supported registry retains the
run and its observations under the admitted task identity. R1 and R2 are
delivered with passing full-tier evidence. No baseline failure was waived.
This final results-only addition was written after the measured run and does
not claim its own new documentation bytes were part of that target.
