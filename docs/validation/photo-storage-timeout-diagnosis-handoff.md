# Photo storage timeout warning investigation

## Scope and revision

Investigation only; no application serving, timer, fallback, storage, schema or
queue behavior changed. No production blobs read, uploads made, objects deleted,
or deployment requested. Separate independent verification: **not selected**.

- Assigned task: 1266.
- Stable admission claim: `photo-storage-timeout-diagnosis-1266`.
- Local identity: `05828887-c5c7-4a79-9dcb-b9a0c02a6a85`, sealed revision 1.
- Plan: `.local/tasks/05828887-c5c7-4a79-9dcb-b9a0c02a6a85.md`.
- Plan SHA-256: `d6edc24b30a3c434f8441cf42a89f05f365f47a86c1e66cbe8941adb2b2543a2`.
- Unified contract: `93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525`.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Bound tier: `test-heavy`; workload fingerprint
  `d9b654774ecfcc51e5478756da4a6687b7b7be684718a3b8b77f006fcec8642a`,
  `docs/validation/manifest.json` (1,020,000ms).
- Source HEAD at investigation: `8e76e496a99672050baa41fd30a378a6537b2ff0`.
- Unchanged `server/routes.ts` SHA-256:
  `46ad0ef5153b7fc0ba6a06fbd588f56a261aee0bba7f670e2dd83831301699ac`.
- Preflight: `gate:new` provisioned/sealed; `gate:guard --tier test-heavy`
  returned **ADMITTED** before fixture edits or validation. Baseline catalog
  parsed successfully and contained no records; no exclusions added.
- Classification: non-material verification only, self-satisfying diagnostics.

## Production evidence boundary

The assigned incident context reports 38 warnings on 2026-11-27,
19:42:43–19:48:11 UTC. Those historical logs were not independently recollected
here and do not identify an object associated with the pending Test 003 image.
The deployment metadata query confirmed an existing successful, public autoscale
deployment. A separate read-only history query returned latest successful build
`0c1eeb3a-a506-4940-8077-c8c025ff3efa`, created 2026-11-10T22:00:25.422Z and
updated 22:04:48.670Z; the preceding successful build was on November 9.
Neither response supplied a source commit or historical request correlation.
The build identity alone cannot prove that these workspace route bodies were
deployed. The public logged-out landing page also rendered normally; no protected
photo was accessed through that observation.
Thus this report proves workspace behavior, **not**
which source revision emitted the historical warnings or which requests failed.
No production object was fetched to bridge that gap. Production latency,
provider-error rate, incident-specific missing bytes and upload causality remain
unverified; there is no basis to call these 38 genuine provider timeouts.

## Requirement-to-evidence map

| Requirement | Planned / actual evidence | Result and limitation |
|---|---|---|
| R1 Warning authenticity | `server/__tests__/routes.test.ts`, `photo storage timeout diagnosis with isolated route and internal reads`, invokes `photo-storage-timeout-diagnosis.test.ts`. TypeScript AST extracts the unchanged route and loader bodies; controlled timer records the exact 5000ms schedule. Fast true, false and rejected promises complete before firing that scheduled callback. Actual real-clock stalled promises exercise both boundaries. | Initial 19 scenarios and final 28 scenarios asserted successfully, including late warnings after cloud/local success and immediate missing/error outcomes. Diagnostic aggregates remain **INCOMPLETE**, not admitted diagnostic success: the runner rejects imported native case attribution, including pre-existing helper cases filtered out of the selected case. Final native entry-file case passed; final evidence below. |
| R2 Protected read / fallback | Extracted `/uploads/:filename` handler mounted on an isolated loopback Express HTTP server; synthetic authenticated owner and controlled access decision, isolated cloud streams, temporary local files. Internal loader tested with bounded and unbounded reads; no real cloud client used. | Cloud true → cloud bytes; false/reject/stall → local bytes if present, else protected HTTP 404 or internal `ENOENT`. Controlled denied session returns 403 before any provider check or timer. This is a handler-boundary fixture, not real Clerk middleware verification. Real-clock stalls wait about five seconds. Pending provider work is not cancelled; late true cannot change the already chosen fallback. |
| R3 Defect and next action | The outcome matrix below and two separate minimal repair proposals, each with a detecting boundary assertion. Existing browser handoff case is `tests/mobile-photo-upload.spec.ts`, “hands a captured photo to Photos Reel and reloads its protected image”. | Confirmed misleading warning and conditional false-not-found behavior in workspace, not a diagnosed production upload loss. Protected handoff actually passed on mobile Chromium in its isolated browser diagnostic. Full bound workload failed at two sandbox dependency checks; no failure was ignored. |

## Controlled outcome matrix

Both bounded and unbounded internal reads follow the same existence decision.
The HTTP fixture serves distinguishable `cloud-bytes` / `local-bytes`; it tests
actual HTTP status and body, not merely the selected Boolean.

| Existence outcome | Local copy | Protected HTTP | Internal read | Warning |
|---|---|---|---|---|
| Fast true | either | 200 cloud bytes | cloud bytes | Misleading warning at five seconds, after completion |
| Fast false | present | 200 local bytes | local bytes | Misleading timeout warning at five seconds |
| Fast false | absent | 404 | `ENOENT` | Misleading timeout warning at five seconds |
| Immediate rejection | present | 200 local bytes | local bytes | Misleading timeout warning at five seconds |
| Immediate rejection | absent | 404 | `ENOENT` | Misleading timeout warning at five seconds |
| Unsettled for five seconds | present | 200 local bytes after deadline | local bytes | Genuine deadline warning |
| Unsettled for five seconds | absent | 404 after deadline | `ENOENT` | Genuine deadline warning, but not proof of missing cloud bytes |
| Access denied | either | 403 before storage | authorization belongs to callers | No existence timer |

The real-clock fixtures leave existence unresolved across the actual deadline,
then resolve true after the response/read failure. No cloud read starts from
that late result. Fast cases use a controlled scheduler, not measured cloud
latency; this deliberately separates timer lifecycle from provider speed.

## Read-path trace and user effects

- `/uploads/:filename` validates filename, authenticates and checks approval,
  then checks photo session ownership/collaboration or the requesting user's own
  avatar/logo association before cloud/local bytes are selected.
- `/objects/uploads/:filename` redirects to that protected route after its own
  authentication, approval and filename validation; other object namespaces
  are denied. `object_storage/index.ts` is only a re-export boundary.
- Cloud true selects a read stream and private/no-store headers. Fast success
  does **not** clear the warning timer. A late warning does not retroactively
  alter a successful response.
- False, rejection and deadline all reach the same local fallback; local absence
  yields a 404 with “File not found” and “may still be uploading or was moved”.
  An existing cloud-only photo whose existence lookup exceeds five seconds can
  therefore fail to display. This does not imply its bytes were deleted.
- `loadPhotoBuffer` has the same race. With a size bound it uses
  `readBoundedScanImage`, otherwise cloud `download()` / local `readFile()`.
  Read stream bounds are separate from this existence deadline.
- Authorized photo/session label scans and pixel sampling call this helper.
  Missing local bytes can surface as their existing analysis/sampling failures;
  catch paths generally respond 500 for ordinary filesystem errors. This
  caller-to-HTTP mapping is source-traced, not a full endpoint runtime fixture.
  Avatar/logo and detect-received callers also exist; optional PDF-logo download
  behavior and downstream stream failure teardown were not exercised or repaired.
- The separate `ObjectStorageService` public/entity existence methods do not
  contain this warning race; do not generalize this diagnosis to every GCS read.

## Confirmed defects and smallest separate repair proposals

1. **Misleading timeout warnings (Low; verified workspace defect).**
   Both `Promise.race` branches retain the five-second timer after true, false or
   rejection wins. Save its handle and clear it in `finally` around the existence
   race at both sites, preserving the existing deadline and fallback behavior.
   Detecting assertion: complete true/false/reject before deadline, advance past
   5000ms, assert zero timeout warnings and zero retained timers; an actually
   unsettled existence check must still warn once and select fallback.
2. **Unknown availability mislabeled missing (Medium; conditional workspace defect).**
   Deadline/error plus no local copy currently returns 404 although cloud
   existence is unknown. Preserve separate found/missing/unavailable outcomes;
   continue authorized local fallback, but return a temporary-unavailable result
   when provider error/deadline and absent local copy coincide. Keep a confirmed
   false plus absent local copy as 404. Detecting assertion: late provider true
   after deadline cannot produce a definitive missing-object response; cloud
   errors and timeouts get a bounded 503 while true/false/local/auth cases retain
   their intended results. Internal consumers need an explicit unavailable error
   and intentional existing endpoint mapping, rather than fabricated `ENOENT`.

Do not extend these repairs to new retries/telemetry, writes, optional logo reads
or stream teardown. Those are different scopes.

## Resource consequences and limits

The uncancelled timer retains its callback and referenced filename/key until
five seconds, and emits one avoidable log per race even on a successful lookup.
The fixture confirms a pending provider promise survives the race deadline;
`Promise.race` supplies no provider cancellation. It does not establish socket
leaks, real transport duration, memory exhaustion, repeated SDK retries or
production concurrency. No unhandled-rejection claim is made: the raced promise
has handlers. Real downstream transport cancellation is deliberately left
separate from the already scoped stream-teardown work.

## Validation record

Common context:

```sh
export TASK_ID=05828887-c5c7-4a79-9dcb-b9a0c02a6a85
export TASK_PLAN_FILE=.local/tasks/05828887-c5c7-4a79-9dcb-b9a0c02a6a85.md
npm run gate:run -- --tier test-heavy --step unit-tests \
  --file server/__tests__/routes.test.ts \
  --pattern '^photo storage timeout diagnosis'
npm run gate:run -- --tier test-heavy
```

Initial diagnostic run: `fbff70e2-837b-46ed-8dea-4476f3ecf03c`.
Native case evidence recorded all 19 scenarios and root case passed. Its
aggregate outcome remained INCOMPLETE due to imported subtest attribution,
so it is not presented as a successful guarded diagnostic or full-tier pass.
Final fixture retains only the entry-file native case and includes the
unbounded internal-read branch as well.

### Observed final outcomes

All final runs below used sealed revision 1, the source HEAD above, and unchanged
target fingerprint
`7d3c62df727576c47509e1185632ffa7213f88c85f17d9a1366b1a0db9b7cee4`.
The dependency-lock fingerprint was
`49d6dfb81eb9365949692838a80d65efb2d404b9a56c8b6d182862f7063c0bed`.
Their supervisors confirmed cleanup and no source changes during execution.

| Run | Observation | Assessment |
|---|---|---|
| `e199aa88-122d-418b-85be-a79e8a690ca3` | Selected photo diagnostic native case passed, covering 28 scenarios: 9 protected HTTP, 8 bounded internal, 8 unbounded internal and 3 real-clock stalls. | Overall INCOMPLETE / `EVIDENCE_UNAVAILABLE`: existing imported helper case filenames, even filtered cases, violate the diagnostic runner's entry-file-only evidence rule. Actual native root execution passed, not a successful aggregate or full tier. |
| `8bb8a8a2-ed62-478f-9bca-dabf7cd4322c` | Complete required `gate:run --tier test-heavy`: startup, startup-boundary tests, audit, schema, migration, release-schema, workspace-skill, compiler, storage lint, port scan and storage-lint contract all passed. Unit stage: 437 tests, 434 passed, 2 failed, 1 skipped. | **FAIL**, stopped at `unit-tests`. Vite HMR/recovery, serial lock, port harness, manifest parity, nested-tier, collision smoke and full browser workload were NOT_REACHED. No full-tier PASS. |
| `60dd7f21-988e-49c5-a7a2-bfea0feda32a` | Guarded whole `server/__tests__/routes.test.ts` diagnostic: process exit 0; all 266 native case/suite records passed, including the 28-scenario photo diagnostic; no native failed/cancelled records. | Overall INCOMPLETE / `EVIDENCE_UNAVAILABLE` due to imported helper file attribution. This is supporting execution evidence, not a replacement full-tier pass or proof that the earlier failures were intermittent. |
| `f370482b-a4e2-4a56-bfdc-d9b62ab649e5` | Guarded `browser-tests` selection of the existing protected handoff case: mobile-chromium, attempt 0, one executed and passed, none failed/skipped/cancelled. | Diagnostic **SUCCEEDED**. Overall INCOMPLETE by filtered-run design. The case actually checked successful protected GET, decoded 37×23 image, another successful GET after reload, saved metadata persistence, and exactly one upload/registration. No local WebKit/full-matrix claim; WebKit remains CI-only. |
| `a630e870-606c-4b9c-8456-31db4271559e` | Guarded `unit-tests --file scripts/__tests__/dependency-tooling-security.test.mjs`: 27 executed; 25 passed, 2 failed. | Diagnostic **FAILED**, reproducing the sandbox dependency checks below without running the photo fixture. |

Run records and native case evidence are retrievable under
`.local/failure-gate-unified/runs/<run-id>.jsonl` and diagnostic
`<run-id>.tests.json`; bounded run summaries live under the adjacent `summaries/`
directory. These are local generated records, not bulk-committed task archives.
The complete-tier run retains only an 8000-character output tail, which omitted
its failing assertions; the later file diagnostic established their case names.

### Outstanding validation failures

Both reproduced in `scripts/__tests__/dependency-tooling-security.test.mjs`:

1. `artifacts/mockup-sandbox/ lockfile and installed copies exclude all active assigned vulnerabilities`
2. `sandbox Vite, CSS and Babel consumers resolve patched dependencies`

The registered diagnostic reports real executed failures, not mere discovery.
Their tests, sandbox dependency definitions/lockfiles, and application source
were untouched by this task. The isolated dependency diagnostic does not import
the new photo fixture. This narrows the failure boundary to sandbox dependency
validation, but does not supply an ignored baseline, authorize dependency
repairs, prove a specific vulnerable package from a case name, or make the
required full run successful. No baseline was added and no failure was waived
or self-classified away. These dependency failures belong with the existing
dependency-repair work, not speculative photo changes.

### Delivery disposition and next action

The diagnostic findings, authorized protected reload observation, and smallest
repair proposals are delivered. **Local completion assessment remains FAIL**
because the required full `test-heavy` run failed; later guarded diagnostics
cannot replace it. The task is not represented as validation-complete.

Two complete unadmitted repair drafts were proposed through the dedicated
follow-up route: stop misleading warnings and distinguish unavailable/missing
photos. They do not overlap write, stream teardown or optional-logo work and
are not implementation authorization.

Next: resolve the two named sandbox dependency checks under the existing
dependency-repair scope, then rerun the complete bound tier for this same
identity and sealed revision after verifying context. If an authorized owner
instead chooses to close the investigation without passing validation, use
explicit administrative closure, not a claimed PASS. No gate, dependency or
application repair was made to force acceptance.

Only this final documentation update followed the executed target; no executable
source or test code changed after those observations.

## Owner-directed administrative closure

On 2026-11-29 the owner explicitly directed that assigned task #1266 be marked
complete without another validation run, and requested a rewritten follow-up
plan and new task. This is administrative closure only, **not a PASS**. The
recorded required `test-heavy` outcome above remains FAIL, and no validation was
rerun for this closure. The new reviewable plan is
`.local/tasks/photo-storage-timeout-recheck.md`; it preserves the failed
validation evidence and requires fresh admission before any future workload.
