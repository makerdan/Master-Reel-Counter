# Package scripts contract handoff

## Context

- Native task: 1566.
- Unified task: `bd8afc22-09d2-4dad-803a-9d06bec84126`, sealed revision 4.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Revision 2 added the user-authorized Quick Entry Mobile Flow repair.
- Revision 3 recorded the user's approval to bind against the current 21-step,
  45-minute `test-heavy` workload after rebase. It changed no workload step,
  order, or budget.
- Revision 4 added the user's authorization for a test-only correction in
  `tests/flagged-entry-photo-link.spec.ts`; production behavior remains unchanged.
- Classification: material existing-contract change and user-visible Mobile
  Flow behavior repair, plus a test-only clarification of the existing missing-pin
  issue. Additive unit-test registrations must remain accepted; unauthorized
  protected-script changes and missing required tests must remain rejected;
  Quick Entry must preserve the Receiving section through user edits and toggles;
  linking a photo must not hide an entry that still lacks a pin marker.
- Assigned validation: `test-heavy`; `docs/validation/manifest.json` runs
  `workspace-skill-contract`, `unit-tests`, and `browser-tests` in this tier
  (21 steps, 45-minute budget; workload unchanged by this task).
- Separate read-only verification: not selected.

## Requirement map

| Label | Recurrence / expected outcome | Planned guard | Delivery and evidence |
| --- | --- | --- | --- |
| R1 | Appending an unrelated unit-test file must not make the workspace-skill contract fail. | `scripts/workspace-skill-sync.test.mjs` — additive registration case; assert the contract accepts an extra `test:unit` path while required prefix and registrations remain. | Delivered in the package scripts contract helper and the additive-registration fixture. Focused diagnostic run `04c9f7df-2e13-48d2-bb8b-706058964cb1` observed all 21 cases pass; the full revision 4 run `76127e52-2aeb-4615-ba20-28c744dfbef9` also passed `workspace-skill-contract` and `unit-tests`. |
| R2 | Unexpected edits, additions, or removals to non-`test:unit` scripts, and removal of a required unit test, must still fail. | `scripts/workspace-skill-sync.test.mjs` — protected-script negative fixtures and required-unit-test removal case. | Delivered in fixtures for a changed protected value, added protected script, removed protected script, and removed required unit-test path. The complete revision 4 run `76127e52-2aeb-4615-ba20-28c744dfbef9` passed the contract and unit-test steps. |
| R3 | Quick Entry keeps the computed Receiving section when the user switches to a custom aisle and back. | `tests/mobile-layout.spec.ts` — “Quick Entry preserves Receiving sections across queued captures and toggle changes”; retains the queued Receiving 012 fixture, step 3, A-12/7 edits, and saved request assertion, and checks checkbox state after toggles and manual edits. | The first revision 2 full run still failed this case. After the dirty-form guard and state assertions, complete-file diagnostic `d53895b0-55f3-4cdf-9cab-c5935163d7e6` passed all 45 mobile-layout tests. The revision 4 full run included the requested case among 370 passing browser tests. |
| R4 | Linking a photo to an entry without a pin must not hide its still-open missing-pin issue. | `tests/flagged-entry-photo-link.spec.ts` — “Flagged entries can link a session photo without changing pins”; assert the issue card and “Photo linked — missing pin marker” status remain after save and reload, while the photo link persists and pin data stays unchanged. | The revision 3 full run and guarded retry `70778b25-0112-421c-b696-85b3fff0c8f1` showed the old zero-card assertion failed despite a successful photo-link PATCH. The page showed the entry under “Entries Without Pin Markers.” After the owner-authorized test-only correction, guarded diagnostic `a30bea26-b145-445f-ac6c-bde0ffa6e3a0` passed this case, and the revision 4 full run included it among 370 passing browser tests. |

The helper hashes all scripts other than `test:unit` using sorted keys, then
checks the unit-test command prefix and required registrations separately. This
keeps unrelated package scripts protected while allowing additive test paths.

## Validation history and current result

The revision 1 bound command, `npm run gate:run -- --tier test-heavy`, ran as
`f0e7f8ae-16e4-4d6c-95aa-4d0d374a8d49` and finished **FAIL** after 40 minutes.
The workspace-skill contract, full unit tests, and the other 18 non-browser
steps passed. Browser tests reported 354 passed, 2 skipped, and 1 failed.

The failure was `tests/mobile-layout.spec.ts` — “Quick Entry preserves Receiving
sections across queued captures and toggle changes”: expected section value
`015`, received an empty string. The supported isolated retry
`396334a2-37df-49fa-b3ea-b938e54919f5` reproduced it. The same test was among
the browser failures in a prior full `test-heavy` run,
`294f3de0-82c3-4727-8bef-fb3f66fa8209`, for Task 1547. The current task does not
change the test or dependencies. The implementation defect was that the
Receiving checkbox reset to its initial default whenever the Quick Entry section
or callback dependencies changed, including after manual field edits. The gate
initially recorded a self-classified pre-existing observation; that classification
did not waive the failure. Revision 2 explicitly owns its repair, and the exact
mobile-chromium case passed once after the first fix.

The first revision 2 full run, `084effde-d9f2-4116-b56a-ee0c58a93fb9`, reached
all 357 browser cases but the bound 40-minute tier limit expired. Its Playwright
report showed 354 passed, 2 skipped, and the same Quick Entry case failed at the
section assertion. The latest code now avoids syncing the Receiving checkbox
from parent defaults while the Quick Entry form is dirty, and the browser case
explicitly asserts the checkbox remains unchecked through manual edits. The full
mobile-layout file passed all 45 cases after this change.

The bound revision 2 run `169f7f3b-eab7-42bb-8f47-ab567e618733` completed
**PASS** in 2,279,726 ms: all 21 steps passed and the browser report recorded
355 passed, 2 skipped, and 0 failures. This result predates the rebase and does
not validate the current target.

The post-rebase revision 3 full run `de84862e-1f12-4a00-97c7-a5a744c4d1fd`
completed **FAIL** after 33.5 minutes in browser tests: 369 passed, 2 skipped,
and 2 failed; the other 20 tier steps passed. The requested Quick Entry case
passed. “Flagged entries can link a session photo without changing pins” failed
because its old zero-card expectation contradicted the still-missing pin marker.
The separate Mobile Flow upload timeout passed its guarded diagnostic
`0843e1c6-4a96-4486-8d4a-ca1b1c8973d1`; this is diagnostic evidence only, not an
ignored failure or full-tier pass.

The revision 4 run `6129d07d-5604-4b04-a20b-2f362b64d152` reported all 21 steps
passing, including 371 browser passes and 2 skips, but ended **INCOMPLETE**
because `.replit` changed during execution. It is not used as validation
evidence.

The stable-target revision 4 run `76127e52-2aeb-4615-ba20-28c744dfbef9`
executed all 21 steps with no target change. The first 20 steps passed. Browser
tests recorded 370 passed, 2 skipped, and one failed: `tests/team-dialog-mobile.spec.ts`
— “team popup contains long content and reachable controls at 1280x900” expected
width 448 but observed 447.3146667480469. The guarded one-case retry
`968f92e2-d044-44e0-9cd1-b1676ec940f5` passed against the same target. The task
diff did not touch this test or its UI component. This was the only failure in
that complete run and is classified under the Single intermittent failure rule,
not as pre-existing provenance or an ignored baseline:

`[INTERMITTENT] tests/team-dialog-mobile.spec.ts / team popup contains long content and reachable controls at 1280x900 — failed in run, passed on isolated retry; diff untouched`

The non-ignored watch is recorded in `docs/validation/failure-baseline.json`.
No failure was waived or added as an ignored baseline. Under the Unified
single-intermittent rule, the complete run qualifies for PASS. The final task
completion validation will check the delivered documentation and baseline
snapshot as well.
