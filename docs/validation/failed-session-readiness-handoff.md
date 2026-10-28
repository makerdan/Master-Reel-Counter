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
