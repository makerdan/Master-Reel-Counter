# Failed session readiness and explicit Retry

## Context and preflight

- Approved scope: test-only coverage; production behavior, entry helper,
  authentication, uploads, WebSockets and project selection remain unchanged.
- Local identity: `a2e0a0ee-e3d5-4a00-83b7-2b3d10b63ccd`, revision 1.
  Plan hash: `031bf457e141e377f850968115f4ee1e07084fb9d96a0f4951de62ea1515ce95`.
- Unified contract: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
  Regression Guard: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: pure test work, non-material, self-satisfying. No production
  defect or material amendment identified during preflight.
- The baseline catalog was readable and empty. Admission and `gate:guard` passed.
  Other historical missing-plan records are scoped to their own identities.
- Light assessment: retain the existing helper and one isolated browser case;
  no new abstraction, policy, workload or runtime control is warranted.
- Separate independent verification: not selected.

## Requirement/assertion map

Case: `rejects failed session readiness without toggling and recovers through Retry
@mobile-image-orientation` in `tests/mobile-photo-upload.spec.ts`.

| Label | Planned contract | Delivered assertion | Result |
|---|---|---|---|
| R1 | Failed readiness must not imply full mode | A real isolated session's exact GET returns controlled 503; error and Retry are visible, toggle/header absent; one helper invocation rejects at its normal bound; error remains and click history is empty. No sleeps or automatic helper retries. | PASS in focused diagnostic `c26a689e-985b-485a-8cd2-e62efacb33fd` and full-tier run `f108fda1-0e5d-44d8-ac41-e1dfc665101b`. |
| R2 | Explicit Retry restores real readiness | Dismiss first-visit welcome normally, remove only the GET override, click existing Retry once, observe successful real GET with matching ID, invoke entry once; header, session name, aisle input and Reel IDs label visible, Retry absent, click history still empty. | PASS in both the focused diagnostic and final full-tier run; no unreached assertions. |

The test is selected by the unchanged phone-project tag policy. It neither
intercepts uploads/WebSockets nor substitutes authentication/session creation.
The no-click assertion detects an accidental disabling toggle even if the helper
later reaches capture.

## Validation

Bound tier: `test-heavy`; definition: `docs/validation/manifest.json`.
Supported execution uses the above `TASK_ID` and `TASK_PLAN_FILE` with
`npm run gate:run -- --tier test-heavy`. Browser diagnostics use that same bound
route with `--step browser-tests --file tests/mobile-photo-upload.spec.ts`,
retaining compiler checks. Results, failures and not-reached checks will be
recorded below; admission is not a workload PASS.

### Initial full-tier run (before setup correction)

- Run `a3acbb4d-2322-4637-9122-1c9e2e0a6133`: **FAIL**, 832823 ms.
  Evidence: `.local/failure-gate-unified/runs/a3acbb4d-2322-4637-9122-1c9e2e0a6133.jsonl`.
  Target HEAD `7289b31e19c0837d97689ba48d649f7b3021fa2e`, files hash
  `2fa8567dd5a471ae74613150fb56b960317334daaf5bfa53d48209cd8a058314`.
- All 18 non-browser steps passed. Browser aggregate: 104 selected,
  101 passed, 1 failed, 2 skipped, 0 flaky.
- R1 reached and passed. R2 was **not reached**: the first-visit welcome
  dialog intercepted Retry's click; the waiting real-response promise also
  timed out. Both errors are retained in the run evidence and browser report.
  This is a test setup defect, not classified as pre-existing or ignored.
- Correction remains within the admitted test-only scope: dismiss welcome
  through its real Not now control before Retry, observe click/response together,
  and require helper rejection specifically from its readiness assertion.
- Existing browser skips are the two `pageview-rate-limit.spec.ts` cases;
  no new skip or selection rule was added.

### First file diagnostic

- Run `aef86f1c-3676-4877-8600-577d8c06ed0e`: **FAIL**, 172456 ms.
  Eighteen cases executed: 17 passed, 1 failed, none skipped/cancelled.
  Compiler checks passed before browser dispatch.
- The new case rejected at the intended `toBeVisible` readiness assertion,
  but matching the entire formatted `expect(locator).toBeVisible` expression
  failed because Playwright inserts terminal styling. Recovery was not reached.
  Narrowed the matcher to the stable `toBeVisible` method name, which still
  distinguishes readiness assertion failure from an attempted toggle click.
  No product failure or ignored baseline is claimed.

### Corrected focused diagnostic

- Run `c26a689e-985b-485a-8cd2-e62efacb33fd`: one selected/executed case,
  **1 passed**, zero failed/skipped/cancelled; both R1 and R2 reached.
  Compiler checks passed. Target files hash:
  `f3c7dde6e7f9ba35b690669497809610d1fcfb00653214ed64ad4f259eb69589`.
- Command: bound `gate:run --tier test-heavy --step browser-tests --file
  tests/mobile-photo-upload.spec.ts --pattern 'rejects failed session readiness'`.
- The runner correctly records this successful diagnostic as **INCOMPLETE**
  for full-tier completion. It does not replace the required unfiltered run
  or establish pre-existing provenance for either earlier failure.
- At that point, remaining validation was the full bound tier on the corrected test.
  Existing passing file-diagnostic cases are unaffected by the matcher change.

### Final full-tier result

- **PASS** — `gate:run --tier test-heavy` with the admitted identity and plan.
  Run `f108fda1-0e5d-44d8-ac41-e1dfc665101b`, 785107 ms, exit 0.
  Evidence: `.local/failure-gate-unified/runs/f108fda1-0e5d-44d8-ac41-e1dfc665101b.jsonl`.
- All 19 registered steps passed; no step was not reached. Browser aggregate:
  **104 selected, 102 passed, 2 unchanged intentional skips, 0 failures,
  0 flaky**. Both R1 and R2 passed on mobile-chromium, attempt 0.
  Existing phone-project selection is unchanged; no WebKit result is claimed
  for this Linux host.
- Tested HEAD: `7289b31e19c0837d97689ba48d649f7b3021fa2e`.
  Source fingerprint: `0b9686c97fae612e16f5f590579b32bb0348b55eed44524c2994fdc141c08565`,
  identical before/after. Test-file SHA-256:
  `7090f1c7a58abe23a713283c2faa38aae33a706ab05d5ea5228f96e1631fe7e9`.
- Only this result record was finalized after the run; executable test,
  application, dependency and validation files were not subsequently changed.
  Earlier failures remain recorded above, not reclassified or erased.
- Development workflow started cleanly after validation. Public landing-page
  screenshot rendered normally. Its anonymous auth-user request returned the
  expected 401; existing development-key and PostCSS warnings were visible.
  Authenticated error/recovery evidence comes from the real browser tests,
  not the unsigned screenshot.
- No production behavior, helper, upload, WebSocket, authentication,
  dependency, validation command or project-selection changes were made.
  No deployment or independent verifier was performed.

## Repeated explicit Retry failure and recovery

### Context and preflight

- Scope: extend the existing phone browser case only; production behavior,
  helper, authentication, uploads, WebSockets and project selection remain
  unchanged. Stop and amend if a product defect is discovered.
- Assigned task: 1044. Ordinary execution authorization was explicitly given
  in this conversation.
- Local identity: `c6bb8b3f-b6a7-4bc9-95aa-536984ef06e9`, revision 1,
  stable claim `native-1044-catch-repeated-session-retry-failures-before-recovery-breaks`.
  Plan hash: `295d44b05d745815af50ec8dadc0379fd83b05e45063651f5f520bbab5bc3e96`.
- Unified contract: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
  Regression Guard: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: pure test work, non-material, self-satisfying. The valid
  baseline catalog was empty; no failures are waived.
- `gate:guard -- --tier test-heavy` passed before implementation. The selected
  workload includes `typecheck` and authenticated phone `browser-tests`; the
  local `gate:status` historical blockers are scoped to older task identities.
- The existing query client has automatic query retries disabled. The test
  explicitly fails one exact session GET during initial load and one on the
  first Retry click, then removes only that route for the second Retry.
- Separate independent verification: not selected.

### Requirement/assertion map

Case: `rejects failed session readiness without toggling and recovers through Retry
@mobile-image-orientation` in `tests/mobile-photo-upload.spec.ts`.

| Label | Planned contract | Delivered assertion | Result |
|---|---|---|---|
| R1 | Initial failed session read remains a recoverable error | Assert the isolated session GET returns 503; the error and enabled Retry are visible; the capture toggle, header, aisle, file input and upload button are absent; helper behavior does not produce toggle clicks. | Passed in the clean isolated diagnostic and full-tier rerun. |
| R2 | First explicit Retry may also fail without losing recovery controls | Dismiss onboarding through its real Not now button, click Retry once, assert exact GET returns 503, error and enabled Retry remain, capture controls stay absent, and click history remains empty. | Passed in the clean isolated diagnostic and full-tier rerun. |
| R3 | Second explicit Retry restores real readiness | Remove only the exact session GET route, click Retry again, assert successful HTTP 200 and matching session ID, then require capture header, matching session name, aisle input and Reel IDs toggle with no Retry and zero toggle clicks. | Passed in the clean isolated diagnostic and full-tier rerun. |

The test keeps the real authenticated session creation and uses no automatic or
helper retries. Only GETs for this one session path are controlled. Upload,
WebSocket and project-selection behavior are untouched.

### Validation

Bound tier: `test-heavy`, defined by `docs/validation/manifest.json`.
Supported execution uses this task's `TASK_ID` and `TASK_PLAN_FILE` with
`npm run gate:run -- --tier test-heavy`. A supported file/case diagnostic may
retain compiler checks but cannot replace the full tier. Results, browser
project coverage, failures and not-reached assertions will be recorded below
after the run; no workload PASS is claimed here.

#### Focused browser diagnostics

- Run `6eb18fe6-9dc3-4c3c-8bc9-17ff64ff05cf`: **FAIL / NO_MATCH** before
  browser cases executed. The exact `--case` selector was anchored to the test
  name without its parent describe title. Compiler checks passed; zero browser
  tests were selected. This is a selector failure, not an application/test
  assertion failure, and no failure is classified as pre-existing.
- Run `fa040a45-56f6-4330-ac38-091d787bc182`: focused diagnostic **SUCCEEDED**;
  one case selected and passed on `mobile-chromium`, zero failed/skipped/
  cancelled. Compiler checks passed. A concurrent `test-heavy` process was
  later observed during this run window, so repeat it without overlap before
  treating it as independent evidence.
- Supported diagnostic selector: `--step browser-tests --file
  tests/mobile-photo-upload.spec.ts --pattern 'rejects failed session readiness'`.
- The clean isolated diagnostic and final unfiltered run results are recorded below.

#### Full-tier attempt with an observed browser-state overlap

- Run `707d3a33-30f4-45b0-84fc-86abcf753da8`: **FAIL**, 772003 ms;
  evidence `.local/failure-gate-unified/runs/707d3a33-30f4-45b0-84fc-86abcf753da8.jsonl`.
  The 18 preceding registered steps passed; `browser-tests` failed and no
  later steps were not reached. Tested HEAD `a67a0ad946571d7018afe744537756e8598435b5`,
  fingerprint `5db86361131559dd3559f64e3ca0b2dd9cead436992a3aa9ba8766405193dbfd`.
- The saved Playwright JSON report records 30 passed, 73 failed, 3 skipped,
  zero flaky. The changed case failed in `createSessionViaApi` with
  `403 {"message":"pending_approval"}` before its page and retry assertions.
  Across the suite, 51 failures had the same approval response and three
  Clerk setup failures reported that the disposable user could not be found.
- An unrelated `npm run test-heavy --allow-no-plan` process was observed
  running at the same time as this task's browser step. These outcomes are
  preserved as a failed, overlapped run; they are not waived, called
  pre-existing, or treated as evidence of an application defect. The overlap
  is consistent with shared authenticated-browser-state interference.
- After that process exited, no other `test-heavy`, gate-run or browser-test
  process remained. The clean isolated diagnostic and full-tier results below
  were collected afterward. No application or test source change was made in
  response to the overlapped run.

#### Isolated rerun

- Run `d4201311-1226-498f-bd97-09e165bfd781`: diagnostic outcome
  **SUCCEEDED**, one exact case selected and passed on `mobile-chromium`,
  zero failed/skipped/cancelled, and all compiler checks passed. The gate
  record is **INCOMPLETE** as expected for filtered diagnostic scope; this
  does not replace the full tier or establish pre-existing provenance.
- Command: bound `gate:run -- --tier test-heavy --step browser-tests --file
  tests/mobile-photo-upload.spec.ts --pattern 'rejects failed session readiness'`.
  No competing test-heavy, gate-run or browser-test process was observed at
  dispatch. Diagnostic target fingerprint:
  `c9f7287f84cb63af09d9551b9761fd312a65474710c3ac872a39a71445e1166a`.
- Run `1b613791-6e37-4883-98cf-69bc03f15f17`: clean unfiltered **PASS**,
  738214 ms; evidence `.local/failure-gate-unified/runs/1b613791-6e37-4883-98cf-69bc03f15f17.jsonl`.
  All 19 registered steps passed; no step was not reached. Browser aggregate:
  **104 passed, 2 unchanged intentional skips, 0 failures, 0 flaky**.
  The changed case passed on `mobile-chromium` at attempt 0. The projects in
  this local run were `chromium` and `mobile-chromium`; mobile-WebKit remains
  CI-only and is not claimed here.
- Tested HEAD: `a67a0ad946571d7018afe744537756e8598435b5`; source fingerprint:
  `d992c05a3c7e7a1015ef58d84f86d3c2e56594ee575c4f58344b677388a25e9c`,
  unchanged through the run. Test-file SHA-256:
  `34974c6293da8d4c0946e2190a159f155a8c2467e40e05d63c873bb812ac98f1`.
- The full-tier failure from run `707d3a33-30f4-45b0-84fc-86abcf753da8`
  remains preserved as the first, overlapped attempt. The clean full run
  subsequently passed without another validation process observed at
  dispatch or during the mid-run process check; no failure was waived or
  classified as pre-existing.
- Only this handoff result record was updated after the clean run. The test,
  application, dependency and validation-workload sources were not changed
  afterward. No deployment or independent verifier was performed.

### Separate unavailable-session observation

- During follow-up review, the authenticated session endpoint's 404 response
  (used for both missing and inaccessible sessions) was found to enter the
  generic session-load error state, which presents Retry and a temporary
  connection message instead of the page's neutral not-found state. This is
  outside the repeated-503 case delivered here; no production behavior was
  changed. Any fix must preserve the indistinguishable 404 privacy boundary and
  keep transient 5xx failures retryable.
- The user requested a short prompt for fixing this separate defect. It is
  proposed separately as an unadmitted follow-up; it is not authorization to
  implement the product change in Task 1044.
