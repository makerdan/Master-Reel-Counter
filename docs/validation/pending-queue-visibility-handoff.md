# Pending queue visibility and stuck-sync investigation

## Scope and revision

Native task: 1388. Local admitted identity:
`0e833647-1684-4124-8cd9-b9ac87dc39ff`, revision 1.
Sealed plan SHA-256:
`3d57da183cda31134dd81da4b02e0a05bdd994606345cf939c8da40638d6f726`.
Unified package: `adf23227add37a8fe513f7907baacfbe63cc9c5cf1eb1bed1b6aaa27401657b5`.
Regression Guard package:
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
Agent-first `gate:guard --tier test-heavy`: ADMITTED before application edits.
No amendment or independent review was selected.

Classification: material lifecycle, account privacy and reliability repair.
The existing plan remains compatible with current source and Unified Light.
Retain both queue consumers and durable claim/registration coordination: each
has real surviving callers. Defer architectural simplification as unrelated.

Application delta is confined to `client/src/hooks/use-network-status.ts`.
Generation tokens, layout-phase reset and async-publication checks isolate
owner-specific count, activity, retry/failure and recovery-error state. Old drain
completion cannot release a replacement drain's in-memory activity lock. Queue
counts require a confirmed owner and the existing initialization barrier.
Delayed user actions are owner-scoped and fenced. The signed-out unload handler
does not warn about a former account's queue. Generic offline reporting remains.
Retention, retry/backoff, claim expiry and upload protocols are unchanged.

## Requirement-to-delivery map

All new transition cases use the real hook, indicator and browser IndexedDB,
with disposable identities and page-owned HTTP responses. Barriers delay results
after transactions finish and intentionally allow obsolete HTTP replies after abort.
No authentication bypass is shipped in application code.

| Label | Trigger and planned protection | Actual case and detecting assertions | Evidence / gaps |
|---|---|---|---|
| R1 | Logout during delayed count, failure restoration or drain completion | `tests/offline-queue.spec.ts`, `logout and replacement fence delayed counts, retain originals and recover once`: account pill/details disappear, generic Offline remains, synthetic cancelable beforeunload is not cancelled. `late old drain cannot clear replacement activity or publish failure details`: replacement Syncing remains after A completes. `A to B to A and unmount reject late failure restoration`: delayed failure details stay absent; unmount removes unload warning. | Six transition cases passed in focused run below; full tier outcome recorded in final results. |
| R2 | Replacement identity or return to a previous owner receives obsolete results | Same logout/replacement case asserts B counts only its one entry and every count call supplies an owner. `returning to A does not revive A's previous count generation`: held count 2 resolves after current A count 3 and cannot replace it. | Deterministic publication ordering, not timeout-based inference. |
| R3 | UI reset deletes originals or permits foreign submission | Explicit-owner durable snapshots include original photo bytes and entry data across logout/replacement. Recovery as A posts each record's idempotency/registration key once, empties A only and retains B. `a late photo upload cannot register after logout or under the replacement owner` retains A originals and observes no registration. | Fake server acceptance and request keys are tracked separately; no claim of recovery of any production photo. |
| Detectability | The old count defect must fail the repaired assertions | `the count assertions detect the previous logout defect` modifies only the disposable page's served hook to omit count reset and publication fence; the old count remains visible signed out. | Safe negative control, never restored to source or production. |

## F-002 disposition: reproducible mismatch; production cause unresolved

`getPendingCount(owner)` counts **photos plus entries across every session** for
that owner, including waiting, claimed and permanently failed records. It is not
a count of current-session photos eligible for upload right now.

Mobile Flow restores `getQueuedPhotos(sessionId, identityId)` after the shared
identity barrier. Its floating trash button mounts only while that component's
`uploadQueue` is nonempty. It cannot discard another session's photo or any entry.
The indicator is globally mounted, including on routes with no Mobile Flow.

`tests/mobile-photo-upload.spec.ts`, `account-wide pending entries and
other-session photos have no current-session trash control` reproduces:

1. One other-session photo plus one queued entry: count 2, no current-session
   photo trash button.
2. Restore a current-session photo with a fresh claim: count 3, existing trash
   button visible and fully inside a 390×844 viewport.
3. Confirm discard: only that current-session photo disappears; the other photo,
   original bytes and entry remain identical, count 2.
4. Remove the test-owned other-session photo: the entry alone counts 1, still
   without a photo trash button. No submissions occur while offline.

This establishes that a pending badge without that button is possible without
the button being missing from source. It does **not** identify the user's
production item or prove that any particular explanation caused their symptoms.

## Supported sync-state interpretation

| State | Actual local evidence / behavior | Production conclusion |
|---|---|---|
| Eligible | Existing `active-sync-visibility and claim expiry active` and `active-photo` indicator cases observe actual claimed submissions and completion. New A recovery case retains explicit-owner originals until completion. | Unknown for the reported item. |
| Waiting on busy/rate limit | Existing `shares a durable 429 cooldown across both photo consumers and reload` persists a deadline and original bytes, suppresses early retries and later registers once. Extended assertion checks the photo trash button remains visible. Existing mixed 503/429 case covers repeated waits. | Unknown; no response status or retry deadline from the user's browser is available. |
| Actively claimed / interrupted | Existing `idle-sweep-no-flash fresh` / `fresh-photo` suppress activity and submissions for fresh claims. `active-sync-visibility and claim expiry fresh` / `fresh-photo` advance claim age and observe periodic recovery. The new mobile mismatch case restores a freshly claimed photo with the trash button. | Unknown claim flag, claimant or timestamp. No claim was reset in production. |
| Blocked by authorization | Source: global entry/upload/registration HTTP 401 releases the owner claim and invalidates identity. Other non-OK entry replies exhaust existing retry policy; upload/registration non-OK paths retain records and release claims. Mobile local uploads retain originals through existing errors. | Unknown; no authorized browser request evidence, server denial or deployed-version comparison was obtained. |
| Upload versus registration failure | Source: upload and registration are separate requests. Persisted `uploadedObjectPath` skips byte reupload on registration retry. Existing `reuses the durable registration key after the first response is lost` tests retained upload reference, repeated registration key and one committed photo. | Unknown stage/status/object reference. A pending record alone does not identify the failing stage. |
| Outside current session or an entry | New isolated mismatch case distinguishes both from current-session restored photos and verifies scoped discard preserves unrelated records. | Reproduced locally; actual record type/session/ownership remain unknown. |

Both the global hook and Mobile Flow use owner-scoped atomic claims and reread the
claimed durable photo before side effects. Registration/discard coordination and
idempotent registration remain intact. This work does not duplicate overlapping
upload work or extend already-mounted discarded-survivor coverage.

## Validation evidence

Bound tier: **test-heavy**, unchanged `docs/validation/manifest.json`, workload
SHA-256 `2e719de508c6cb6ecb2776ba0a18be40f2243ec75132ccd358eca3ab0da13840`.
It invokes `scripts/run-browser-tests.mjs` and discovers both changed spec files
through the existing Playwright `tests` directory configuration.

Supported command:

```sh
TASK_ID=0e833647-1684-4124-8cd9-b9ac87dc39ff \
TASK_PLAN_FILE=.local/tasks/0e833647-1684-4124-8cd9-b9ac87dc39ff.md \
npm run gate:run -- --tier test-heavy
```

- Focused attempt `5b35935c-ea46-432d-8dee-af7cfc7702b0`: FAIL, all four
  initial fixtures failed to mount. Fixed test-only module imports to reuse the
  real optimized query context and React default export; not a product baseline.
- Focused run `a21a90ac-078a-4fae-b660-890ea26b2c9d`: **6/6 executed cases
  passed**, compiler checks passed. Gate correctly labels filtered diagnostics
  INCOMPLETE for full-tier purposes; no bound-tier PASS is inferred.
- Focused mobile run `b74ca0b9-f525-4957-9345-a694d7da4dc0`: **1/1 executed case passed**, including current-session
  fresh-claim restoration, visible in-viewport discard, retained other-session
  photo/entry and entry-only pending count. Compiler checks passed. This filtered
  diagnostic is likewise not the full-tier completion result.
- Full workload and mobile fixture outcomes: recorded after dispatch in final
  results below. This pre-dispatch document is not a claim that they have run.
- Local browser matrix enables Chromium desktop and mobile Chromium.
  WebKit is CI-only unless explicitly enabled and is not claimed locally.
- No ignored baseline exists. The existing mobile settings-restoration timeout
  watch is non-ignored; a passing retry does not establish pre-existing provenance.
- First bound run `ef241f57-223a-456f-9ae4-acbe1add47ad`: **FAIL**, 232 seconds.
  Startup, startup boundaries, schema, migration/release contracts, workspace
  skill contract, compiler, storage lint/contract and port scan passed. Unit
  tests reported 499 passed, one failed, two expected skips; the bounded saved
  tail omitted the failing case. Eight later steps, including browser-tests,
  were NOT_REACHED. Source fingerprints matched throughout.
- Supported unit diagnostic `e72d1333-1b9b-41e6-a6e3-99e3de04b64c`: **500 passed,
  zero failed, two expected skips**. A temporary ignored output-capture helper
  produced no extra artifact and was removed. The original failure identity is
  unverified; the retry is not pre-existing provenance and does not waive the
  missing heavy steps. A fresh complete heavy run is required and planned.

## Production boundary and next evidence

No production queue or browser storage was inspected, cleared or altered; no
production photo was uploaded and no deployment was performed. The reported
original photo has not been declared recovered.
To identify it requires separately authorized, privacy-safe inspection of the
affected browser's explicit-owner record type, session, claim/deadline state and
upload-versus-registration response, plus deployed-build parity. Do not clear
browser storage, force claims or upload an original as a diagnostic shortcut.
No new material F-002 repair is authorized by this investigation.

## Final results

**PASS — complete admitted `test-heavy` workload.**

- Run: `ce13873b-c871-48f4-b03e-6147fef1d1d7`, revision 1, unchanged plan,
  tier and workload hashes above. All **19 stages PASS**, no NOT_REACHED stages.
- Duration: 1,875,634 ms (31 minutes 16 seconds), within the 2,040,000 ms bound.
- Tested revision: HEAD `55c8eb62a58886e9edad025b9c4510e892d69456` plus the
  task delta; before/after source fingerprint both
  `55e0f427f6dd743a4d423fba087a695e4deca14901f3f6f44dff2f97fdc0f796`.
  The final addition to this document records observations only, after the run;
  no application, test, dependency or workload input changed after PASS.
- Unit suite: **500 passed, zero failed, two expected skips**.
- Browser suite: **275 passed, two expected skips, zero unexpected failures,
  zero flaky outcomes**, desktop Chromium and mobile Chromium. All six new
  transition cases, the mobile mismatch case and existing restoration,
  discard, cooldown, claim-expiry and idempotent-registration coverage passed.
  Local WebKit remains unverified, as declared before dispatch.
- R1, R2 and R3: delivered and passed in the complete bound run, not merely
  inferred from the earlier filtered diagnostics.
- F-001: repaired and locally browser-verified. F-002: the account-wide versus
  current-session/type discrepancy is reproduced; the reported production
  record and its sync-blocking cause remain unresolved, not refuted or fixed.
- The first failed unit attempt remains recorded as a failure with its missing
  case detail disclosed above. It was not ignored or classified pre-existing;
  a fresh full workload, rather than an intermittent-failure waiver, established
  this PASS. No baseline record or runner policy was changed.
- Normal development workflow restarted successfully; the signed-out
  390×844 landing page rendered without an account queue indicator. Signed-in
  queue behavior was exercised by the browser suite, not by that screenshot.
- Optional follow-ups were proposed through the dedicated route: a read-only
  session/type breakdown and test-only late verified-alias coverage. Neither
  was implemented or used to defer R1/R2/R3.

Run observations and target identities are retained in the committed Unified
registry objects for this task. Environment-local detailed logs are under
`.local/failure-gate-unified/runs/`; the browser report is the generated
`test-results/failure-gate/playwright.json` from this run.
