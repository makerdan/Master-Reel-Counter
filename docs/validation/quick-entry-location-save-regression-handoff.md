# Quick Entry location save regression handoff

## Context

- Task reference: 1555.
- Admitted Unified plan: `03aee1da-0da0-4837-81ad-72e4016969c6`, revision 2.
- Governing Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Scope: add a controlled browser regression for delayed Quick Entry photo-location saves. The user also approved changing only the stale expected package-scripts digest in `scripts/workspace-skill-sync.test.mjs`.
- Classification: test-only; Regression Guard declaration is self-satisfying.
- Assigned tier: `test-heavy`, including the registered `browser-tests` workload.
- Separate read-only verification: not selected.

## Requirement map

| Local label | Recurrence / expected outcome | Planned guard | Actual delivery and evidence | Gaps / disposition |
|---|---|---|---|---|
| R1 | A delayed first location PATCH must not overwrite a newer Quick Entry Section edit. | `tests/photo-workflow.spec.ts` — “Quick Entry keeps a captured photo at its final location in Reel IDs and Photos Reel”; hold the B/003 PATCH, edit to B/004, then verify the saved photo and both location views. | The test holds the first PATCH, changes Section while it is pending, confirms the later PATCH carries B/004, then checks the photo API record, Reel IDs inputs, and Photos Reel strip card. The focused browser diagnostic passed (`f4d3ad2f-7f9b-4461-91fe-7246366a83bb`). The same Chromium case also passed in the full browser suite (`f13f3eed-6f19-4415-96b1-9d3a208ba74a`). | Delivered. The full bound workload remains incomplete because other browser tests failed and the tested target changed during the run. |
| R2 | The preservation test must compare the current package scripts against their current expected digest. | `scripts/workspace-skill-sync.test.mjs` — “all unrelated scripts, validation order/budgets and private-state ignore bytes are preserved”; assert the unchanged `package.json` scripts digest. | Updated only the stale expected digest from `d793fb7b3ec11a61f72ed2522d3ebd4730e4d816a4c9f22e6b1e33ee91e4e8e7` to `70e2adc8c7f3ca0ce1d0c8392cb4b798d5602d291de4b534494cd9034cdfe49b`. The actual and `HEAD` package-script digests matched. The focused contract case passed (`787c2b5d-5d26-41f3-b9a6-359010f6f5b6`), and the whole `workspace-skill-contract` step passed in the later full run. | Delivered. No package scripts or validation workload changed. |

## Validation

- Plan revision 1 focused Quick Entry browser diagnostic: passed one Chromium case.
- Plan revision 1 full `test-heavy`: stopped at the stale workspace contract digest assertion. The exact case failed again in isolation; the mismatch was verified against the unchanged `package.json`.
- Plan revision 2 focused workspace contract case: passed.
- Plan revision 2 full command: `TASK_ID=03aee1da-0da0-4837-81ad-72e4016969c6 TASK_PLAN_FILE=.local/tasks/03aee1da-0da0-4837-81ad-72e4016969c6.md npm run gate:run -- --tier test-heavy`.
- Observed run: `f13f3eed-6f19-4415-96b1-9d3a208ba74a`, state `INCOMPLETE`. The browser step reported 325 passed, 30 failed, and 2 skipped. The 30 failures were outside this task's changed tests; 29 reported `DOMException: The requested version (3) is less than the existing version (4)` in offline-photo tests, and one Mobile Flow Receiving-section case failed its expected input value. The new Quick Entry regression passed.
- The gate also reported that the tested target changed during execution. The observed `.replit` change was host-managed `exposeLocalhost = true` for port 5001. The run is not a full-tier PASS.
- No offline-queue or Mobile Flow repairs were made; those failures are outside the approved scope.
