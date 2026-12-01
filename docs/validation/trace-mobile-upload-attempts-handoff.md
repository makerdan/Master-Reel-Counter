# Mobile upload attempt tracing

## Context

- Assigned scope: Trace Mobile Upload Attempts (1292), current assignment;
  no cancellation or supersession was supplied.
- Local task: `601571ba-f9d5-41bb-838e-ae6a229a1149`, current revision 3.
  Revisions 1 and 2 and their outcomes below are preserved, not overwritten.
  Current sealed plan hash:
  `67582fb62318092f34b6db0b9f47d158eb3cf93f174985f1154fb8476f0d5dd0`.
- Unified package: `93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525`.
- Regression Guard package: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`;
  normal material declaration retained because the authorization permits a
  product repair, although the delivered changes so far are test-only.
- Initial HEAD: `c6671b69dea740acf5ce7d9ae3e8511cf75c3e23`.
- Workload: `test-heavy`, 2,040,000 ms, hash
  `2e719de508c6cb6ecb2776ba0a18be40f2243ec75132ccd358eca3ab0da13840`.
  `gate:new` and `gate:guard` admitted the current scope before test changes.
- Baseline catalog was valid and empty. No ignored failures.
- Related investigation coordinated by reading the available
  `photo-upload-rate-limits-handoff.md`. Its production findings remain
  historical evidence, not an explanation of these requests. No production
  calls or repeat rate-limit investigation.
- Independent verification: not selected.

## Design and boundaries

Retain the existing browser multipart upload, authenticated server admission,
IndexedDB ownership/claims, persisted object path and idempotent registration.
The server has a single image admission slot, so different claimed photos can
collide. This is not evidence that the same photo was claimed twice.

Do not add chunking, a new upload protocol, production telemetry or a queue
coordinator. Rejected alternatives: changing client retries/server limits
(excluded and not justified by these reports); accepting three requests
unconditionally (cannot distinguish retries from duplicates).

The test observer records file SHA-256, page/context label, upload outcomes,
queue transaction commits, claim/wait/path transitions, registration keys and
photo IDs. It retains neither image bytes nor credentials. Existing authorization,
content limits/validation, protected serving, upload intents and orphan cleanup
are unchanged. This is scoped recurrence coverage, not an upload security audit.
No production, deployment, catalog, auth, retry-policy, timeout, manifest or
validation workload changes are included.

## Requirement map

| Label | Planned recurrence / expected result | Delivery | Status |
| --- | --- | --- | --- |
| R1 | Two restored photos must not have unexplained duplicate attempts; exactly one registration per capture; queue clears | `tests/mobile-photo-upload.spec.ts` named durable case and `tests/mobile-upload-trace.ts`: seeded queue IDs/keys/digests and fresh aged claims; every upload mapped to capture; repeats require a preceding 503/429 and committed wait/release; path persisted before one registration; delete after response; final queue empty | PASS in focused diagnostics and final combined-source browser run |
| R2 | Two collaborators' uploads overlap without duplicates, incorrect attribution or lost state | `tests/multi-user-photo-concurrency.spec.ts` named case and observer: both distinct contexts held until explicit release and queue snapshot; response accounting uses real browser request identity, not unfinished route-handler tails; per-capture identity/retry/registration/deletion assertions plus existing distinct shared photos, pins and entries | PASS in focused diagnostics and final combined-source browser run |
| R3 | Full current bound tier is recorded independently of diagnostics | Exact commands below, unchanged heavy binding; outcome records retained by the gate | Latest revision-4 run finalized FAIL: 18 non-browser steps passed, 233 browser passes and one different Review-tab assertion failure; native completion remains pending |
| R4 | Approved preservation assertion must reflect unchanged authorized workload without weakening checks | `scripts/workspace-skill-sync.test.mjs`, preservation case: only expected manifest byte hash updated; exact hash and separate budget/step checks retained | History comparison PASS; isolated confirmation PASS; full-tier step PASS |
| R5 | Approved cooldown-test correction must enforce the existing delay and preserve one capture | `tests/mobile-photo-upload.spec.ts`, controlled-429 case: real 429, controlled browser time up to deadline minus 1 ms, unchanged durable identity/bytes, no early retry/registration, real successful upload/one registration/empty queue afterward | PASS in focused diagnostic and final combined-source browser run |
| R6 | Queue reconciliation fixture must not rely on app startup to create stores or swallow setup errors | Named reconciliation case: intercepted empty same-origin document, fresh test-owned DB, real queue schema initialization, rejecting asynchronous seed errors, unchanged original ownership assertions | Negative control proved missing-store failure; fixed exact case passed in focused diagnostic and full revision-4 browser run |

## Initial diagnosis

The two named cases already count successful writes separately from raw
attempts in the initial checkout. Their current assertions do not explain
which capture retried or prove the previous response on that capture.
The collaborator handler also automatically releases on the second arrival,
then the test releases the same promise again. This prevents an explicit
observation of both held requests. It reads the response in an async route
continuation tail, yet asserts the accumulated responses from the main test.
These are confirmed observation/ordering gaps; neither establishes a product
duplicate. The delivered fixture retains overlap but releases only after
capturing both claimed queue identities, and accounts from response listeners.

The supplied historical diagnostic IDs are user-reported context. Their raw
artifacts were not assumed available. A current passing retry does not prove
historical provenance or explain a particular old third request.

## Commands and observed results

All commands retain:

```sh
export TASK_ID=601571ba-f9d5-41bb-838e-ae6a229a1149
export TASK_PLAN_FILE=.local/tasks/601571ba-f9d5-41bb-838e-ae6a229a1149.md
npm run gate:guard -- --tier test-heavy
```

Managed workflows were not started before initial browser dispatch; the
browser wrapper owns its temporary database/server and cleanup.

1. `npm run gate:run -- --tier test-heavy --step browser-tests --file tests/mobile-photo-upload.spec.ts --pattern 'converts, uploads, registers once, and clears the durable queue'`
   — initial diagnostic `85e6fea5-e816-4ae5-bc65-92f3de79b48e`:
   one executed, one passed, cleanup confirmed. Target files hash
   `65f779b0a8d5d16265887352a4182b6603a074e3687662df9429edffeecdc357`.
   Diagnostic SUCCEEDED; overall INCOMPLETE by design, exit 1, not full-tier PASS.
2. `npm run gate:run -- --tier test-heavy --step browser-tests --file tests/multi-user-photo-concurrency.spec.ts --pattern 'two collaborators overlap Mobile Flow uploads and preserve shared photo and pin state'`
   — initial diagnostic `92b19c79-6ae4-4a13-86aa-eebe545de619`:
   one executed, one passed, cleanup confirmed, same
   target files hash. Diagnostic SUCCEEDED; overall INCOMPLETE by design.
3. Tracing iterations using the same exact selectors:
   - Durable `ed08fea7-6060-41a5-9ee4-fd8556f4a881`: one passed,
     compiler and cleanup passed. The first observer used in-memory attachments;
     the diagnostic reporter omitted those bytes, so no request chronology is
     claimed from that output.
   - Collaborators `618560de-40c4-4323-a4b6-451377e86192`: one passed,
     compiler and cleanup passed. Real file attachments retained. Editor 200;
     owner 503 then 200; both registered once. A late `requestfailed` event
     followed the valid owner 503 because its unused response body was aborted.
   - Durable `75491062-2538-4652-89a5-25db365b6656`: **FAIL**, test's existing
     30-second timeout. Network trace still showed 200, 503, 200 and two
     registrations. The observer's newly added `response.finished()` wait on
     an unconsumed busy body did not resolve before timeout. Removed that
     observer-only wait; did not change product behavior or any time budget.
   - Final durable `3edc68da-a817-49a2-a394-4f96fa57f23c`: **one executed,
     one passed**, compiler and cleanup passed.
   - Final collaborators `087a0ea9-83b2-4a53-8975-7c643a30311a`: **one executed,
     one passed**, compiler and cleanup passed.
   - Both final selectors tested files hash
     `a0d2a6aaba59dbbf6e72deafd2b439f11855ef95bc637abe453d8b24efab5191`
     at the starting HEAD above. These diagnostics are SUCCEEDED but overall
     INCOMPLETE by design, never a full-tier PASS.
   Each test writes `mobile-upload-attempts-*` JSON under the ignored
   `test-results/playwright-artifacts` directory, including on failure.
   Final request/queue chronologies were copied before the next browser launch
   into `.local/failure-gate-unified/upload-traces/durable-final/` and
   `collaborators-final/`, alongside the existing gate evidence. Console
   summaries are emitted for ordinary reporters, but this diagnostic reporter
   does not forward test stdout. The retained JSON files, not console summaries,
   supply the request chronologies.
4. `npm run gate:run -- --tier test-heavy` — full unfiltered workload
   `23925928-ca5a-4f75-b699-dbe954dc4690`: **FAIL** at
   `workspace-skill-contract`; cleanup confirmed. Before/after files hash
   `2158871a336cf0c6b0e7d87336ab82bda2e1d94726bc25beb598ce425ffaf3d5`
   matched; same HEAD, revision 1 and unchanged workload hash/budget.
5. Required isolated diagnostic:
   `npm run gate:run -- --tier test-heavy --step workspace-skill-contract --file scripts/workspace-skill-sync.test.mjs --pattern 'all unrelated scripts, validation order/budgets and private-state ignore bytes are preserved'`
   — `10592090-e234-4083-987d-b590312a3204`: **FAIL**, one selected,
   one executed, one failed, 17 filtered; cleanup confirmed and unchanged target.

## Negative-control reasoning

An extra upload after success, simultaneous extra upload without a prior
response, missing/failed response, changed file bytes, unknown capture, extra
registration, changed key/path, missing persisted path or undeleted queue
record fails the observer assertions. A genuine busy retry can pass only for
the same capture digest with a prior observed 503/429, a persisted release/wait
and one eventual successful byte upload and registration. These are executor
coverage assessments, not claims of executed mutation testing.

## Final focused request attribution

All times below are browser/host epoch milliseconds from the retained trace.
Queue IDs equal registration keys in these fixtures. Neither digest nor
filename is used as registration authority.

### Durable restoration, one replacement browser page

Both initially in-flight records were aged by the existing fixture, then
restored. No upload was observed during the fresh-claim interval. Recovery
committed both releases at `1795971000827`, then independently claimed the
PNG-derived record at `1795971000835` and the JPEG record at `1795971000837`.
Both multipart filenames were `mobile-source.jpg`, but their digests differed:
PNG-derived `ae1d86c4…cc44578`, JPEG `6f63951d…088fac`.

| Attempt | Capture / registration key | Start | Response | Transition |
| --- | --- | --- | --- | --- |
| 1 | PNG `1795970989646-o8jazi` | 1795971000840 | 200 at 1795971001076 | Path `/uploads/168b232f-9c79-4f83-a19e-4952273c9e04.jpg` committed at 1795971001078; registration POST at 1795971001079 returned photo 1 at 1795971001113; deleted from queue at 1795971001121 |
| 2 | JPEG `1795970989663-jkuf50` | 1795971000842 | 503 at 1795971000860 | Claim released and wait count 1 committed at 1795971000861, deadline 1795971001521; no path or registration yet |
| 3 | Same JPEG key and digest | 1795971001533 | 200 at 1795971001723 | Reclaimed at 1795971001529, after deadline; path `/uploads/7510bcf3-d927-4b41-98c3-8896e3f8afa8.jpg` committed at 1795971001725; registration at 1795971001728 returned photo 2 at 1795971001761; deletion at 1795971001764 |

The context-level counter observed three requests, exactly matching three
responses. They were not three writes: two different queue claims overlapped,
the second met the busy slot, and the third was that capture's allowed retry.
Both stable keys appeared once in the API photo rows; queue and UI cleared.

### Collaborator overlap, independent owner and editor contexts

The barrier counted two distinct pages and remained held until each context's
one in-flight capture was snapshotted. Only then did the test release uploads.

| Context / attempt | Capture / registration key | Start | Response | Transition |
| --- | --- | --- | --- | --- |
| Owner 1 | `1795971058048-j0kw46` | 1795971058083 | 200 at 1795971058516 | `/uploads/83a5b3b6-d395-4614-9009-888854e6e006.jpg`; registration at 1795971058519 returned photo 1 at 1795971058543; queue cleared |
| Editor 1 | `1795971058047-q5liol` | 1795971058084 | 503 at 1795971058322 | Wait/release committed at 1795971058324, deadline 1795971059100, wait count 1; later unused response-body cancellation recorded separately |
| Editor 2 | Same editor key and digest `f20fb45d…95bc81` | 1795971059111 | 200 at 1795971059272 | Reclaimed at 1795971059107; `/uploads/0fcb863c-c9f4-482e-aedf-6e2a052ac70b.jpg` committed at 1795971059274; registration at 1795971059275 returned photo 2 at 1795971059306; deletion at 1795971059307 |

Three intercepted bodies corresponded to three actual requests, not a duplicate
listener or replayed `route.fetch`. In an earlier passing traced run the owner
instead met the busy slot. The actors can reverse; the assertion must follow
each capture's response history, not a fixed actor or a global count of three.
Both collaborators saw the same two distinct photos; existing shared pin,
entry, note, image and reload checks passed.

**Conclusion:** In both current reproductions the extra attempt was a valid
busy retry, with one successful write and one registration per capture.
No product defect or authentication cause was established. The repair is
limited to test observability/ordering and detecting assertions. This explains
the reproduced mechanism, not inaccessible historical diagnostic artifacts.

## Full-tier blocker and remaining decision

Full-run observations:

| Step | Outcome |
| --- | --- |
| startup-smoke | PASS |
| startup-smoke-boundaries | PASS |
| schema-check | PASS |
| migration-contract | PASS |
| release-schema-contract | PASS |
| workspace-skill-contract | FAIL: 17 passed, one failed |

Failing case:
`all unrelated scripts, validation order/budgets and private-state ignore bytes are preserved`
in `scripts/workspace-skill-sync.test.mjs`.

The assertion expects the manifest SHA-256
`4dc1ebecf9262b12003889a486073eb82a7dc4ceba0ed27c2a60b73a7411951f`,
but the actual file hashes to
`64199b599fd349c641ecc5cf2aa43ba87afd97931e386a6112ebeec67cc7f1b1`.
Read-only `git show HEAD:docs/validation/manifest.json | sha256sum` produced
that same actual hash at the starting commit. Both the check and manifest
are byte-unchanged from that commit (`git diff --exit-code HEAD --` on those
two files succeeded). This establishes that the mismatched pair was already
present in the starting checkout; it is not inferred merely from a passing
retry or an untouched filename.

The empty baseline catalog was not changed, no ignored baseline was invented,
and the full result remains **FAIL**, not waived or reported as PASS.
The isolated diagnostic confirms the same failing case. Updating this
preservation assertion or reconciling validation policy exceeds the current
upload-only repair scope. No expected hash, manifest, workload, budget,
timeout, CI configuration or gate code was changed.

Not reached in the full run: typecheck, storage-lint, port-reference-scan,
storage-lint-contract, unit-tests, vite-hmr-tests, vite-hmr-recovery-tests,
serial-lock-tests, port-authority-tests, manifest-parity,
nested-tier-regression, collision-smoke and browser-tests. The focused wrapper
did run the shared compiler checks and the two named browser cases; that does
not establish the complete tier or the CI-only WebKit matrix.

**State before the owner's amendment reply: incomplete, blocked on scope.** Smallest proposed
amendment: permit inspecting the approved manifest history and reconciling only
the stale preservation assertion if that history supports the current
workload, preserving all real workload/budget protections; then re-guard,
rerun that isolated check and the entire unchanged bound heavy tier. This is a
proposal, not authorization or a completed repair.

### Approved narrow amendment and reconciliation

The owner subsequently answered **“Approve the narrow amendment”** to the
scope question in the active conversation. Supported `unified-gate.mjs amend`
created revision 2 under the same task ID/tier, followed by `gate:guard` ADMITTED.
The workload hash and 2,040,000 ms budget remain unchanged.

Read-only history established the precise cause: commit `3fdfab1a` added only a
final newline to the manifest. The manifest at `8dbb3ea2`, when the preservation
expectation was last updated, has the expected old byte hash. A Node assertion
confirmed the current manifest is exactly those historical bytes plus `\n`,
and separately deep-compared the parsed JSON objects for equality.
Thus no step, order, command or budget changed. This is evidence of a formatting
delta, not authorization inferred from a merely successful hash replacement.

After amendment/guard, only the expected manifest byte hash and a short cause
comment were changed in the preservation test. Its exact-byte rejection,
other file hashes, explicit heavy budget, registered steps and CI-budget checks
remain intact. No manifest, workload, timeout, CI, gate code or baseline edit.
The guard itself remains a detecting pure-test assertion; an unapproved byte
change would still fail it. No recursive test-of-test is required.

Revision-2 isolated confirmation used the exact command from item 5 above
after another admitted `gate:guard`. Run
`9b26df38-ea10-4a21-8983-520c069efcb7`: diagnostic **SUCCEEDED**, one selected,
one executed, one passed, 17 filtered, cleanup confirmed. Overall INCOMPLETE
is intentional for diagnostics. Tested HEAD
`c3f1b4fe94583a09c9220aa3ca60735effaf7704` is the platform checkpoint of the
upload work; files hash
`2f4a1e41cb5b5c0f4a3c0c67adb870e33946879047fe683ae809f46a9a88a1ba`
was unchanged during that run.

State at revision-2 full-run dispatch: **incomplete pending that heavy run**. The old
failing outcomes above remain historical evidence, not waived passes.
The authenticated upload cases need no behavioral rework:
their tested source is unchanged, and they will run again as part of the full
tier. The preview workflow was stopped before these checks so it cannot divert
the isolated browser server or database.

## Revision-2 complete heavy outcome

Command, preserving the same exported task context:

```sh
npm run gate:guard -- --tier test-heavy
npm run gate:run -- --tier test-heavy
```

Run `9c06edc9-a0b4-4a90-b300-6857a84edfef`, revision 2: **FAIL**.
Started `2026-11-29T17:11:37.321Z`; finished
`2026-11-29T17:36:53.981Z`, within the unchanged 2,040,000 ms budget.
Cleanup confirmed, no interruption, no step omitted or not reached.
Before/after HEAD `c3f1b4fe94583a09c9220aa3ca60735effaf7704` and files hash
`cb7f69358d3797676cdfef8971c00784d7c2f63a15c5a64095fa299e352e8804`
were identical. This section is a documentation-only record added after that
stable tested target; no tested source, manifest or configuration was changed.

All 18 non-browser steps passed: startup-smoke, startup-smoke-boundaries,
schema-check, migration-contract, release-schema-contract,
workspace-skill-contract, typecheck, storage-lint, port-reference-scan,
storage-lint-contract, unit-tests, vite-hmr-tests, vite-hmr-recovery-tests,
serial-lock-tests, port-authority-tests, manifest-parity,
nested-tier-regression and collision-smoke.

`browser-tests` ran to completion (1,251,730 ms including wrapper checks),
with **233 passed, one failed, two skipped**, no flaky cases.
Both named task targets passed under Chromium:

- Restored queue: uploads 200, 503, 200; exactly two registrations, empty queue.
- Collaborators: owner 200 and editor 503 then 200; one registration per actor,
  both queues empty. The editor's unused busy body again emitted the separately
  attributed late `net::ERR_ABORTED` event.

Raw full-run trace JSON was preserved before the next diagnostic at
`.local/failure-gate-unified/upload-traces/full-rev2/`. Local heavy coverage
enabled Chromium and mobile Chromium; WebKit remains CI-only, not claimed
verified here.

### Remaining failure is the old controlled-429 probe

Failed case:
`records controlled 429 timing and retained photo identity @mobile-image-orientation`,
`tests/mobile-photo-upload.spec.ts`, mobile Chromium.

It supplies `Retry-After: 120`, then expects two attempts within 20 seconds
and less than 120 seconds apart. Full execution observed one request and failed
the existing `attempts.length >= 2` assertion after 20 seconds. This is a
different scenario from the two upload-count targets, not an unexplained
third upload or a registration/queue loss in either target.

Required isolated confirmation, same revision, task context and workload:

```sh
npm run gate:guard -- --tier test-heavy
npm run gate:run -- --tier test-heavy --step browser-tests --file tests/mobile-photo-upload.spec.ts --pattern 'records controlled 429 timing and retained photo identity'
```

Run `58468ed7-6a33-414f-941f-ac7c538a1773`: **FAIL**, one selected/executed
case, zero passed, one failed; shared compiler checks and cleanup passed.
Its before/after target matched the full run.

The whole failing test block was byte-compared with starting checkout
`c6671b69` and is identical. Retry consumers, upload-backoff helper, queue,
routes and browser runner are unchanged. The earlier rate-limit handoff
explicitly describes this probe as demonstrating early retry; current existing
consumers persist the 120-second wait. No production investigation was repeated.

Supported classification record `3d46bb8d-13d3-4799-89bf-37eee9aad3ed`:
**SELF_CLASSIFIED_PRE_EXISTING**, based on exact source comparison and the
contradictory diagnostic expectation. This is contextual provenance, not a
catalog ignore or required-tier PASS. An initial classification note was rejected
because its negated wording mentioned an isolated successful retry; the corrected
note states only the actual source evidence and two observed failures.
No baseline catalog or result was altered.

**State before the second scope reply: incomplete.** The approved fingerprint repair is complete,
but full required validation remains FAIL. Updating this separate cooldown probe
is not covered by the owner's fingerprint-only amendment. Proposed additional
test-only scope: replace the old early-retry expectation with assertions that
the real 120-second deadline is respected, queued bytes/key persist, no premature
registration occurs and exactly one photo is registered after permitted
recovery. Use controlled browser time without changing product policy, queue
deadlines, timeouts, rate limits, manifest or CI. Then rerun the focused case
and complete unchanged heavy tier. Await approval before any such edit.

Two separate pure-test drafts were proposed through the dedicated one-shot
route: identical intentional captures (`#1320`) and live same-account tabs
(`#1321`). They are not deferrals or substitutes for this remaining validation
failure.

## Approved cooldown-test amendment and focused confirmation

On 2026-11-30 the owner answered **“Approve test-only amendment”** to the
specific cooldown-test scope question. Supported amendment created revision 3,
same task ID, tier, workload hash and 2,040,000 ms budget. `gate:guard`
reported ADMITTED before implementation and again before dispatch.
Revision-2 seal remains historical:
`1416dd588fa35c05ae5e8b566598537210f8500713bae732d35b0324053c1681`.

Only the controlled-429 test changed in this amendment:

- The real browser receives the same injected 429 with `Retry-After: 120`.
- The observer waits for the existing consumer to commit its released claim
  and persisted not-before value; that value must be at least 120 seconds after
  the first request.
- Browser clock control runs scheduled consumers up to exactly one millisecond
  before that persisted deadline, including its real jitter. It requires exactly
  one attempt so far, no registration, unchanged wait state, bytes and key.
  It never edits queue deadlines, production clocks, backoff or policy.
- At the real persisted deadline it permits the request through to the real
  upload/registration endpoints and resumes browser time. Each subsequent
  attempt must be after the original cooldown, statuses must remain 200/429/503,
  exactly one byte upload succeeds, exactly one registration POST retains the
  original key, the API has one matching photo and the queue is empty.
- Unlike the old in-memory-only attachment, the observation is written to a
  real test output file so the diagnostic reporter cannot lose its contents.

This is pure test correction for unchanged existing behavior, not a product
cooldown repair. The original normal declaration remains for the broader
authorized upload investigation; the new guard is self-detecting at its browser
boundary. Negative-control reasoning: ignoring Retry-After would violate the
deadline bound or one-attempt/no-registration check before expiry; losing
bytes/key, duplicate registration, or failing to resume would violate the
remaining assertions. No mutation test was executed.

Exact diagnostic command (same task environment and guard as above):

```sh
npm run gate:run -- --tier test-heavy --step browser-tests --file tests/mobile-photo-upload.spec.ts --pattern 'records controlled 429 timing and retained photo identity'
```

Run `f4752b49-254d-4633-8d35-19d17d867606`, revision 3: one selected,
one executed, **one passed**; diagnostic SUCCEEDED, overall INCOMPLETE by
design; shared compiler and cleanup passed. Stable before/after HEAD
`b89e264b6c4e85bd79e43e132eceb11a393f9f79`, files hash
`7cab66f37cd0ea0090c0f58eaacef4c82698f553b07f82244868274e08ffefeb`.

Retained observation:
`.local/failure-gate-unified/upload-traces/cooldown-final/controlled-429-observation.json`.
Queue/registration key `1796043681246-0b83to`; attempt 1 at `1796043681325`
received 429; persisted deadline `1796043802144`; attempt 2 at
`1796043802148` received 200 — 120,823 ms after the first attempt and 4 ms
after deadline. Bytes/identity retained, zero premature registrations, one
final registration, queue cleared. The elapsed values are controlled browser
time, not a claim that the test slept for two minutes.

**Current state at full-run dispatch: incomplete pending the complete
revision-3 `npm run gate:run -- --tier test-heavy` result.** No workload,
timeout, manifest, CI, server, upload consumer or retry policy change.

## Final complete workload result — PASS

Same exported `TASK_ID` and `TASK_PLAN_FILE`, admitted revision 3:

```sh
npm run gate:guard -- --tier test-heavy
npm run gate:run -- --tier test-heavy
```

Run **`f7ba3c5b-0fdb-49a2-942e-5a098d8873ba`: PASS**, exit 0.
All **19 registered steps passed**, none omitted or not reached.
Cleanup confirmed, no interruption. Started `2026-11-30T13:02:36.179Z`,
finished `2026-11-30T13:28:35.636Z`, within the unchanged 2,040,000 ms budget.

Binding: revision 3, plan hash
`67582fb62318092f34b6db0b9f47d158eb3cf93f174985f1154fb8476f0d5dd0`;
workload hash
`2e719de508c6cb6ecb2776ba0a18be40f2243ec75132ccd358eca3ab0da13840`.
Before/after HEAD `b89e264b6c4e85bd79e43e132eceb11a393f9f79` and files hash
`e1816016a3ccd02a6f1b5152899dbfbe26d0645b8907e4c2e03352b98a771a89`
were identical throughout the run.
Only this outcome documentation was finalized afterward; tested implementation,
configuration and validation workload remain unchanged.

Browser result: **234 passed, two skipped, zero failed, zero flaky**.
Both upload-count targets and the corrected controlled-429 case passed.
The two pre-existing opt-in pageview diagnostics were skipped by their existing
annotations (“Opt-in owned-loopback investigation only” and “Historical opt-in
authenticated comparison”); no skip or filter was added by this work.
WebKit remains CI-only and was not claimed as local coverage.

Retained full browser report and raw attempt observations:
`.local/failure-gate-unified/upload-traces/full-rev3/`.
Full-run observations independently reproduced:

- Durable restoration: 200, 503, 200; two registrations, one per original queue
  key, final empty queue.
- Collaborators: owner 503 then 200, editor 200; one registration per actor,
  distinct shared photo rows and both queues empty. Actor order again changed,
  confirming why a fixed actor/count expectation would be inappropriate.
- Controlled 429: key `1796045212252-3luv2q`, first request
  `1796045212326` received 429, deadline `1796045332546`, next request
  `1796045332550` received 200. This is 120,224 ms of browser time and four
  milliseconds after deadline. Bytes/key retained, no premature registration,
  one final registration, queue cleared.

**Pre-integration local assessment: PASS.** All five mapped requirements are delivered.
The outcome differs from a product repair because the observed third requests
were valid busy retries; changes are test observability, barrier ordering and
the two explicitly owner-approved stale test corrections. Production data,
deployment, authentication, rate limits, Retry-After/cooldown policy, server
upload behavior, catalog work, manifest, workloads, timeouts and CI are unchanged.
Independent verification was not selected. Native submission/merge remains a
separate platform action; this record does not claim a production deployment.

## Main-project integration and renewed validation

Native submission encountered overlapping test changes from main. Both conflict
rounds were resolved through the supported continuation route, retaining both
implementations rather than discarding incoming coverage. Rebased task HEAD:
`fc5c0256` on main-project base `a5e98612`.

The merged tests retain main's `observeUploadAttempts` response/file evidence,
byte/registration comparisons and minimum busy-wait checks, alongside this
task's committed queue trace, registration/path checks and explicit overlap
release. Both observers are disposed and retain their respective evidence.
The durable fixture now preserves main's stronger sequence: seed fresh claims,
prove replacement-page recovery cannot steal them, then age only the synthetic
claims to 121 seconds and let the real periodic recovery drain them. This
replaces the earlier 110-second pre-aging fixture, not product claim policy.
Imports were kept at module scope and all conflict markers removed.

Memory additions were combined; the preservation test keeps the same manifest
hash and explanatory comment. Comparison with the pre-integration source found
no application, server, retry helper, manifest, workload, timeout or CI change.
The admitted revision 3 and workload hash remain unchanged; guard ADMITTED.

Both exact browser selectors from the original task were then rerun under the
same exported task context, separately and serially:

- Durable case `afabc863-60dc-404c-977c-0dd52c33bacf`: one executed, one passed,
  shared compiler and cleanup passed.
- Collaborator case `f02ba1f1-511f-4543-a785-f0236b586e97`: one executed, one
  passed, shared compiler and cleanup passed.

Both diagnostics are SUCCEEDED but remain overall INCOMPLETE by design. Logs:
`.local/failure-gate-unified/upload-traces/post-merge-durable.log` and
`post-merge-collaborators.log`.

**Integration state at dispatch: the two affected cases passed; complete
unchanged `test-heavy` is being rerun on the combined source.** Earlier PASS
evidence is preserved with its actual pre-integration fingerprint, not silently
claimed as execution against the rebased target.

### First complete combined-source attempt and bounded retry

Run `3c063b7c-d006-4ce1-bba7-c7f02bd4c198` executed every registered step.
All 18 non-browser steps passed. Browser results were 233 passed, one failed,
two existing skips. Both upload-tracing cases and controlled-429 case passed.
The failing case was the separate mobile Flagged test
`Save & Un-Flag resolves only the initiating pin on a shared parent`.
It failed after 3,403 ms with a closed page/context while waiting for the detail
photo registration; its session-192 API cleanup also failed because that context
was closed. This is not reported as successful per-test cleanup. Each supervised
step's process cleanup was confirmed.

The overall run is **BLOCKED**, not PASS or merely its browser FAIL, because the
final source-snapshot operation additionally returned
`git prerequisite failed: ls-files`. No `targetAfter` or overall
`cleanupConfirmed` was recorded. Starting HEAD was
`fc5c0256b97fc8f19af910ec8348c5595d3ec6bf`, files hash
`1c55d8054e43378addd231474b64f6c18a3f1cc3883a829c3380424ba94d2432`.
The source of that Git failure is unproven. A subsequent read-only `git ls-files`
succeeded (389,864 output bytes); no Git timeout, gate code or policy was changed.
Retained browser report and upload traces:
`.local/failure-gate-unified/upload-traces/post-merge-full/`.

Required isolated diagnostic, same task context and bound tier:

```sh
npm run gate:guard -- --tier test-heavy
npm run gate:run -- --tier test-heavy --step browser-tests --file tests/mobile-flagged-detail-review.spec.ts --pattern 'Save & Un-Flag resolves only the initiating pin on a shared parent'
```

Run `fd38e95a-32b4-4020-9cda-3af0060d7041`: one executed, one passed,
compiler and cleanup passed, diagnostic SUCCEEDED / overall INCOMPLETE.
Before/after source matched the preceding full attempt's starting fingerprint.
This demonstrates intermittency and a working subsequent Git snapshot; it
does not establish pre-existing provenance, waive the failure or finalize the
blocked full attempt. No Flagged test/product edit or baseline ignore was made.

One fresh complete unchanged heavy run follows, with a stated stop condition:
if full validation fails again, report the blocker rather than repeat the
whole suite indefinitely. At this dispatch the task remains incomplete.

## Final bounded combined-source attempt — checks passed, gate BLOCKED

The promised single fresh full retry used the same guard, exported task context,
revision 3, workload hash and `npm run gate:run -- --tier test-heavy` command.
Run **`7aea140b-ec4f-4d18-a153-b35684e4fd29`** executed all 19 registered
steps: **every step returned exit 0**. Browser results: **234 passed,
two existing opt-in skips, zero failed, zero flaky**. The prior Flagged failure
did not recur. Both upload targets and controlled-429 coverage passed.

The overall recorded state is nevertheless **BLOCKED**:
`git prerequisite failed: ls-files` occurred again during the final source
snapshot. No `targetAfter` or run-level `cleanupConfirmed` was recorded.
All 19 step-level owned-process cleanup results are true; these are not silently
substituted for the missing run-level result.

Starting HEAD `fc5c0256b97fc8f19af910ec8348c5595d3ec6bf`, files hash
`903edcff67d2975a826ed407ba7e67ec2abd0b1b4da64908ac1b295d2510f779`.
A later read-only call to the actual exported `target()` produced that identical
HEAD/hash. The actual Git helper also succeeded afterward: exit 0, no signal,
empty stderr, 481 ms, 390,785 output bytes. This is useful contextual evidence,
not a backfilled gate result. The precise reason for failure inside the full
run remains unverified; no timeout increase or output-limit change was guessed.

Retained final browser report, capture traces and cooldown observation:
`.local/failure-gate-unified/upload-traces/post-merge-final/`.
All historical failure, blocked and pre-integration PASS records remain intact.

**Current local assessment: BLOCKED. Native task remains incomplete.**
Implementation and all workload checks are delivered and passing, but required
gate finalization has not succeeded for the combined source. No further full
suite retries will be launched without resolving or explicitly disposing of
this blocker. Repairing the gate exceeds the two approved test-only amendments
and requires authentic owner-directed gate maintenance, outside task admission.
Alternatively, the owner may explicitly direct administrative closure with this
BLOCKED assessment; that would not create a validation PASS.

## Owner-authorized bounded gate maintenance

The owner selected **“Authorize bounded gate repair”**, not administrative
closure. This is the Unified gate-maintenance exception outside task admission;
the existing task identity, revision 3 seal, single-tier binding, history and
all blocked results are preserved. No new live task identity was provisioned.

Confirmed failure mechanism: `target()` treated the first failed inventory
subprocess as final and discarded its exit/signal/error details. Later complete
reads succeeded and produced the same source fingerprint. The original
subprocess's lower-level cause is still unknown; neither timeout nor buffer
exhaustion is asserted as its cause.

Delivered maintenance:

- `scripts/lib/unified-gate/store.mjs`: snapshot-specific recovery repeats only
  a failed read-only inventory, at most once, discarding all partial output.
  The existing 3,000-ms per-command cap and 32,000,000-byte output cap remain.
  The original two-read aggregate allowance remains 6,000 ms; a retry and
  additional HEAD verification must fit unused time in that allowance.
  Exhaustion, repeated failure, a late result or changed HEAD still blocks.
  No general Git command or validation workload is retried by this mechanism.
- `scripts/lib/unified-gate/execution.mjs`: preserves the original source
  fingerprint shape/exclusions, and records sanitized failed-read outcomes
  by before/after phase if recovery is needed. Original stderr is not recorded.
- `scripts/__tests__/unified-gate.test.mjs`: seven regression cases cover
  recovery/discarded partial output, unchanged caps and aggregate budget,
  repeated failure, exhaustion without extra dispatch, rejection of late
  success, rejection of changed HEAD, and a disposable bound run's actual
  successful finalization with durable recovery evidence.

Maintenance verification, **not an ordinary task-tier PASS**:

1. Negative control before implementation:
   `node --test --test-name-pattern='source snapshot recovers one failed inventory read' scripts/__tests__/unified-gate.test.mjs`
   failed with the actual original `git prerequisite failed: ls-files`.
2. The initial seven-case fixture run found a test-only assertion using the
   wrong `taskState` argument. Six fixtures passed; the final fixture had
   already finalized PASS before its assertion failed. Corrected that assertion
   to pass the registry's task record; no production workaround was added.
3. Complete gate-owned maintenance tests:
   `node --test scripts/__tests__/unified-gate.test.mjs scripts/__tests__/unified-gate-retry.test.mjs scripts/__tests__/unified-gate-summaries.test.mjs`
   **111 passed, zero failed, zero skipped**, duration 255,966 ms.

[REGRESSION-GUARD] Classification: material gate reliability under the maintenance
exception. Guard: covered — seven source-snapshot regression fixtures above.

Delivery and fixture acceptance are established; real full-tier finalization
with the repaired recorder remains to be observed. No test selector, manifest,
workload, CI, product policy, timeout or original sealed plan changed.
The original focused case evidence remains applicable because no browser test,
application, upload path or browser dispatch behavior changed during maintenance.
The unchanged full bound heavy tier will verify all workload steps and both
browser targets again; its actual final outcome will be recorded separately.

## Maintenance activation and remaining task failure

The unchanged full command under the same task context, seal and binding produced
run **`5e056654-ad26-4572-8a97-4b00a0cbc7e2`**, from
2026-11-30T20:03:05.145Z to 20:33:45.992Z. Every registered step executed.
All 18 non-browser steps passed. Browser results: **233 passed, one failed,
two existing opt-in skips, zero flaky**.

**Gate finalization succeeded:** start and end HEAD
`180fd4af263fe49084ee28de9220892e6958493a` and files hash
`b39f5cb9930d02345d745024d1ad1379797cd455931eeda7c3c548e0b3dc8645`
match, `cleanupConfirmed: true`, uninterrupted, no omitted/not-reached steps.
No inventory retry was needed in this real run; the bounded retry path itself
is verified by the seven maintenance fixtures, including actual disposable-run
recording. Maintenance delivery, fixture acceptance and successful real
finalization are therefore separately established. Prior BLOCKED runs stay
BLOCKED; none were backfilled.

Both assigned upload cases and the corrected cooldown case passed again:

| Context/capture digest prefix | Attempt outcomes | Registration key / resulting photo |
| --- | --- | --- |
| restored owner / `ae1d86c44ad5` | 200, object path persisted | `1796069844683-cy5qo3` / 23 |
| restored owner / `6f63951d0622` | 503, committed wait/release, 200 | `1796069844689-025mm1` / 24 |
| collaborator owner / `2e5385782e1f` | 200, object path persisted | `1796069915337-kep690` / 32 |
| collaborator editor / `f20fb45da25e` | 503, committed wait/release, 200 | `1796069915339-465i5f` / 33 |

Every listed capture registered exactly once (200 responses), queue/path/claim
assertions passed, and all three observers report no errors. Unlike some earlier
runs, the editor, not the owner, received the collaborator busy response; the
attempts remain correctly attributable rather than assigned a fixed count by
actor. Controlled cooldown: 429 then 200, 120,264 virtual milliseconds between
attempts, one registration, durable identity retained and queue cleared.
Full report, traces and cooldown evidence were retained before the next browser
diagnostic in `.local/failure-gate-unified/upload-traces/post-maintenance-full/`.

The single failure was a different case:
`tests/mobile-photo-upload.spec.ts` —
`reconciles both queue stores atomically and only recovers current-owner claims`
(Chromium). Its `page.evaluate` beginning at line 878 exceeded the existing
30,000-ms test timeout. Its body is byte-identical to the pre-task checkout
`c6671b69dea740acf5ce7d9ae3e8511cf75c3e23`; this is contextual evidence,
not proof that it is unrelated or a permitted ignore.

Required isolated diagnostic, same task context and bound tier:

```sh
npm run gate:guard -- --tier test-heavy
npm run gate:run -- --tier test-heavy --step browser-tests --file tests/mobile-photo-upload.spec.ts --pattern 'reconciles both queue stores atomically and only recovers current-owner claims'
```

Run **`b8086016-1b50-4c9d-9cae-7c5d13ba078e`**: one executed, one passed,
compiler/cleanup passed, identical before/after source, diagnostic SUCCEEDED /
overall INCOMPLETE. The passing retry establishes intermittency only. No
baseline ignore or pre-existing classification was added.

Source inspection identifies a possible fixture initialization race: it opens
IndexedDB version 2 before importing the real queue module, does not create
stores in `onupgradeneeded`, and its success callback does not reject the outer
promise if creating the transaction throws. This could leave the evaluation
pending if the app has not initialized the stores first. That precise trigger
was not observed in the failed run and remains a candidate, not a confirmed
cause or an implemented repair.

**Current assessment: FAIL, not BLOCKED by the gate. Native task incomplete.**
The bounded gate repair is delivered and accepted; the assigned upload
assertions are passing. No additional full run is active or planned under the
gate-repair authorization. Resolving this different fixture failure requires
owner scope direction; administrative closure is an alternative only if the
owner explicitly directs it, retaining FAIL rather than declaring PASS.

## Owner-approved reconciliation-fixture repair — revision 4

The owner selected **“Authorize queue-fixture investigation.”** Before
implementation or diagnostic dispatch the supported amendment route admitted
revision **4** of the same task ID, with plan hash
`977535fdf38c50ed19ebd98c1a4199b6c0c45bfd16829fd2359657ee2dadec90`.
The workload hash remains
`2e719de508c6cb6ecb2776ba0a18be40f2243ec75132ccd358eca3ab0da13840`,
`test-heavy`, 2,040,000 ms. Baseline catalog is valid and empty; guard ADMITTED.
The prior gate repair retains its separate maintenance exception, not admission
through the application plan. No live identity or tier was replaced.

Confirmed fixture defect: its `indexedDB.open(..., 2)` had no upgrade handler,
so on an empty database it could establish version 2 without either queue store.
The later transaction then threw inside an asynchronous success callback, outside
the promise executor and without a rejection path. App startup had sometimes
initialized the stores first; the original test did not establish that ordering.

The controlled negative experiment intercepted only the fixture document with
empty same-origin HTML, deleted only that disposable context's test queue DB,
and propagated seed callback errors instead of waiting 30 seconds. It did not
add schema initialization. The exact original case failed with:

> DOMException: Failed to execute 'transaction' on 'IDBDatabase': One of the
> specified object stores was not found.

Run **`49287569-e87e-466d-8900-1b0153c6897e`**: one executed/failed as expected,
compiler and cleanup passed, stable source
`497e43beba46098785470ffeb711d5ebe87b02f1` /
`639b4ef60b997df6c2b698723a7a838c9412e6918c3f3b044310b78078d03e88`.
This proves the faulty setup condition deterministically; the old full run did
not retain its internal exception, so it is not asserted as an observed original
stack trace. Fresh error context is retained under
`.local/failure-gate-unified/upload-traces/queue-fixture-negative/error-context.md`.
The default full-suite Playwright JSON still belonged to the preceding full
run because the diagnostic uses its own reporter; the inadvertently copied
old report was explicitly renamed `stale-previous-full-report-not-diagnostic.json`
and is not used as diagnostic evidence.

The narrow fix preserves the isolated document and deliberately fresh DB, imports
the real queue module first and calls its existing schema initializer
`clearLegacyQueueItems()` before seeding any records. The module's existing
initializer only opens/creates the schema; no product function was modified.
Seed exceptions/abort/blocked operations reject clearly instead of hanging,
and the fixture's direct DB connection closes after its reads.
**Every original assertion following `expect(state.reconciliation)` is
byte-identical to the pre-task source.** Alias reassignment, foreign ownership,
ownerless quarantine and recovery in both stores were not weakened.

The same exact supervised selector as the negative control then ran:

```sh
npm run gate:guard -- --tier test-heavy
npm run gate:run -- --tier test-heavy --step browser-tests --file tests/mobile-photo-upload.spec.ts --pattern 'reconciles both queue stores atomically and only recovers current-owner claims'
```

Run **`a3c2db93-06f0-4a49-b8a7-141de6a97d51`**: one executed/passed, compiler
and cleanup passed, diagnostic SUCCEEDED / overall INCOMPLETE, stable HEAD
`497e43beba46098785470ffeb711d5ebe87b02f1`, files hash
`f1a7e259d5b87c9d84fcd01dd3f34c79b328deae8bdfb3556a9a06512cf61899`.
Negative and positive logs are retained under
`.local/failure-gate-unified/upload-traces/queue-fixture-{negative,positive}.log`.

The fresh fixture is the recurrence guard: omitting real schema initialization
now deterministically fails instead of accidentally succeeding because the app
won a race. This additional scope is pure fixture/check work; the original
normal-form material upload guard remains unchanged. No product, retry, auth,
server, catalog, manifest, CI, test timeout or workload change was made.

**Current assessment: INCOMPLETE pending full revision-4 validation.** The
confirmed fix has been demonstrated before scheduling another complete unchanged
heavy run, as the owner required. The prior failed and blocked results remain.

## Full revision-4 result and bounded stop

Run **`a1081038-228e-4425-8ab6-b5eb788ec51a`** used the same exported task
context and unfiltered `npm run gate:run -- --tier test-heavy` command after
ADMITTED revision-4 guard. Started 2026-11-30T21:37:19.370Z, finished
22:04:53.174Z. All 19 registered steps executed with no omission, interruption
or timeout of a workload step. All 18 non-browser steps passed.

The browser result was **233 passed, one failed, two existing opt-in skips,
zero flaky**. Both original upload cases, controlled cooldown and the repaired
fresh-database reconciliation case passed. The final snapshot and run cleanup
succeeded without needing a Git retry. Before/after HEAD
`497e43beba46098785470ffeb711d5ebe87b02f1`, files hash
`c81f23d71bf2c2a35d2b98c3e0c6840d152d9838ccd5ac93bf863a386c34d789`
matched; `cleanupConfirmed: true`.

Latest upload observations:

- Restored owner: digest `ae1d86c44ad5` uploaded 200; `6f63951d0622`
  received 503 then 200. Exactly two registrations:
  `1796075372252-a0wc50` / photo 23 and `1796075372260-9puvh5` / photo 24.
- Collaborator owner: `2e5385782e1f`, 503 then 200, one registration
  `1796075438808-p1sfcd` / photo 34.
- Collaborator editor: `f20fb45da25e`, 200, one registration
  `1796075438808-07eovi` / photo 33.
- Every observer reported no errors; path persistence, allowed wait/release,
  exactly-once registration and queue completion assertions passed.
- Controlled cooldown: 429 then 200, 120,929 virtual ms between attempts,
  one registration, queue cleared. No retry policy changed.

The one failure was outside the assigned upload targets and approved repairs:
`tests/review-tab.spec.ts` —
`R2 R3 narrow themed thumbnails isolate image failures and persist verdicts`.
At line 235 it did not find `text-existing-verdict` containing `Flagged` within
the existing 5,000-ms assertion timeout after confirming a flag. The complete
Review test file is byte-identical to the pre-task source. This is contextual
evidence, not a baseline ignore or proof of independence.

Required isolated diagnostic, unchanged context and bound tier:

```sh
npm run gate:guard -- --tier test-heavy
npm run gate:run -- --tier test-heavy --step browser-tests --file tests/review-tab.spec.ts --pattern 'R2 R3 narrow themed thumbnails isolate image failures and persist verdicts'
```

Run **`fbca82e2-a8e7-4a67-b91c-7806761f4b68`** executed/passed one case with
compiler and cleanup confirmed. Diagnostic SUCCEEDED / overall INCOMPLETE.
That isolated pass shows intermittency only; the full run remains **FAIL**.
No Review code/assertion, ignore, timeout or baseline classification was changed.
The full report/traces were retained before the diagnostic in
`.local/failure-gate-unified/upload-traces/full-rev4/`; its run-specific diagnostic
log is `review-verdict-isolated.log` alongside the other trace logs.

**Final local assessment at this stopping point: FAIL. Native task incomplete.**
Original upload work, both approved test-only corrections, gate maintenance and
the demonstrated queue-fixture repair are delivered and individually passing.
The full-tier acceptance criterion is not claimed as passing. No further full
run is active or planned, and this task is not being expanded to unrelated
Review behavior. Owner direction is needed to leave it incomplete or close it
administratively with FAIL retained. No administrative closure has been granted.

### Subsequent owner-directed administrative closure

The owner subsequently selected **“Close administratively without PASS”** in
the active conversation, responding to **“How should I conclude this task?”**
This explicitly authorizes administrative closure, not a successful test result
or an ignored-baseline classification.

`completionMode: owner_direction`. The supported local closure route preserves
the existing ID, revision-4 seal/binding and every run, including full run
`a1081038-228e-4425-8ab6-b5eb788ec51a` **FAIL** and the isolated Review diagnostic.
The closure envelope uses the gate's existing INCOMPLETE state; neither that
administrative envelope nor native task closure converts validation to PASS.
No additional implementation, validation runs, workload changes, Review repairs
or baseline changes are authorized or planned for this task. Its observed local
validation assessment remains **FAIL**. Native reconciliation is administrative.

Native closure subsequently required synchronization with newer main-project
work. A project-memory index conflict was resolved by retaining both incoming
topic pointers and this task's pointer. The historical tested fingerprints above
are not claimed to validate the synchronized source. No post-sync validation
PASS is claimed; the owner's no-PASS administrative direction still applies.

After validation stopped, the existing development workflow was started
successfully for the required visual check. Its logged-out landing page
rendered normally. That screenshot does not verify the protected upload UI;
the authenticated focused browser cases provide that scoped evidence.
No production upload, provider configuration change or deployment was performed.
