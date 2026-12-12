# Admin cleanup and diagnostics authorization coverage

## Context

- Native task: 1552. Unified task: `ee56099a-6a8f-4b41-bde1-1013586aae42`, revision 1.
- The plan is bound to `test-standard`; its Regression Guard declaration is
  self-satisfying because this delivery adds only tests for existing behavior.
- The assigned scope covers owner/Admin and non-owner access to cleanup,
  crash-history, stalled-intent, integrity, and PDF-job routes.
- The admin route handlers already check the persisted Admin role. No production
  route behavior or authorization policy change was needed.
- Pre-edit `gate:guard -- --tier test-standard`: **ADMITTED**, revision 1.
- The completed standard-tier run recorded in the task's Unified history is the
  evidence for the exact tested workspace snapshot. It covers the current
  `docs/validation/manifest.json` workload and the delivered test files.
- Separate read-only verification: **not selected**.

## Requirement map

| Local label | Recurrence / expected outcome | Planned guard | Actual delivery and evidence | Gaps / disposition |
|---|---|---|---|---|
| R1 | A non-owner attempts cleanup, storage reads, database integrity checks/fixes, crash-history access, stalled-intent cleanup, or PDF-job access. The request must stop with its existing 403 body before any side effect. | Mounted HTTP requests to every sensitive route; assert exact 403 body, no dependency calls, and no PDF deletion or abort. | `server/__tests__/routes.test.ts` mounts `registerAdminRoutes` and exercises all 11 endpoints over HTTP. Denials leave all effect spies untouched and preserve the local PDF job/controller. | Delivered. |
| R2 | An Admin owner reaches each operation and receives its established status and JSON shape. | Run owner requests through the same mounted registrations with isolated dependencies. | The same test checks purge, legacy sweep, orphan scan/delete, crash read/clear, stalled-intent clear, integrity-check/fix, and PDF-job list/cancel responses. It verifies owner effects, including PDF controller abort. | Delivered. |
| R3 | The extracted routes disappear from the application composition or move outside their expected module. | Check the route list and coordinator registration contract. | `server/__tests__/support-ops.test.ts` confirms the sensitive methods and paths remain in `admin.ts`, the coordinator mounts that module, and the coordinator does not duplicate the routes. | Delivered. |

## Validation

- Supported command: `TASK_ID=ee56099a-6a8f-4b41-bde1-1013586aae42 TASK_PLAN_FILE=.local/tasks/ee56099a-6a8f-4b41-bde1-1013586aae42.md npm run gate:run -- --id ee56099a-6a8f-4b41-bde1-1013586aae42 --tier test-standard`.
- The final complete bound-tier result is recorded as **PASS** in Unified history;
  all nine registered steps completed successfully.
- An earlier full-tier attempt stopped at typecheck on a test-only type error.
  The assertion was corrected; the later complete run passed typecheck and the
  full workload. A separate bounded `unit-tests` diagnostic also passed and is
  not treated as a substitute for the complete tier.
- No baseline failures were ignored or repaired.
