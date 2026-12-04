# Team popup mobile delivery

## Governing context

Assigned scope: fit the existing Team Management popup on mobile, without changing
collaboration, backend, shared dialog defaults or Mockup Sandbox.
Material existing usability/accessibility repair; normal Regression Guard form.
Independent verification: not selected.

Admitted identity: `c8dd0487-14a8-40b1-b227-1a7e9d2847d5`, revision 1.
Plan hash: `54eba23734d6fe8053a85462594a9b5dd7d0ceae1dd8f4ff2522a5e450f29074`.
Unified contract: `adf23227add37a8fe513f7907baacfbe63cc9c5cf1eb1bed1b6aaa27401657b5`.
Regression Guard: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
Pre-implementation guard: ADMITTED, revision 1. No amendments.
Current baseline catalog inspected: two non-ignored intermittent watches; none
ignored or owned here.

Retain architecture: local Tailwind geometry and content-shrink/wrap changes,
using the existing shared Radix dialog. No new dependencies or framework needed.
The title/close remain outside a single vertically scrolling body, with 8px
minimum screen clearance, vh fallback and dynamic viewport height support.
Desktop retains the centered 448px maximum width and 24px padding.

## Requirement map

All cases live in `tests/team-dialog-mobile.spec.ts`, discovered by the existing
Chromium project via the `browser-tests` step in `docs/validation/manifest.json`.
Deterministic response data includes 18 long-named members and an uninterrupted
long invite URL, rendered by the real authenticated session/TeamDialog.

| Label | Planned recurrence | Delivered assertions | Outcome |
| --- | --- | --- | --- |
| R1 | Portrait 320×568, 390×844, landscape 667×375 and resize overflow | Dialog edges retain screen clearance; dialog/body scrollWidth ≤ clientWidth + 1; each control fits body bounds; long URL remains available. Resize while open across all sizes. Isolated old-style grid/full-width fixture fails the same containment predicate and overflows horizontally. | PASS in full bound run below |
| R2 | Long content hides last-member actions or dismissal | Body overflows vertically; scroll to final member, select Viewer, observe PATCH, trial-click transfer, click remove and observe DELETE. Assert title/close fully in viewport after scroll; close button and Escape dismiss. Invite username POST and all tab inputs/actions fit and are usable; external mail launch intentionally trial-only. | PASS in full bound run below |
| R3 | Desktop stretches or loses controls | 1280×900 case asserts 448px centered dialog and runs the same tabs/member workflow. | PASS in full bound run below |

## Validation

Bound tier: `test-heavy`, the lightest registered browser-capable workload.
Invocation:

```sh
TASK_ID=c8dd0487-14a8-40b1-b227-1a7e9d2847d5 \
TASK_PLAN_FILE=.local/tasks/c8dd0487-14a8-40b1-b227-1a7e9d2847d5.md \
npm run gate:run -- --tier test-heavy
```

Initial focused diagnostic `08c307b2-5269-4aa1-b77a-6ebf48931a77`: 6 executed,
5 passed, 1 failed before opening Team in landscape because the unrelated
first-run welcome dialog intercepted the trigger. The fixture now dismisses
onboarding through its real button and uses the signed-in owner's identity,
avoiding an unrelated ownership-change warning. No product change followed
this fixture failure.

The preview restarted successfully and its signed-out mobile landing page
rendered; that screenshot does not verify the protected Team popup. Preview
was stopped before validation so tests exclusively own their isolated servers.

## Actual bound results

Full run `4e81d596-b8e7-4a34-9a4b-4c901e106894`, 2026-12-04:
all 19 steps executed; 18 non-browser steps succeeded, browser results were
285 passed, 2 existing skips and exactly 1 failure. All six Team popup cases
passed, including all four fixed viewports, resize-without-reopening and the
negative control. Existing skips are the pageview diagnostics already declared
in that suite; no cases were disabled by this task.

Tested HEAD: `bc87c827541495319339114b9ab6dfcad543062b`.
Tested source fingerprint: `045e7104a1749b847180aef0594b710688eac8abf49167a3854cc1f1b4298ad6`,
identical before/after both the full run and retry.
Workload fingerprint: `2e719de508c6cb6ecb2776ba0a18be40f2243ec75132ccd358eca3ab0da13840`.
Evidence: retained registry events/objects for this admitted identity and runs;
local raw records are `.local/failure-gate-unified/runs/<run-id>.jsonl`.
The full Playwright report is `test-results/failure-gate/playwright.json`
(start 21:35:17Z, duration 1,658,500ms). Local generated reports are not shipped
as application assets.

The one failure was
`tests/review-tab.spec.ts` → `R1 R2 two collaborators refresh committed decisions and recover after readmission @review`:
“review reads must succeed”, expected `[]`, received `[401]`.
Supported one-case retry `27cc696b-10b7-4886-87b1-314dc8194ecc`
executed exactly one case and passed on the identical target:
`diagnostic.outcome: SUCCEEDED`, 1 executed/1 passed/0 skipped.
Its diagnostic-only top-level state remains INCOMPLETE and CLI exits 1 by design;
it is not a separate full-tier PASS.

**Assessment: PASS under Single intermittent failure.** The full run is complete
and has exactly one failing test. The review test, its file/suite/fixtures and
directly exercised ReviewTab, realtime and auth sources are untouched. The only
product diff is TeamDialog presentation, and that review case never opens it.
The retry establishes intermittency, not pre-existing provenance. The raw full
runner remains FAIL; it was not rewritten. A non-ignored baseline watch records
the observation, not permission to ignore future failures.

`[INTERMITTENT] tests/review-tab.spec.ts — failed in run, passed on isolated retry; diff untouched`

No application/test changes followed these results. Final changes to this
handoff and the non-ignored baseline watch record evidence only; they are not
claimed as part of the earlier tested fingerprint. No full-suite rerun is
required by the governing untouched-source branch.
