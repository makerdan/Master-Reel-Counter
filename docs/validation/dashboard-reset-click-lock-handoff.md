# Dashboard reset click-lock handoff

## Context

- Approved scope: task 1361; material existing-behavior bug fix and modal lifecycle change.
- Execution: assigned isolated task checkout; disposable browser sessions and temporary database only.
- Admission: `612297cb-ffda-4f8e-aeaf-00ab2458c31f`, sealed revision 1,
  plan hash `2e8f93ebf234c032fefabec9052b73d988c3fdc62e7ca51752f86c801c25f57f`.
- Unified contract `adf23227add37a8fe513f7907baacfbe63cc9c5cf1eb1bed1b6aaa27401657b5`;
  Regression Guard contract `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Pre-implementation `gate:guard -- --tier test-heavy`: ADMITTED, revision 1.
- Baseline catalog inspected: schemaVersion 1, no records. No ignored failures.
- Retain the existing component and close-autofocus lifecycle; share the pending action
  between Reset and PDF rather than adding a modal abstraction. No backend, storage,
  authorization, confirmation-copy, global style, navigation workaround or deployment changes.
- Separate read-only verification: not selected.

## Requirement map

| Label | Expected outcome | Planned guard | Actual delivery and evidence | Disposition |
|---|---|---|---|---|
| R1 | All reset exits release dashboard input; chosen session resets once, cancellations never reset | `tests/dashboard-actions.spec.ts` success/cancel/Escape/failure and repeated cancel/reopen cases | Added real menu/confirmation tests with two disposable sessions, keyboard opening and Tab/Shift+Tab focus, ordinary pointer navigation to both session cards, unchanged document time origin, no remaining overlays/menu/body pointer lock, selected-session request counts and feedback. Shared the menu's existing pending action / close-autofocus lifecycle with Reset, preserving propagation and unmount cleanup | Delivered; all five cases passed focused and both full browser runs |
| R2 | Shared handoff preserves PDF dialogs | Existing dashboard PDF cancellation, cancel/reopen, capacity and export cases in the same file | Existing cases retained unchanged and executed, including late-start/progress fencing after reopening and both standard/exploded capacity retry cases | Delivered; passed focused and both full browser runs |

## Validation

Bound tier: `test-heavy`, `docs/validation/manifest.json`, 2,040,000 ms whole-tier budget.
Supported invocation uses `TASK_ID=612297cb-ffda-4f8e-aeaf-00ab2458c31f`
and `TASK_PLAN_FILE=.local/tasks/612297cb-ffda-4f8e-aeaf-00ab2458c31f.md`
with `npm run gate:run -- --tier test-heavy`.
Browser diagnostics additionally select `--step browser-tests --file tests/dashboard-actions.spec.ts`.
Filtered diagnostics are not a full-tier PASS.

## Pre-fix evidence

- Diagnostic `a01aba54-647b-4293-9d76-642d7fe7ef4f` stopped at a syntax error
  in the new test, corrected before browser execution; not product evidence.
- Diagnostic `484f42c9-3e08-44ae-965c-9c807d79cd9a` executed the real
  old menu-to-confirmation transition and failed because Cancel never received
  focus. Pointer-path focus assertions were then reserved for the keyboard case
  so successful reset could proceed far enough to inspect the residual lock.
- Diagnostic `74422078-4c71-4c58-923c-650dd70d85c6` executed a successful
  real reset on a disposable session. After confirmation closed, the body's
  computed pointer-events remained `none`; menus and closed overlays were both
  absent (counts 0). The new recurrence assertion expected `auto` and failed.
  This confirms the overlapping modal cleanup mechanism rather than inferring it
  solely from source. Target files hash:
  `6533e63f6eb38280076b6c7f26cf23844782498abd0ec0fef70ae6091e3830cd`.
  Source HEAD: `972c3ce6f8c451b36b2c192525bdd4cd0529f4e6`; before/after hashes matched.
  Disposable fixture teardown and owned-process cleanup completed.
- These are expected pre-fix failures, not ignored baselines or a tier PASS.
  Structured observations are retained by run ID in the tracked Unified registry.

## Post-fix diagnostic

Diagnostic `f607fc48-d245-47bf-97a3-baaea9b8baf7` executed all 16 cases
in `tests/dashboard-actions.spec.ts`: 15 passed. Reset Cancel, Escape, controlled
failure, six repeated cancel/reopen cycles, keyboard focus and all existing PDF
cases passed. The successful-reset case released the input lock but could not find
the other card: the already-empty reset returned unchanged session data, while
`useDashboardSessions.invalidateAll` emptied the displayed collection. TanStack
structural sharing retained the old response identity, so the collection effect did
not rerun. The visible page showed “No sessions yet” and “Load more (0 of 2)”.
This is a separate pre-existing list-refresh path in unchanged code, not a residual
input lock. The successful-reset fixture now contains one real entry to remove,
ensuring that it exercises meaningful reset semantics. No list-hook behavior was
changed or failure ignored. The independently observed empty-reset issue is a
separate follow-up candidate.

Diagnostic `e06a6e4e-98a5-4df7-a815-c16f51fcdefa` after fixture correction:
**SUCCEEDED, 16/16 executed and passed**, zero failed/skipped/cancelled.
This includes all five new reset cases:

- `Dashboard reset releases input after success` — a real entry is removed by
  the actual reset API (HTTP 200); selected session receives exactly one request;
  both the reset and other session open with ordinary card clicks.
- `Dashboard reset releases input after cancel` — Cancel sends no reset request;
  both cards remain interactive.
- `Dashboard reset releases input after escape` — Enter opens the menu, End and
  ArrowUp select Reset, Enter opens the confirmation; Cancel receives focus,
  Tab/Shift+Tab reach the confirmation buttons, Escape cancels without a request.
- `Dashboard reset releases input after failure` — selected endpoint returns a
  controlled 503; existing “Failed to reset session” feedback appears and both
  cards remain interactive; exactly one request targets the chosen session.
- `Dashboard reset repeated cancel and reopen keeps both session menus usable` —
  six cycles over two sessions, including keyboard opening/Escape and normal
  pointer cancellation; zero resets and normal navigation after every exit.

Every exit checks absent dialogs/menus/closed overlays, restored computed body
pointer input, usable keyboard focus, normal pointer navigation, and an unchanged
`performance.timeOrigin` before and after client-side navigation.
The diagnostic's before/after target hash matched:
`3a3666f51afe95e40b43278046d52f08aa99c91e79d5209d211b8f3f8edf07a6`.
Its overall state is intentionally INCOMPLETE because a file-filtered diagnostic
is not full-tier validation; this is not described as a heavy-tier PASS.

The managed application was restarted once and served its public landing page in
the screenshot check. Unauthenticated auth probing returned the expected 401.
The signed-in dashboard was exercised by the authenticated disposable browser
tests, not by the unauthenticated screenshot.

## First full-tier run and dependent test adjustment

Full `test-heavy` run `aab36fb3-f542-478c-8275-aaddfe3c61cc` completed all
19 registered steps. The first 18 steps passed. Browser result: **257 passed,
1 failed, 2 skipped**, 260 discovered in the local Chromium/mobile-Chromium matrix.
The two skips are the existing pageview diagnostics; WebKit is CI-only locally.
All 16 dashboard-action cases, including every R1/R2 assertion, passed in this run.

The failed case was `tests/session-cleanup.spec.ts`:
`resetting a session clears scanner/undo keys but preserves session-tab`.
It called `isVisible({ timeout: 2000 })` immediately after selecting Reset and
conditionally skipped confirmation when it returned false. That query does not
wait for the deferred confirmation. Its snapshot showed the confirmation still
open and scanner keys untouched. Supported isolated retry
`367fc345-9001-4013-8c6c-0e4bc661706f` reproduced the failure (1 executed,
1 failed), so this was not classified intermittent or ignored.

The necessary test compatibility adjustment now waits for the exact confirmation
button, clicks it, observes the selected reset POST returning 200 and the existing
success feedback, then polls storage-key state. All original removal/preservation
assertions remain. No application reset or storage behavior changed, and no new
scope, baseline waiver or tier switch was introduced.

The first full run also finished **INCOMPLETE** because its sandbox-tooling build
regenerated `artifacts/mockup-sandbox/src/.generated/mockup-components.ts`, swapping
only the order of the same two imports. Before target:
`043ab6e303e519fb7b981af2567cbb82e56aab0d7a1961760e344228c2b3180d`;
after:
`0eb06cca5aefb68facdfc15fd9fe860112986160b20d4215f6931aa4ff419197`.
The harmless generated order is retained before revalidation; the generator,
artifact behavior and validation protections are unchanged. No PASS is claimed
for that incomplete run. Owned-process and disposable-fixture cleanup completed.

Diagnostic `1c95bc8d-e363-4e70-b260-a094b066dc92` executed the entire
`tests/session-cleanup.spec.ts` after the adjustment: **SUCCEEDED, 2/2 passed**,
zero failed/skipped/cancelled. The body assertions executed for both trash and
reset cleanup; the reset POST was confirmed before asserting key removal and tab
preservation. Target before/after matched
`767915b320b47c944a3d9191ceac02bbce9a144ed856d1dcd24c8c8926d6de41`.
The diagnostic remains overall INCOMPLETE by design, not a full-tier substitute.

A fresh complete `test-heavy` run is required after this test-only compatibility
correction. The application repair and the 16 passing dashboard cases are unchanged.

## Final validation assessment

Complete bound run `544ef95d-9aea-4d63-a31f-c0a6e01e6364`:

- All 19 registered steps executed; the first 18 passed.
- Browser step: 260 discovered, **257 passed, 2 existing opt-in diagnostics skipped,
  1 failed**. All 16 dashboard-action and both storage-cleanup cases passed.
- Exactly one failure: Chromium `tests/mobile-photo-upload.spec.ts`,
  `converts, uploads, registers once, and clears the durable queue`.
  The 30-second test deadline expired during the finally-block PATCH to
  `/api/settings` used to restore the disposable account's original settings.
- Supported isolated retry, same task/revision/tier:
  `82c8bf0a-7ee7-4294-8cc0-324b00bc8d62`, selector
  `--step browser-tests --file tests/mobile-photo-upload.spec.ts --pattern
  'converts, uploads, registers once, and clears the durable queue$'`.
  **SUCCEEDED: 1 selected, 1 executed, 1 passed**, zero skips/failures/cancellations.
- Both full run and isolated retry retained identical before/after target hash
  `d72e86f38c58ba4894c92e0a1d694597624cba79b84b236e904d442dff389776`
  at HEAD `972c3ce6f8c451b36b2c192525bdd4cd0529f4e6`.
  Cleanup was confirmed. No watchdog timeout or source drift occurred in either run.

```text
[INTERMITTENT] tests/mobile-photo-upload.spec.ts / converts, uploads, registers once, and clears the durable queue — failed in run, passed on isolated retry; diff untouched
```

The failing test file and suite, the mobile-upload/session/offline-queue/settings
code it directly exercises, shared fixtures, dependencies and browser configuration
are unchanged. The production change is confined to the dashboard actions menu,
which is not mounted on the mobile session flow. This is the only unlisted failure
in the second completed full run, and it had no earlier intermittent/watch entry.
Accordingly, the current contract's **Single intermittent failure** rule applies.
No further whole-tier rerun is required under that rule. The retry demonstrates
intermittency, not pre-existing provenance.

**Local contract assessment: PASS with one classified intermittent failure.**
The raw aggregate recorder remains **FAIL** and the successful diagnostic remains
**INCOMPLETE** by design; neither history record was rewritten or described as
an unconditional green run. These raw statuses are distinct from the permitted
contract-level assessment.

Added the required non-ignored `intermittent` watch
`mobile-photo-queue-settings-restore-timeout` to the baseline catalog. It cannot be
referenced as an active ignored baseline and does not waive future failures.
The watch and this final handoff are outcome metadata added after validation;
they do not alter tested application code, tests, dependencies, workload commands
or selected browser coverage. Applicable passing execution evidence is retained.

## Delivery boundaries and remaining issue

- Actual application diff: only `DashboardSessionActionsMenu.tsx`.
- New recurrence cases: `tests/dashboard-actions.spec.ts`.
- Dependent existing-test compatibility: `tests/session-cleanup.spec.ts`, waiting
  for actual confirmation/API completion rather than conditionally skipping it.
- Incidental generated sandbox import order retained after its existing build;
  no sandbox generator, component, workflow or behavior changes.
- No backend, reset mutation, storage-cleanup implementation, authorization,
  confirmation wording, global style reset, forced click, forced reload or deployment
  changes. Only disposable sessions and temporary browser databases were reset.
- The independently observed empty-session list-refresh defect remains outside this
  modal-lifecycle repair and was proposed separately as task 1364.
  Mixed Reset/PDF interleaving coverage was proposed as task 1365.
- Separate read-only verification was not selected.
