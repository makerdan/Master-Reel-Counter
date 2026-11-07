# Floor label horizontal layout

## Scope and admission

The approved change is presentation-only in
`client/src/pages/session/MobileCaptureView.tsx`: the checkbox stack uses
`w-max self-start` instead of `w-full`, and only the floor-label text gains
`whitespace-nowrap`. The three capture columns and all handlers are unchanged.
Quick Entry, Single Entry Mode, backend services, dependencies, text, text size,
colors, and checkbox dimensions are unchanged.

Execution identity: `e7c63ced-edae-4b6b-b32f-6a930660a5e7`, sealed revision 1.
Plan hash: `74df9470533fffaa3c30506919b7eeb387eba1983e9d724a060b175380901ffd`.
Unified full-contract pin:
`5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
Regression Guard full-contract pin:
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
Classification: excluded, cosmetic, material false. No new automated recurrence
guard is required. The approved plan remains accurate and proportionate under
Unified Light; retain the existing grid and validation machinery, add none.
`gate:guard -- --tier test-fast` returned ADMITTED before application edits.
The inspected baseline catalog is valid JSON with an empty records array.

## Requirement-to-delivery map

| Requirement | Actual delivery and observed evidence | Disposition |
| --- | --- | --- |
| Full label on one line without shrinking or truncation | Real component rendered at 320, 390 and 1280px. Text range has one line, font remains 14px, full text visible. | Delivered |
| Below Receiving and easy to tap | Floor row starts below Receiving; checkbox remains 32×32px. Tapping label text checks and unchecks at all three widths. | Delivered |
| No new overlap or page scrolling | Floor row intersects none of nine adjacent controls; document width equals viewport at each width. All nine neighboring control rectangles at 320px match original styling exactly. | Delivered |
| Preserve state and note tagging | Toggling adds the existing aisle/section note and removes it on uncheck. Receiving activates and restores original aisle. All handlers unchanged in source. | Delivered |
| Preserve unrelated modes and visual styling | Source diff changes exactly two class strings in MobileCaptureView, not any other occurrence. | Delivered |

## Rendered evidence and limits

Focused executor inspection mounted the actual production component and its real
UI components/CSS in a browser-only routed document. Authentication identity and
settings were stubbed only in that isolated browser context; no app auth bypass
or preview route was added to application code. No backend mutation was made.
The fixture initialized aisle 12 and section 7. It used installed system Chromium.
Screenshots at 320, 390 and 1280px were inspected.

Local ignored artifacts: `generated-artifacts/floor-label-inspection.mjs`,
`floor-label-results.json`, and `floor-label-{320,390,1280}.png`.
Original-style comparison: `floor-label-original-320.png`.
These are local diagnostic evidence, not permanent validation infrastructure.
The first attempts exposed fixture environment issues (missing bundled browser,
duplicate query-provider module identity, and an incorrect expected note string);
the corrected component inspection completed successfully.

At 320px the original layout already overlaps auxiliary photo buttons with
aisle/section steppers by about 2.34px. The original-style browser comparison
proved their rectangles unchanged by this patch. This separate presentation issue
is not repaired here. No new overlap is introduced by the floor-label change.

The application workflow started successfully. The unauthenticated application
screenshot renders its landing/sign-in page. The signed-in full-session UI was
not verified; component inspection is not end-to-end sign-in or upload evidence.
Separate independent verification was not selected.

## Bound validation

Only `test-fast` is bound. The canonical manifest includes typecheck,
storage-lint, and storage-lint-contract within 180 seconds.

Supported command:

```sh
TASK_ID=e7c63ced-edae-4b6b-b32f-6a930660a5e7 \
TASK_PLAN_FILE=.local/tasks/e7c63ced-edae-4b6b-b32f-6a930660a5e7.md \
npm run gate:run -- --id e7c63ced-edae-4b6b-b32f-6a930660a5e7 --tier test-fast
```

The revision-bound run result, target fingerprint, and individual observed
outcomes are recorded by this command in `docs/validation/unified-registry.json`
under this identity. This document does not predeclare a validation PASS.
No deployment is included.

## Browser regression delivery

This section supplements, rather than replaces, the historical styling evidence
above. The current assignment is pure test/guard work, with no production changes.
The approved scope remains proportionate under Unified Light: retain the real
Mobile Flow, its existing browser fixtures, the manifest and heavy workload.
No new dependency, backend, artifact, validation workload or review is introduced.

### Admission and target

- Execution identity: `6c5e993b-2471-4060-bad4-d9911515fda9`, sealed revision 1.
- Plan SHA-256: `766f68da4c355b54ed7b1e78086367481ef8b610b8c0198c75d3772608fc6c6a`.
- Unified and Regression Guard full-contract pins remain those recorded above.
- Form: self-satisfying; material scope false, because only browser assertions
  for unchanged application behavior are added.
- Preflight: supported `gate:new` provisioned one identity with the stable local
  retry claim; `TASK_ID` / `TASK_PLAN_FILE` `gate:guard -- --tier test-heavy`
  returned ADMITTED before implementation. Baseline catalog is valid and empty.
- Delivered source: `tests/mobile-layout.spec.ts`, describe groups
  `floor label regression desktop` and `floor label regression touch`.
  Both navigate to a real API-created session using the existing browser fixtures.
  The touch marker preserves the project's existing browser-project selection;
  each enabled project checks 320, 390 and 1280px.
- Separate read-only verification: not selected.

### Requirement-to-delivery map

| Label | Expected outcome | Delivered guard | Evidence / disposition |
| --- | --- | --- | --- |
| FL1 | Full one-line label at 320, 390 and desktop width without shrinking or clipping | Actual text Range line count equals one, exact text and 14px font, full text fits span, row and viewport | Bound browser result recorded under the execution identity below; no result is predeclared here |
| FL2 | 32px checkbox below Receiving; unobstructed label and no horizontal overflow | Checkbox width/height 32, row/control below Receiving, text clears checkbox, row intersects no other visible capture-form controls, document width equals viewport width | Same bound browser evidence |
| FL3 | Label taps/clicks check and uncheck without losing user notes | Real text hit target via tap on touch projects / click on desktop; checked state and exact inserted floor note, then unchecked state and original user note | Same bound browser evidence |
| FL4 | Assertions detect old label wrapping | Browser-only removal of `w-max self-start` and `whitespace-nowrap`, restoring old `w-full` stack; same Range measurement must become multiline at 320px while font stays 14px; restore classes in finally and assert one line again | Negative control is a permanent case in the same bound workload, not a production mutation |

### Validation and evidence retrieval

Only `test-heavy` is bound for this regression assignment. Its canonical
`docs/validation/manifest.json` definition includes typecheck and browser-tests
within 900000ms. Filtered browser diagnostics are not the full-tier result.

```sh
TASK_ID=6c5e993b-2471-4060-bad4-d9911515fda9 \
TASK_PLAN_FILE=.local/tasks/6c5e993b-2471-4060-bad4-d9911515fda9.md \
npm run gate:run -- --id 6c5e993b-2471-4060-bad4-d9911515fda9 --tier test-heavy
```

The authoritative observed result, tested source fingerprint, plan revision/hash,
step outputs and reporter outcomes are the run entries for this identity in
`docs/validation/unified-registry.json`. Their `evidencePath`,
`executionEvidencePath` (filtered diagnostics) and generated local summaries
provide retrievable detail. This handoff is finalized before the full-tier
dispatch so editing it does not invalidate the tested target.

An initial diagnostic was stopped before workload dispatch when pre-existing
managed validation processes were discovered. It produced no run entry or test
result. Existing validation must finish before the task's browser checks to avoid
shared saved-login interference; no unrelated process is stopped.

Focused guarded browser evidence:
`aae2af2b-22e0-427b-adf6-68e215dfc45f` completed on 2026-11-06 with diagnostic
outcome SUCCEEDED: all 8 selected cases executed and passed, zero failures,
skips or cancellations. Both Chromium desktop and mobile-Chromium touch
projects passed all three widths and their old-style negative controls.
The tested source fingerprint was
`fc53b70ebaeff8da280041d149619bac111aa904f49450103c3f40de7f93186e`.
The run intentionally remains INCOMPLETE for overall task validation because it
is filtered diagnostic evidence, not a full heavy-tier PASS. This subsequent
documentation-only addition does not change the tested assertions.

### Full-tier outcome

Run `82abbba0-1caf-4add-a99a-0993933d7b62`, completed 2026-11-06:
**FAIL**, not PASS. Both startup checks passed. The required
`security-audit` (`npm audit --audit-level=high`) exited 1 with
`follow-redirects` advisory `GHSA-mrwp-f3q8-3g9p` (high), plus four moderate
findings in the dependency tree. The remaining 16 steps, including the full
browser workload, were not reached. The source fingerprint was unchanged during
this run: `effd2dedb666fcefdf071069649e55f514c5d6c075a3ef7df1fa317e857b04a9`.

The audit finding is self-classified pre-existing based on the identical
earlier independent heavy-workflow result and the empty task diff for
`package.json`, `package-lock.json`, and all production/dependency code.
This does not create an ignored baseline, waive the audit, or turn the failed
aggregate into PASS. Guarded per-test isolation supports registered test steps,
not the audit-kind step; no unguarded audit retry was substituted. The failed
run itself reproduced the earlier exact audit failure.

FL1–FL4 are delivered and supported by all eight executed browser cases above.
Full-tier acceptance remains unresolved until the dependency advisory is fixed
under appropriate scope and the same bound heavy tier succeeds. No dependency
repair was folded into this test-only assignment. This final reporting addition
changes documentation only, not the tested browser assertions.

The public landing-page screenshot rendered correctly; its unauthenticated
401 for the protected user endpoint is expected. Signed-in Mobile Flow was
verified through the actual authenticated browser cases, not that screenshot.
