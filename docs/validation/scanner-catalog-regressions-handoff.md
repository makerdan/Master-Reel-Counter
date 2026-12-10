# Scanner and Catalog Regression Delivery Handoff

## Context

- Project task: #1447, Repair Scanner and Catalog Regressions.
- Governing Failure Gate Unified task: `ead5a635-0291-4fa6-834d-7b8acaf00b5f`, sealed revision 3, contract pin `fbabc043ffa91c5c03a5d6b8fbf7f8c533d1f1ec6293f0eba53c5540ebd1fc59`.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Scope and classification: material existing-behavior and data-integrity checks. Investigation found no product-code regression in the server apply-job path or Edit Entry keyboard handler; both reported failures were in browser-test boundaries. User-approved revisions corrected the stale script-map assertion and increased only the `test-heavy` time limit from 34 to 40 minutes; all workload steps and commands remain unchanged.
- Baseline: `docs/validation/failure-baseline.json` contains no matching record for either case. Its unrelated intermittent watch records remain non-ignored and do not establish pre-existing provenance.
- The full-tier failure in `workspace-skill-contract` was not labeled pre-existing. The expected digest matches the unchanged `package.json` script map. The approved 40-minute limit preserves the existing test-heavy workload and the CI job's 45-minute limit.
- The assigned, sealed `test-heavy` plan is bound to the registered workload containing `browser-tests`. The final complete-tier result is retained in the task-linked gate history and reported with its run reference in the completion summary.
- Separate read-only verification was not selected.

## Requirement map

| Local label | Recurrence / expected outcome | Planned guard | Actual delivery and evidence | Gaps / disposition |
|---|---|---|---|---|
| R1 | Applying a label-scan result must create exactly one entry whose position is the source pin label and whose source pin links to that entry. | `tests/pin-position.spec.ts` — `LabelScannerTab commit sends pin label as position`; observe the apply-job result, then assert persisted entry and pin records. | Replaced the stale direct-entry interception with the current server apply-job boundary. The browser case checks a completed job, the visible “Applied” outcome, one persisted photo entry with position `42`, and the source pin's `entryId`. Initial diagnostic `12214ee2-9251-4ffb-a35d-24566c195131` failed against the obsolete interception; focused diagnostic `360259f0-7a26-457e-b2d6-c9c355641385` executed and passed the revised case. | No product-code repair was justified. The complete bound-tier result is in the task-linked gate history. |
| R2 | Edit Entry keyboard navigation must apply the active visible match without submitting, and Escape must hide suggestions without closing the dialog. | `tests/shared-wire-catalogs.spec.ts` — `Edit Entry catalog suggestions support arrow navigation, Enter apply without submit, hover sync, scrolling, and Escape dismiss`; assert active option, `aria-activedescendant`, field values, no PATCH, scroll visibility, and dialog visibility after Escape. | The failing sequence retained the pointer over a prior hover target while reopening suggestions, so it was not a keyboard-only sequence. The test now moves the pointer to the input before typing and asserts the eighth highlighted option and its active-descendant link. Initial diagnostic `bd2a0745-493c-4a6d-9632-ca0406e62deb` failed; focused diagnostic `62ac2310-8b2c-4a16-aa36-c12b283ee52e` executed and passed the revised case, including Enter and Escape assertions. | No Edit Entry product-code repair was justified. The complete bound-tier result is in the task-linked gate history. |
| R3 | The workspace skill contract must match the current package-script fingerprint without changing package scripts. | `scripts/workspace-skill-sync.test.mjs` — `all unrelated scripts, validation order/budgets and private-state ignore bytes are preserved`. | Full run `76c0df2f-256f-4cc3-9f35-fc9e46eb5e7e` failed at the stale assertion before browser-tests. After the approved digest correction, filtered run `f896b195-34cb-4d14-9b3b-beb74e6a410c` passed all 18 workspace contract cases. | No package scripts changed. |
| R4 | The complete browser-inclusive tier must retain its existing workload and have the approved 40-minute time limit. | `scripts/workspace-skill-sync.test.mjs` — `all unrelated scripts, validation order/budgets and private-state ignore bytes are preserved`; check the manifest digest, timeout, step definitions and CI budget. | Revision-2 run `3ca581c2-7b78-4d4b-9af8-473dbd84464b` reached browser case 308/326, then the browser step timed out at 1,720,008 ms; all earlier steps passed and cleanup was confirmed. The gate also detected `.replit` changing when host-managed `exposeLocalhost` metadata for port 5001 was removed at shutdown. That settled state is now in `HEAD`, with no port-5001 listener. The user approved increasing only the test-heavy bound to 2,400,000 ms. | The full revision-3 result is authoritative in task-linked gate history; no result is inferred from the partial run. |

## Validation record

The focused browser diagnostics each executed one case and passed their test assertions. The gate correctly records both filtered browser runs as `INCOMPLETE`; neither diagnostic is a full-tier pass or evidence that an initial failure was pre-existing. The approved R3 focused diagnostic also passed all 18 workspace skill contract cases, but remains filtered evidence.

The first complete bound run, `76c0df2f-256f-4cc3-9f35-fc9e46eb5e7e`, recorded `FAIL` after five passing steps and the `workspace-skill-contract` failure (17 passed, 1 failed). It did not reach the remaining 13 steps, including `browser-tests`; it is not reported as a full browser-inclusive result.

The second complete bound run, `3ca581c2-7b78-4d4b-9af8-473dbd84464b`, recorded `INCOMPLETE`: all 18 non-browser steps passed, but the browser step timed out at 1,720,008 ms on case 308/326. Cleanup was confirmed. The run also detected the host-managed port-5001 exposure flag being removed from `.replit` during shutdown. The flag is now absent in the settled tracked configuration; it must not be restored for the next run.

The full validation command is:

```sh
TASK_ID=ead5a635-0291-4fa6-834d-7b8acaf00b5f \
TASK_PLAN_FILE=.local/tasks/ead5a635-0291-4fa6-834d-7b8acaf00b5f.md \
npm run gate:run -- --id ead5a635-0291-4fa6-834d-7b8acaf00b5f --tier test-heavy
```

The task-linked gate history is authoritative for the complete bound-tier status, tested target, and reached steps. The completion summary records its exact run ID and outcome. The local browser runner reports that `mobile-webkit` is CI-only unless explicitly enabled; local browser-matrix coverage must not be described as universal.
