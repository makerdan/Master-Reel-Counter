# Help identity isolation and Quick Entry handoff

## Governing context

- Assigned task: 1470, **Keep one user's Help dismissal from hiding another's welcome**.
- Governing plan: `1aa6a6ee-4ceb-438b-af9d-951880fdb028`, revision 4; plan hash
  `34e37f5f9430258c0e8809b3d7f775fca6596c069f7c3cc4b418f1f34c970456`.
- Regression Guard source: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: normal, material. The assigned Help regression is test-only;
  the owner later approved the Mobile Quick Entry repair and test-heavy budget
  expansion after the initial full run timed out and the mobile case failed.
- Preflight inspected the approved scope and baseline catalog before editing.
  The owner also approved repairing the stale workspace scripts fingerprint.
  The final plan was resealed after the workload manifest changed; no tier or
  workload steps changed.
- The full tier remained `test-heavy`. No independent verification was selected.
- No package scripts, Help copy, authentication policy, content version, storage
  keys, or other validation tiers changed.

## Requirement map

| Label | Recurrence / expected outcome | Guard and actual delivery | Evidence and disposition |
| --- | --- | --- | --- |
| R1 | A second approved identity must see and dismiss its own first-run Help guide without changing the first identity's choice. | `tests/help-guide.spec.ts` switches from the first approved identity to `secondApprovedIdentity`, checks the second welcome, dismisses it, then switches back to both accounts and verifies each remains dismissed. No Help product code changed. | The case passed in the full browser run. Delivered. |
| R2 | The workspace-skill contract must match the unchanged `package.json` scripts object. | Updated only the expected fingerprint in `scripts/workspace-skill-sync.test.mjs`; the package scripts were not changed. | `workspace-skill-contract` passed in the full tier. Delivered. |
| R3 | Quick Entry must preserve a user's Receiving toggle, queued section, and saved section. | `SingleEntryMode` now synchronizes the checkbox only when its relevant default changes. The browser case asserts the unchecked state survives form edits, rechecking restores section `015`, and saving submits aisle `Receiving` with section `015`. | Focused diagnostic `0f01b44d-2ae8-4aa9-a1e7-58ecad269e4c` passed 1/1; the case also passed in the full browser run. Delivered. |
| R4 | The complete heavy tier must finish within its budget while CI retains reporting headroom. | Kept all 21 `test-heavy` steps, raised only its timeout to 2,700,000 ms, and retained the 60-minute GitHub Actions timeout with an explicit greater-than assertion. | Workspace and GitHub workflow contract tests passed in the full tier. Delivered. |

## Validation

Bound tier: `test-heavy`, 21 registered steps. Supported invocation:

```sh
TASK_ID=1aa6a6ee-4ceb-438b-af9d-951880fdb028 \
TASK_PLAN_FILE=.local/tasks/1aa6a6ee-4ceb-438b-af9d-951880fdb028.md \
npm run gate:run -- --tier test-heavy
```

The final bound run was `51366f2c-f02e-4064-acda-55db6eafeea8`, 2026-12-13
00:59:59–01:40:54 UTC (2,455,469 ms). It completed within the 2,700,000 ms
budget: all 20 non-browser steps passed, and browser tests reported 355 passed,
2 skipped, and 1 failed. The run's raw state remains `FAIL`; it is not rewritten.

Tested source fingerprint: `6cf263f616e3f1484da12b08e6d69029c1c1e8033781035704e838f9296d5424`.
The bound run recorded `changed: false`. The later exact retry had the same
fingerprint. The task changes were committed without changing that source
fingerprint; the baseline watch and this handoff were added after validation
as evidence-only records.

The single failure was `tests/shared-wire-catalogs.spec.ts` → “Reel IDs draft
and committed suggestions sort by length on typing and focus without changing
selection”: the `SORTREEL*` suggestions list was empty at the assertion. Its
failure snapshot also showed “Session ownership changed. Updating access.
Reconnecting…”. This is an observation, not a proven cause.

Supported exact-case retry `fb1bbb0b-600c-4b28-86bb-d31415a9cfbb` executed one
case and passed (`diagnostic.outcome: SUCCEEDED`, 1 passed, 0 skipped). The
test, suite, and Reel ID suggestion sources are untouched by this task's
application/test diff. Under **Single intermittent failure**, the complete
bound run therefore counts as PASS; the tier was not rerun. This is not
pre-existing provenance, and the catalog entry is a non-ignored watch only.

`test-results/failure-gate/playwright.json` and local Gate run records contain
the raw execution evidence. The signed-in browser UI was exercised by the
authenticated browser tests; no separate read-only review was requested.

## Final disposition

All four plan requirements are delivered. The full tier finished within the
expanded budget, and the only failure met the untouched-source single
intermittent-failure rule after its exact isolated retry passed. The relevant
baseline record documents that observation without suppressing future failures.
