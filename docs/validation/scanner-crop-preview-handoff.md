# Label Scanner calibrated crop preview handoff

## Context

- Native task: 1692.
- Local Failure Gate task: `d7321ea0-896a-413b-afd0-87e47200a90b`, revision 1.
- Governing Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Scope: use the photo-clipped `stickerGeometry.reading` rectangle and photo rotation for calibrated Label Scanner previews; preserve manual zoom/pan previews for pins without sticker geometry.
- Classification: existing behavior change; material because the preview must show the calibrated reading box sent to AI vision.
- Assigned validation: `test-standard-plus` using `docs/validation/manifest.json`.
- Separate read-only verification: not selected.

## Requirement map

| Local label | Recurrence / expected outcome | Planned guard | Actual delivery and evidence | Gaps / disposition |
|---|---|---|---|---|
| R1 | A calibrated preview must not show a narrower manual zoom crop than the image sent for scanning. | Unit assertions for 45-inch and legacy 30-inch rectangles, including clipping and server-equivalent floor/ceil intersection without center shifting. | `client/src/lib/scannerCropPreview.ts`; `client/src/lib/__tests__/scannerCropPreview.test.ts`. The focused test passed 6/6 on 2026-12-15. Bound run `768a56c6-ac77-404a-b92c-0d28537be9ad` ran `typecheck`, storage lint, port-reference scan, and storage-lint contract successfully before `unit-tests` failed. | Guard delivered. Required tier is not PASS because the unit-test step reported multiple failures in other suites; see below. |
| R2 | Calibrated preview rotation and fit-inside sizing must match the server crop's orientation and aspect ratio. | Unit assertions for 0/90/180/270 degree rotations and aspect-preserving draw dimensions. | Covered by the same focused test file; 6/6 passed. | Guard delivered. Browser canvas rendering was not selected or run. |
| R3 | Pins without sticker geometry must retain their existing manual zoom/pan source rectangle. | Unit assertions for centered and edge-panned manual source rectangles. | Covered by the same focused test file; 6/6 passed. | Guard delivered. |

## Validation outcome

The required command was:

```sh
TASK_ID=d7321ea0-896a-413b-afd0-87e47200a90b \
TASK_PLAN_FILE=.local/tasks/d7321ea0-896a-413b-afd0-87e47200a90b.md \
npm run gate:run -- --id d7321ea0-896a-413b-afd0-87e47200a90b --tier test-standard-plus
```

Observed result: **FAIL**. The `unit-tests` step reported 25 failures (20 names in the bounded summary and 5 omitted names), including PDF/export, photo upload/delete, pin-linking, and scanner-apply tests. The other 6 tier steps were not reached. These tests and their server-side implementation files are outside the task diff. The available report does not preserve the underlying assertion/database error details for all failures, so no pre-existing classification is claimed.

The supported isolated diagnostic retry for `server/__tests__/scanner-apply-jobs.test.ts` also failed: run `845c745b-7fc3-4c38-b169-6ef769c2e96c`, with one of its two tests failing. It did not establish an intermittent or pre-existing classification.

The assigned unit test was run separately and passed 6/6. `npm run typecheck` passed on the implementation before the bound tier began. `git diff --check` passed after the validation failure.

Task validation remains **FAIL** and needs the underlying `test:unit` failures diagnosed before the assigned tier can pass. No unrelated server or database behavior was changed for this UI task.
