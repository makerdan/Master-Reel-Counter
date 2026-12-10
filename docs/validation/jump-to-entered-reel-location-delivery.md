# Jump to Entered Reel Location delivery handoff

## Context

- Assigned task: 1451.
- Local Unified identity: `435f51f9-601e-4b40-8f00-8746403e12a2`, sealed revision 5, bound only to `test-heavy`.
- Sealed plan hash: `ab8c6c8df1c06422212b0fd0105a6d751f31530bd3c4eee3ab08d2b627386832`.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: normal/material. The change updates an existing Reel IDs flow and must not lose edited location data or select the wrong photo.
- Scope: handle Enter or Return in the Reel IDs Aisle and Section inputs, select the first other exact location or the next sorted location with wraparound, and preserve autosave. The user authorized updating only the stale expected `package.json` scripts fingerprint in `scripts/workspace-skill-sync.test.mjs`; `package.json` and the other preservation assertions remain unchanged. After validation exposed an unrelated root lockfile URL failure, the user authorized changing only the resolved URL for `@replit/connectors-sdk` to the public HTTPS npm registry URL, preserving its integrity hash and all other entries. After the revision-3 run timed out at 312 of 330 browser tests, the user authorized a shared 45-minute test-heavy budget, preserving all 19 steps and other tier budgets, with a 60-minute outer GitHub deadline for setup and reporting.
- Revision 1 was guarded before implementation. Revision 2 recorded the fingerprint repair. After the user approved the narrow lockfile URL correction, revision 3 was sealed. Revision 4 recorded the user-approved shared timeout amendment. After the revision-4 full run exposed two reproducible browser failures, the user authorized both fixes; revision 5 retains the same identity and `test-heavy` binding.
- Assigned validation: the full `test-heavy` workload in `docs/validation/manifest.json`, invoked with the sealed task ID and `TASK_PLAN_FILE`.
- No separate read-only verification was selected.

## Requirement map

| Label | Recurrence / expected outcome | Planned guard | Actual delivery and evidence | Gaps / disposition |
|---|---|---|---|---|
| R1 | Enter or Return from either location input uses the latest Aisle and Section values and navigates. | Browser assertions trigger the Section and Aisle fields separately and check the selected photo number. | `client/src/pages/session/PhotoMode.tsx` reads both input refs in a shared key handler. `tests/photo-workflow.spec.ts` — “Reel IDs: Enter jumps to the first exact photo from either location field” — passed in the filtered browser diagnostic run `6c049712-f95a-4a53-9df9-9fee414af0a1`. | Diagnostic evidence only; the required full-tier outcome is recorded by the latest `run` event for revision 2 in the local task registry. |
| R2 | Exact matches select the first other photo at that location and preserve edits. | Seed duplicate locations and verify first-match selection plus persisted source metadata. | The exact-match case above seeds duplicate A2 and C2 locations, checks both selected photo numbers, and reads persisted photo metadata. | The filtered diagnostic is not a substitute for the required full tier. |
| R3 | A missing location selects the next sorted location and wraps after the final location. | Exercise forward fallback and wraparound from the mobile-sized Reel IDs layout; verify persisted edits. | `tests/photo-workflow.spec.ts` — “Reel IDs: Enter falls forward by location and wraps when no later location exists” — passed in diagnostic run `6c049712-f95a-4a53-9df9-9fee414af0a1`; the case also checks the mobile Section input’s `enterkeyhint="done"`. | The filtered diagnostic is not a substitute for the required full tier. |
| R4 | The workspace skill contract remains precise without blocking the assigned full tier. | Update only the expected hash for the unchanged `package.json` scripts and preserve all other byte-hash assertions. | `scripts/workspace-skill-sync.test.mjs` now expects the observed SHA-256 of `JSON.stringify(package.json.scripts)`; the other script, manifest, and ignore-file assertions remain intact. The contract step passed in the first revision 2 full run. | The authoritative full-tier result is the latest `run` event for revision 4 in `docs/validation/unified-registry-v2/tasks/43/435f51f9-601e-4b40-8f00-8746403e12a2/`. A filtered diagnostic or interrupted run is not a PASS. |
| R5 | The root connectors SDK lockfile entry uses a portable HTTPS URL without changing package integrity. | Run the existing root lockfile portability case and review that the one-line diff preserves `integrity`. | `package-lock.json` now resolves `@replit/connectors-sdk` through `https://registry.npmjs.org`; only `resolved` changed, with `integrity` unchanged. The exact root portability case passed in diagnostic run `42ab7d1a-d16e-49b9-8eda-6982ccec1183`. | The diagnostic is not a substitute for the required full tier. |
| R6 | The shared heavy budget allows the unchanged browser workload to complete without weakening other checks. | Preserve all 19 ordered heavy steps and the other tier budgets; pin the manifest digest and 2,700,000 ms timeout, and require a 60-minute GitHub job. | Revision 4 is bound to the new workload hash and its sealed assertions cover the manifest and outer workflow budget. | The authoritative full-tier result is the latest revision-4 `run` event; the prior incomplete run remains historical evidence only. |
| R7 | Scanner Apply stores the pin label as the linked entry's position through its current background-job flow. | Complete the apply job, then read the saved entry and photo pin; assert the position equals the label and the pin links to that entry. | `tests/pin-position.spec.ts` now verifies persisted entry position and pin linkage. The file diagnostic `85ff5a5a-16f7-4b15-be71-8ba00a2e3b68` passed all 3 cases, including the scanner commit case. | The diagnostic is not a substitute for the required full tier. |
| R8 | Keyboard navigation through a long catalog list keeps the active option when scrolling beneath a stationary pointer, while deliberate pointer movement still updates hover selection. | Keep the pointer over the list, close and reopen it without moving the pointer, press ArrowDown eight times, and assert option eight is selected and visible; verify hover synchronization after actual pointer movement. | `SingleEntryMode.tsx` now updates hover selection on pointer movement rather than pointer entry. `tests/shared-wire-catalogs.spec.ts` covers the stationary-pointer sequence and deliberate hover; its file diagnostic `8497d9a1-2e42-44f4-b9b6-75891a0196a6` passed all 7 cases. | The diagnostic is not a substitute for the required full tier. |

## Validation record

The first revision 2 full run (`f286f3be-4de9-40d9-85c6-61b5bf85c384`) reached `unit-tests` and failed the unrelated root lockfile portability assertion. Its exact retry failed again; `gate:classify` recorded it as pre-existing because the task-range diff left both the lockfile and test unchanged (`2f246461-8f4c-452b-a5e3-9b6841dba9f8`). That classification was not a PASS. The user then approved the one-line lockfile URL repair. The later interrupted revision 2 run (`d7e23960-633a-45cb-a4f6-377713c99cec`) was recovered as `INCOMPLETE` after its cleanup deadline and is not validation evidence. The exact portability case now passes as a focused diagnostic.

Revision-3 full run `494e2282-da96-4d59-ad46-c8f4c4e53809` completed 18 of 19
steps successfully. Browser execution timed out at the previous 2,040,000 ms
budget after reaching test 312 of 330; the result is `INCOMPLETE`, not a
browser assertion failure or full-tier pass. The user then authorized the
45-minute budget update documented in
`docs/validation/heavy-budget-45-minute-update.md`.

Revision 4's full `test-heavy` run (`e27aa993-4fd3-4ad3-909f-26e08894121e`)
completed the browser step but failed two unrelated browser cases after 326
passed and 2 skipped. Both failures reproduced in focused diagnostics. The
user then authorized the narrowly scoped revision-5 fixes.

Revision 5 is sealed with the same workload hash
`507267dad9c059264251011acf0462fa8eac205e2f0791c3dcdf164ca178c7fa`.
The scanner and shared-catalog file diagnostics passed after their changes.
The revision-5 full `test-heavy` run is the acceptance attempt for the current
target. Its terminal state and immutable step evidence are recorded in the task
registry; filtered diagnostic runs do not replace that required full result.
