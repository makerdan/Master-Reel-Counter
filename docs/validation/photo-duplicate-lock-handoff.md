# Locked photo duplication delivery handoff

## Context

- **Task:** 1578 — Prevent locked editors from copying photos.
- **Bound plan:** Gate task `c9089719-6025-4de8-8f07-9edd9650040f`, revision 1, plan hash `5afd28171aa41109d74a30db4c92dd0f3ea04f57005a29debdb18f1f45bdf2fc`.
- **Regression Guard:** Self-satisfying test-only scope in `server/__tests__/routes.test.ts`; production lock and duplication behavior were not changed.
- **Preflight:** Inspected `docs/validation/failure-baseline.json` and the mounted route suite. No matching locked-photo-duplicate route failure was present; no baseline was ignored.
- **Final validation:** Bound `test-standard` run `b42ff9c2-bd2c-445d-ba44-f40fd0dc2509` passed all nine registered steps. The unit suite reported 659 passed, zero failed, and two skipped; the new route case passed.
- **Tested target:** Base revision `5725001adc20e9e4d8c0a0728ed663d17d45fc58`; target file fingerprint `de2202bdda19358e2531f3e16468e8b4b4813a9690598b678195691ce3edc05c`.
- **Earlier attempts:** The first run stopped at typecheck on an assertion type error in the new test, which was corrected. A subsequent run passed every registered step but was recorded as `INCOMPLETE` because the Mockup Sandbox's generated import list reordered during execution. The final bound run used the stable generated output and passed.
- **Additional generated output:** The Mockup Sandbox module index was reordered by its generator during validation. It remained stable during the final run and does not alter photo duplication behavior.

## Requirement map

| Local label | Recurrence / expected outcome | Planned guard or exception | Actual delivery and evidence | Gaps / disposition |
|---|---|---|---|---|
| R1 | A locked editor receives the existing 403 before storage copy, photo-row creation, broadcast, or `photo_duplicated` activity. | Self-satisfying mounted test in `server/__tests__/routes.test.ts`. | `mounted photo duplication respects locked-session checks before copying` seeds a tracked source object and editor collaborator; it asserts the exact locked response, zero copy calls, no added photo row, no room events, and no activity call or persisted activity row. | Delivered; case passed in the bound `test-standard` run. |
| R2 | The owner can still duplicate while the session remains locked, using a distinct storage key and existing success side effects. | Self-satisfying mounted test in `server/__tests__/routes.test.ts`. | The same case asserts owner success, a different storage key, one tracked-object copy, one new photo row, photo sync and activity broadcasts, one persisted `photo_duplicated` log, and that the session remains locked. | Delivered; case passed in the bound `test-standard` run. |

## Separate read-only verification

Not selected.
