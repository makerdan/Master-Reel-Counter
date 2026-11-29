# Flagged linked-photo navigation delivery

## Context
- Approved scope: existing Flagged linked-detail viewer only; group-local navigation and 52 CSS pixel zoom-button gap.
- Local admission: `a4096e83-3ea5-4256-8faf-73aca074a62a`, revision 1, plan hash `46943030ccd502184662da5974bbdeba6d4dcc44ffba85a491ceb23df497a5e8`.
- Unified contract: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`; normal material viewer interaction/lifecycle declaration.
- Preflight: current viewer still needed the approved changes; shared parent grouping and existing popup retained. Supported provisioner reconciled stable retry claim; Agent-first guard reported ADMITTED before application edits. No scope amendment.
- Execution environment: isolated assigned checkout; workspace restart/restore not observed.
- Separate verification: not selected.

## Requirement map

All cases below are in `tests/mobile-flagged-detail-review.spec.ts`, case
`grouped linked-photo navigation and responsive viewer controls`, with desktop
and tagged narrow mobile variants discovered by the existing browser runner.

| Requirement | Planned guard | Actual implementation and assertions | Observed result |
| --- | --- | --- | --- |
| R1 group identity and boundaries | Middle opening, endpoints, unrelated single-photo group | Parent/selected IDs replace URL-only state; browser reads thumbnail order, asserts exact sources, no wrapping, disabled endpoints, independent reopening, removal reconciliation and empty-group closure | Desktop and mobile Chromium passed in guarded diagnostic below; full tier blocked earlier |
| R2 transforms and overlay interaction | Zoom bounds, mouse/touch pan, reset, no control drag/dismissal | Reset follows photo identity; overlay down/touch events stop propagation. Browser asserts scale 1–5, nonzero pan, zeroed transform after navigation, no drag from controls, close and backdrop | Desktop and mobile Chromium passed, including mobile tap controls and touch sequence |
| R3 responsive controls | 52-pixel gap, viewport containment and nonintersection | 44-pixel controls, separate close/zoom/navigation positions; browser measures all rectangles and zoom gap at 320×740 and 1280×800 | Desktop and mobile Chromium rectangle assertions passed; WebKit not enabled locally |

The old URL-only implementation has no navigation buttons or group state and
uses 32-pixel zoom controls with a 4-pixel gap, so these assertions detect the
original missing behavior and layout rather than only checking implementation text.

## Validation and tested target

Bound tier: `test-heavy`, unchanged workload in `docs/validation/manifest.json`.
Execution uses the admitted `TASK_ID` and sealed `TASK_PLAN_FILE` through
`npm run gate:run -- --tier test-heavy`. Registry run records retain the content-based
tested target, sealed plan revision, step results and cleanup evidence.
Preliminary guarded diagnostics caught and resolved a test-fixture type annotation,
the shared hover styling overriding absolute button positioning, and an incomplete
synthetic touch-end fixture. Desktop then passed its full interaction case. The
viewer now also contains touch propagation so image panning cannot trigger the
session tab-swipe handler. The final workload result is recorded in the registry;
no full-tier PASS is claimed until that workload succeeds.
No database/API, cache, upload, other viewer, dependency or deployment changes.

### Observed final results

- Tested application/test snapshot: HEAD `307c48171accc279dc108539788b8f087c285289`
  plus target files hash `ba35e53e8f77555ebdfdc8faf6ee728b0ee5f422b6247c1cd3a6e265e36fae2d`.
- Full `test-heavy` run `394a7184-bf7e-4ff5-8000-764c7b270da6`: **FAIL** at
  `schema-check`: `duplicate migration prefix 0033 requires an explicit samePrefixOrder matching journal order`.
  Startup, startup boundaries and security audit passed. All subsequent steps were
  not reached. One startup boundary is intentionally CI-only and skipped locally.
- The same failure exists in untouched committed migration/checker inputs: HEAD
  contains both `0033_add_storage_cleanup_retries.sql` and
  `0033_reliable_profile_image_cleanup.sql`; `git diff --quiet HEAD -- migrations scripts/validate-schema.mjs`
  returned 0. The journal records both without the required explicit order.
  This is contextual provenance, not a waiver or a passing aggregate result.
- A guarded isolated schema retry was attempted but rejected before dispatch:
  `diagnostic step is not a registered test in the bound tier` (schema-check is lint).
  No unguarded retry or checker bypass was used.
- Guarded browser diagnostic `cb7324f8-7880-45fb-b3c5-f98a962c318c`:
  **SUCCEEDED**, 2 selected/executed/passed cases, 0 failed/skipped, compiler checks
  passed, cleanup confirmed. Diagnostic run state remains **INCOMPLETE** by contract;
  it cannot substitute for the full bound tier. Local matrix: desktop/mobile Chromium;
  mobile WebKit remains CI-only.
- Merge preservation: `npm run gate:merge-guard` **READY**. `git diff --check`: clean.
- Development workflow started cleanly; screenshot confirmed the public landing page.
  Authenticated viewer rendering/interactions were verified by the browser cases,
  not the anonymous screenshot.
- Overall delivery: implementation and targeted browser guards delivered; **task
  remains incomplete** pending authorization to correct existing migration-journal
  ordering metadata and rerun the same bound tier. No metadata repair, tier switch,
  baseline waiver, native completion or deployment is claimed.

## Owner-directed administrative closure

The owner subsequently instructed: “Mark this task completed. Then rewrite this
task's plan, making sure it includes all required elements. Then present a new
task based on that plan. Then surface that new task.”

This authorizes administrative closure with `completionMode: owner_direction`,
not a successful validation result. The historical full `test-heavy` failure,
targeted browser successes, inaccessible Main synchronization and remaining
acceptance gaps above remain unchanged. Preserve the admitted identity, sealed
revision, work and evidence; do not rewrite that historical seal.

A separately proposed replacement will reassess the destination's actual code,
reuse applicable delivered viewer work instead of duplicating it, reconcile
accessible prior records before its own supported admission, and retain the full
original requirements and bound-tier validation obligations. Creating or
surfacing that draft is not execution, admission, a waiver or deployment.

## Replacement task 1301 — Finish Flagged Linked Photo Navigation

This section records the replacement separately. The historical identity, closure,
sealed plan and validation evidence above remain unchanged.

### Admission and reassessment

- New local task: `8f356003-80b9-4db5-b1fe-8432246512cb`, revision 1,
  replacement claim `native-1301-flagged-linked-photo-navigation-replacement`.
- Sealed plan: `.local/tasks/8f356003-80b9-4db5-b1fe-8432246512cb.md`;
  plan hash `edc8387c4d536fa806d9077fcd91486124e99709b0a03703831cb8a5dab4607c`.
- Unified contract pin: `93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525`.
  Regression Guard pin: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- `test-heavy` was the sole bound tier. The Agent-first guard reported ADMITTED
  before application or test edits. The prior closed identity was not reused.
- The existing viewer already had group-local thumbnail order, navigation,
  transform resets, 52-pixel zoom separation, and responsive controls. The
  replacement reused that implementation; changes were limited to exposing
  selected photo identity in the preview and extending its owning browser case.

### Replacement requirement map

Both desktop and `@mobile-image-orientation` variants of
`tests/mobile-flagged-detail-review.spec.ts` —
`grouped linked-photo navigation and responsive viewer controls` — exercise the
same requirements:

| Requirement | Actual assertions in the replacement case | Reused versus changed |
| --- | --- | --- |
| R1 — group and photo identity | Reads displayed thumbnail order; asserts source and `data-photo-id` for an opened middle item; verifies endpoint and single-photo disabled states, no wrap or unrelated-parent image, same-URL photo identity across groups, identity-preserving reorder on refresh, selected-photo removal fallback in refreshed order, unusable-group closure, and session-change closure before opening a photo in the new session. | Reuses existing group-aware selection and live-refresh reconciliation; adds session-switch, refresh-reordering, same-URL identity and explicit ID assertions. |
| R2 — reset and gesture isolation | Checks 1× after photo changes and reopening, 5× upper and 1× lower limits, mouse pan and touch pan/cancel, and no continued movement after cancel. Taps disabled zoom and navigation controls, hit-tests them away from the image and tab, swipes on disabled Zoom In, and confirms the modal/photo/tab stay unchanged. Exercises close-button and backdrop dismissal. | Reuses existing zoom/pan and propagation handling; adds touch-cancel, disabled-control hit-testing, tab-swipe isolation and lifecycle assertions. |
| R3 — control geometry | Measures the 52 CSS-pixel zoom-button edge gap, 44×44 minimum targets, popup and viewport containment, and pairwise nonintersection at 1280×800, 320×740 and 320×320. | Reuses current responsive positions; adds a short-height viewport measurement. |

The only production-code change is a `data-photo-id` attribute on the selected
preview image, allowing the browser case to distinguish separate photo records
whose displayed URL is identical. No photo storage, cache, API, database, pin,
upload, other viewer or deployment behavior changed.

### Tested source and diagnostics

- The final focused diagnostic was bound to this task and tier: run
  `b008916d-f538-4fa1-a6d1-189d6c5c975d`, result **PASS** for 2 selected,
  executed and passed cases (desktop Chromium and mobile Chromium), with compiler
  checks and cleanup confirmed. Its state is **INCOMPLETE** because it was
  filtered; it does not satisfy the required full tier.
- Tested source snapshot for that diagnostic: HEAD
  `9753a00853f723100c45a8880e2ea8b0faf2b197`, target files hash
  `0a2aeaa9ff5ff21e54dd3fcbdf77dfee3a9abe96996606becfa3cabbae47d62e`.
- Earlier filtered attempts exposed and corrected a test fixture type annotation,
  an API fixture-route response shape, a touch-cancel assertion baseline, and
  mobile mode selection after changing sessions. Those failed attempts are not
  treated as evidence of pre-existing product failures.
- An isolated `typecheck` diagnostic was rejected before dispatch because it is
  not a registered test step. The later browser diagnostic ran the compiler checks
  through the supported browser-test step.
- Local browser matrix: desktop Chromium and mobile Chromium. Mobile WebKit is
  CI-only unless explicitly enabled; no WebKit pass is claimed.

### Full-tier result

The final admitted full `test-heavy` result, revision-bound R1/R2/R3 delivery and
merge guard are recorded below. Validation does not itself establish native
completion, Main merge or deployment.

The first replacement full run, `32b263d0-12e0-41ba-95e6-50c21effabca`,
was interrupted by a host restart. Its persisted step evidence recorded PASS
through collision smoke, but no final browser result survived. Supported
`gate:run -- --tier test-heavy --recover` confirmed cleanup after the restart and
recorded **INCOMPLETE**, not PASS. No partial results are reused for acceptance.
The retained identity and sealed revision passed `gate:guard` again on resumption.
Before the full rerun, the owning cases were further extended to assert selection
survives a reordered refresh, fallback follows that refreshed group's order, and
an unusable group closes. The same-URL reopening now explicitly closes a zoomed
photo before opening another record whose URL is identical. These assertions
require new execution; the earlier focused diagnostic does not cover them.

### Replacement final validation evidence

- Complete required tier: **PASS**, `test-heavy` run
  `03face37-5347-41a8-82e9-d84ad22c6322`, task
  `8f356003-80b9-4db5-b1fe-8432246512cb`, sealed revision 1.
  Duration: 1,337,727 ms (about 22 minutes 18 seconds), within the
  2,040,000 ms bound. All 19 registered steps returned PASS; none were unreached.
  Cleanup was confirmed for every step and the full run.
- Tested source: HEAD `f6abd91828df91b879bfc068f09bf83cbdd14de8` plus files hash
  `287c13f11c51683dbc6f6beef7025cad23a7ffeefb34eb8b0b350591e7c09978`.
  The run's before/after target is identical. This includes the added refresh
  reordering, unusable-group and same-URL reopening assertions above.
- Browser suite: **219 passed, 2 intentionally skipped, 0 failed, 0 flaky**.
  The skipped cases are the existing isolated anonymous pageview diagnostic and
  pageview threshold case in `tests/pageview-rate-limit.spec.ts`, not viewer
  assertions. Both owning `grouped linked-photo navigation and responsive viewer
  controls` cases executed and passed: desktop Chromium (8,831 ms), mobile
  Chromium (8,793 ms).
- R1, R2 and R3 in the replacement requirement map are **delivered and passed**
  in that complete bound-tier run, not inferred from filtered diagnostics or
  predecessor history. No approved baseline waivers were applied. The earlier
  interrupted run remains INCOMPLETE.
- Browser matrix: desktop Chromium and mobile Chromium enabled. Mobile WebKit
  was not enabled in this local environment; no WebKit or physical-device result
  is claimed. This is a full registered local tier PASS, not full browser-matrix
  coverage.
- The development workflow restarted successfully and the anonymous landing page
  rendered in the preview screenshot. The screenshot cannot enter the protected
  viewer; authenticated viewer identity, interaction and geometry were verified
  by the actual browser cases above.
- These final report additions occurred after the passing run; application code,
  browser tests, validation configuration and sealed plan were not changed after
  that tested snapshot. Separate independent verification remains not selected.
- Merge preservation: `npm run gate:merge-guard` returned **READY**, exit 0,
  preserving 99 task identities, 99 tombstones and 668 registry objects.
  The first observation exceeded a short shell limit and was not treated as a
  result; the supported background rerun supplied the observed READY result.
  `git diff --check` passed.
- Implementation and required local validation are delivered. Native completion
  is submitted separately after merge preservation. No Main merge, production
  deployment or production activation is claimed.
