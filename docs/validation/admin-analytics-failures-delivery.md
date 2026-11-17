# Admin analytics read failures — delivery handoff

## Context

- Assigned native task: 1217, association only; local Unified task identity:
  `48ea3a67-2006-4274-a21a-fb5616344ec0`, sealed revision 1.
- Unified normative package: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Regression Guard package: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Scope: show loading, successful empty/populated, failure, and retry-in-progress states
  for the Admin overview, AI usage, page views, and recent feedback.
- Classification: normal Regression Guard; material existing behavior/error-path repair.
- Admission: valid baseline catalog with no records; `gate:new` sealed revision 1 to
  `test-heavy`; `gate:guard` returned ADMITTED. The current Unified package records
  task-worker, workspace-restart, and host-restore acceptance as NOT_OBSERVED; no
  platform-wide admission or host acceptance is claimed.
- Implementation/test target: `client/src/pages/settings/AdminTab.tsx` and
  `tests/settings-admin-account-management.spec.ts`. Server routes and telemetry
  collection were not changed.
- Separate read-only verification: not selected.

## Requirement map

| Label | Recurrence / expected outcome | Delivered guard | Evidence / disposition |
|---|---|---|---|
| R1 | Any failed overview, AI usage, page-view, or feedback request must be visible and recoverable. | `tests/settings-admin-account-management.spec.ts` — “shows analytics read failures and recovers each surface on retry”; holds each initial response, checks loading and error states, retries, observes “Retrying…”, then checks populated results. One read fails as a network abort; the other three return 503. | Implemented; selected browser diagnostic passed all 6 selected Admin tests in run `53d50d20-dfbb-494d-ae1e-f61a7af05a19`. |
| R2 | Failed feedback must not look empty; valid empty responses must retain their empty-state copy. | The failure/retry case asserts the feedback empty state is absent during failure and after populated retry. “Shows successful empty states for analytics and feedback reads” returns valid zero/empty responses for all four reads and checks their empty states and zero metrics. | Implemented; covered by the passing selected browser diagnostic. |
| R3 | Preserve server-side administrator authorization and analytics telemetry. | No server or telemetry source was edited. The full bound run stopped before server or browser checks. | Server behavior was left unchanged; full-tier server checks remain unverified. |

## Detecting power

Before the fix, the feedback query's undefined data enters the same empty-list
branch as a successful empty array, so R1 fails its required error state and R2's
no-empty-copy-on-failure assertion. The three other query failures also lacked
their required visible retry controls. The tests check rendered states and
retried values, not implementation details.

## Validation

Required invocation:

```sh
TASK_ID=48ea3a67-2006-4274-a21a-fb5616344ec0 \
TASK_PLAN_FILE=.local/tasks/48ea3a67-2006-4274-a21a-fb5616344ec0.md \
npm run gate:run -- --id 48ea3a67-2006-4274-a21a-fb5616344ec0 --tier test-heavy
```

## Validation results so far

- First full bound run `d9b8e2f6-662a-408d-8263-5f9763d5940c` stopped at
  `security-audit`: `npm audit --audit-level=high` reported 14 high-severity
  dependency advisories. Startup smoke checks passed; typecheck and browser tests
  were not reached. The dependency manifests are unchanged by this task.
- The supported failure classifier recorded that audit result as
  `SELF_CLASSIFIED_PRE_EXISTING` based on the untouched dependency files. This
  classification does not waive the required full-tier result.
- Selected browser diagnostic `53d50d20-dfbb-494d-ae1e-f61a7af05a19` passed all
  6 selected Admin tests, including the new failure/retry and empty-state cases.
  It is diagnostic-only and does not satisfy the assigned tier.
- Full bound rerun `438c31fd-c756-4f00-86cd-ba6b64cade40` again passed startup
  smoke and startup-boundary checks, then failed at the same dependency audit.
  All later full-tier steps, including server and browser checks, were not reached.
- The assigned `test-heavy` tier therefore remains FAIL; no filtered diagnostic
  substitutes for the required full-tier result.
