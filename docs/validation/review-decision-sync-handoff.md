# Collaborator review-decision synchronization

## Scope and admission

The approved repair retains the existing WebSocket transport, room authorization,
Query cache, cohort/assignment algorithm and local save/error behavior. It adds
review-response invalidation after persistence and consumes it only on an admitted
socket for the current session. No polling, new service, production writes,
provider configuration, scanning or export changes.

The task was compared with current source, canonical contracts and Unified Light:
retain the existing mechanisms and add only the missing event/query case. The
previously incomplete preservation check completed successfully before admission:
`gate:merge-guard` reported READY, preserving 122 tasks, 122 tombstones and 1,175
objects. Accessible claim inspection found no earlier admission for this scope.
The supported provisioner reconciles the stable claim
`synchronize-collaborator-review-decisions`.

- Native task: 1373; assigned isolated checkout.
- Local identity: `744e8803-32a0-41a4-bd68-df00019c596b`, sealed revision 1.
- Plan hash: `ea0332c3d7af4e03c0c92768dbee85d4aa27f8e5b75904b056ac4fe66eb4fdb8`.
- Unified package: `adf23227add37a8fe513f7907baacfbe63cc9c5cf1eb1bed1b6aaa27401657b5`.
- Regression Guard package: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: material existing synchronization/concurrency repair; normal guard.
- Agent-first `gate:guard -- --tier test-heavy`: ADMITTED before implementation.
- No scope/tier amendment; no ignored or owned baselines. The existing mobile
  upload settings-restoration timeout is a non-ignored watch, not a waiver.
- Separate read-only verification: not selected.

The sealed specification, immutable plan and run objects are retained in the
partitioned Unified registry. This handoff is outside the sealed plan.

## Delivery map

| Requirement | Planned guard | Delivered behavior and actual assertions |
| --- | --- | --- |
| R1: committed submissions/replacements | Route event ordering and mounted recipient refresh | `server/routes.ts` broadcasts `{type:"sync", entity:"review-responses", sessionId}` after `upsertReviewResponse` returns. No verdict, reason, username or response snapshot is sent. Publication precedes the separate, unchanged cohort-anchoring work so an already-committed response is not hidden by a later ancillary failure. |
| R1: deletion/resolution | Successful writes publish; rejected/failed writes do not | DELETE broadcasts after `deleteReviewResponse`; resolve broadcasts after `resolveReviewResponsesByEntry`. Existing route checks and error handling remain. `server/__tests__/routes.test.ts`, `review mutation events follow committed writes and never rejected or failed writes`, executes the actual transpiled registrations with controlled dependencies: 19 action/outcome scenarios assert awaited commit-before-event ordering, exact payload-free messages, denied access, locking, malformed POST bodies and persistence failures. |
| R1: recipient progress and flags | Two distinct approved collaborators; counters captured before each mutation | `client/src/hooks/use-websocket.ts` invalidates only the current session's `review-responses` key after the existing admission barrier. `tests/review-tab.spec.ts`, `R1 R2 two collaborators refresh committed decisions and recover after readmission`, mounts owner Review, editor Review, an owner Flagged page and an unrelated session. Editor-context HTTP mutations exercise real middleware/storage. Each submission, replacement, deletion and resolution must advance all three relevant event/read counters. Owner team progress, editor progress, visible flag reasons/removal and both clients' persisted reads must agree. Recipient navigation, focus and admission counts stay fixed during live changes; unrelated event/read counts stay unchanged. |
| R2: session/admission isolation | Actual cookie-authenticated sockets and rejected HTTP writes | `tests/realtime-auth.spec.ts`, `R2 review invalidation stays session scoped and excludes unadmitted and revoked clients`, checks a member, unrelated room, authenticated-but-unjoined socket, revoked collaborator and denied rejoin. Ping barriers establish ordered observation. Revocation closes the collaborator; rejected submit/delete/resolve and malformed verdict writes emit no success; later successful events reach only the authorized room. Event bodies contain no review data. Existing account-admission/authorization suites remain unchanged and included. |
| R2: disconnected decision recovery | Existing parent-prefix refresh after authorized readmission | The same Review case closes only native application `/ws` sockets and holds outgoing reconnect joins until the remote deletion is committed. HTTP stays online, Vite HMR stays connected, no focus/navigation occurs and no query refresh is allowed before readmission. Releasing the real join must produce admission, a review query refresh and 0/1 visible progress. The production prefix-based reconnect code is unchanged. |

The fixture uses a disposable local session, two real disposable approved Clerk
identities and independently authenticated contexts. It does not mock admission,
server messages, persisted responses or the transport. The only reconnect control
delays an outgoing native join; it releases onto the real server.

## Focused execution evidence

All dispatches used the sealed identity/plan and the bound `test-heavy` tier.

- `79106ede-c735-40c0-9f1e-e797df5aa7f7`: Review live/reconnect browser diagnostic
  **SUCCEEDED**, 1 selected/executed/passed, no skipped cases, compiler checks and
  cleanup successful.
- `566e5e22-e4ec-4a81-9136-8201559f5b01`: realtime isolation browser diagnostic
  **SUCCEEDED**, 1 selected/executed/passed, no skipped cases, compiler checks and
  cleanup successful. Subsequent helper changes affect only the separate Review
  socket tracker and response observer, not this case's raw-socket helpers.
- `88151521-3c78-43dd-b690-5e5e9ceac2c7`: whole registered `unit-tests` diagnostic
  step **PASS**, 480 passed, 0 failed, 2 existing skipped cases, cleanup confirmed,
  148,465 ms. This includes the final awaited-write guard.
- An earlier literal-file Node diagnostic executed the new case successfully but
  returned `EVIDENCE_UNAVAILABLE` because imported case modules have different
  native file attribution. It is not claimed as a diagnostic PASS; the whole
  unit step above supplies supported evidence instead.

Diagnostic run state remains INCOMPLETE by contract; none substitutes for the
required full bound tier. Initial browser attempts found fixture defects: an empty
unrelated Review session has no review panel, and closing every captured socket
also closes Vite HMR, causing reloads during recovery. The fixture now has an
unrelated entry and path-scoped native socket tracking. Earlier failures remain
in history; they are not classified as intermittent or pre-existing product bugs.
Passive response observers record status failures rather than throwing during
resource cleanup, which previously obscured the primary assertion.

The final focused application/test snapshot was based on
`d3b1227e887211ead0e3d965b2bc4a35cd854c88`, files hash
`d2cd2125ec8d46b854e8b3e7b579c70333e80236a3c17183d8f893558ca636f6`.
This handoff is completed before full dispatch; that run records its own exact
target including documentation.

## Full bound validation

```sh
TASK_ID=744e8803-32a0-41a4-bd68-df00019c596b \
TASK_PLAN_FILE=.local/tasks/744e8803-32a0-41a4-bd68-df00019c596b.md \
npm run gate:run -- --tier test-heavy
```

The unchanged workload is `docs/validation/manifest.json`, including the full
unit and browser steps through `scripts/run-browser-tests.mjs`. The registry's
bound-tier record owns the actual outcome, target fingerprint, step results and
cleanup evidence. Focused results above do not predeclare the aggregate outcome.
Local policy enables desktop Chromium and tagged mobile Chromium; WebKit remains
CI-only. No production, physical-device or full browser-matrix claim.

### Interrupted and failed attempts

- `08ec275d-ae63-4079-b889-b333639a528d` began the full tier but the workspace
  restarted during browser-tests. The supported `--recover` route waited past
  the recorded deadline, verified the supervisor's prior boot was gone, and
  recorded the attempt INCOMPLETE. Its partial earlier checks are not reused.
- `97f832da-f3b1-4bbd-b6ef-2403c15c3553` reran from the beginning on clean
  target `9ec4b2dfde84acb568ccd7e389319fa6229f5988`. The first ten steps passed.
  Unit-tests reported 479 passed, 1 failed, 2 skipped; later steps were not
  reached. The single failure was `PDF capacity production routes reject before
  allocation and release held success/failure and invalidation`, defined in
  `server/__tests__/pdf-capacity-cases.ts`.
- The exact case was retried alone through the admitted diagnostic selector
  (`3ca9b8a6-fd0c-4961-977f-cc0cb61f9070`). Its runner report says the exact
  case executed and passed. The diagnostic record itself is
  `EVIDENCE_UNAVAILABLE`: this project reports imported case modules under
  `pdf-capacity-cases.ts` although the registered entry file is
  `routes.test.ts`. Do not treat the filtered diagnostic as a tier PASS.
- This attempt ended at unit-tests, before the full tier was complete. The
  exact-case diagnostic's raw runner record says it executed and passed, but the
  guard classified the diagnostic `EVIDENCE_UNAVAILABLE` due imported-file
  attribution. Do not label this an accepted intermittent classification or
  use it as a PASS. The final complete run below passed the whole unit-tests
  step, including this case; its outcome is recorded separately.

### Final bound run

- Run `b3c4e6e3-07c7-4929-9ed9-dadd2fe8cf67` executed all 18 test-heavy steps on
  clean target `9ec4b2dfde84acb568ccd7e389319fa6229f5988`. All steps through
  collision-smoke passed, including unit-tests (480 passed, 0 failed, 2 skipped).
- Browser-tests executed 266 tests: 258 passed, 6 failed, 2 skipped. It reached
  the end of both Chromium projects and completed cleanup. The six were:
  four dashboard detail-photo completion tests (three retained active status;
  one displayed `Detail of P035` instead of its expected pin badge), the mobile
  Receiving floor-label test (the page stayed on "Starting authentication" and
  the fixture reported a handled-route error), and the Stats refresh error-path
  test (the error view lacked the test's expected stats-title element).
- Each failure has an individual `SELF_CLASSIFIED_PRE_EXISTING` classification
  record. The browser specs and corresponding dashboard completion/editor, floor
  label/authentication, and statistics code were unchanged by this task. The only
  production changes here are the three review-response broadcasts and one
  session-scoped review-response invalidation branch. The classification is
  based on this scoped diff evidence, not on a passing retry and not on a claim
  that these failures were proven to predate the task.
- The bound run itself remains recorded as **FAIL** because those six unrelated
  browser tests failed. They are not silently waived or reported as a
  test-heavy PASS. The focused R1/R2 cases passed their admitted browser
  diagnostics; no failure context was recorded for those cases in the full run.

The development workflow restarted cleanly after production-code changes. The
public preview rendered normally; authenticated review behavior was checked by
the browser cases, not the signed-out screenshot.

## Recurrence detection and limits

Removing server publication fails the recipient event counters. Removing client
invalidation still receives frames but fails recipient reads and visible progress/
flag assertions. Publishing before successful persistence or on rejected writes
fails route ordering/error assertions. Cross-room or unadmitted delivery fails
the raw-socket checks. Removing reconnect prefix invalidation fails the socket-only
recovery check, which cannot pass through a reload or network-online refetch.
No unsafe live negative-control mutation was applied.

Existing assignments and cached late-joiner ordering are intentionally unchanged.
Overlapping same-account saves and assignment stability under presence changes
are separate proposed test-only follow-ups, not deferred requirements of this fix.
