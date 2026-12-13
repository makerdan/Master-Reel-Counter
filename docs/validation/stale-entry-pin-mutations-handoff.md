# Stale entry and pin mutations handoff

## Scope and admission

Assigned task 1567, local execution identity
`1c29c97e-a2af-46e4-bc2e-83d36a05d5c1`, sealed revision 1.
The Failure Gate full-package pin is
`fbabc043ffa91c5c03a5d6b8fbf7f8c533d1f1ec6293f0eba53c5540ebd1fc59`;
the Regression Guard full-package pin is
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.

This is a material data-integrity and concurrency repair. The task assignment
authorized the scope. Source and test edits were already present before the
local plan and guard were established; the guard returned **ADMITTED** after
those edits and before the bound validation run. This handoff does not claim
pre-implementation local admission or retroactive admission. The sealed plan
matches the assigned scope; no scope or tier amendment was made.

The `test-standard` tier is the lightest registered tier that runs the
PostgreSQL-backed route tests through `unit-tests`. The baseline catalog was
inspected; no entry-conflict test failure matched its unrelated non-ignored
browser watches. No baseline was ignored or owned for repair. Separate
read-only verification was not selected.

## Requirement map

| Requirement | Delivered protection | Regression case and assertion | Status |
|---|---|---|---|
| R1: A stale undo cannot delete an entry changed after the caller read it. | `server/routes/entries-pins.ts` uses `deleteEntryIfUpdatedAt`; `server/storage.ts` makes the authorized-session and revision checks part of one conditional delete. | `server/__tests__/entry-conflict-cases.ts` — “stale undo deletion conflicts when a newer entry PATCH commits first” queues both requests behind a PostgreSQL row lock, then asserts PATCH 200, DELETE 409, and the updated entry remains persisted. | Delivered |
| R2: A same-revision pin or flag mutation cannot overwrite the committed winner. | Both pin PATCH routes use `updatePinIfUpdatedAt` when a token is supplied. The storage update checks the revision in its `UPDATE` predicate and advances the returned revision. Token-free updates remain accepted; ordinary pin fields remain partial, and unflagging clears the reason. | `server/__tests__/entry-conflict-cases.ts` — “pin and flag revision checks admit one same-revision writer and preserve optional tokens” forces both writers to wait on a PostgreSQL pin lock, then asserts one 200, one 409, winner persistence, partial-field preservation, token-free compatibility, and normalized unflagging. | Delivered |

## Validation

The full bound `test-standard` run was **PASS**:

- Run: `9755930e-97c8-4f74-8e20-8105e06a2e66`
- Task plan: revision 1
- Tested target: `dfb80b3e97decdbba36083876d264fba62501d91`,
  fingerprint `9821e420e9e56e1a1fa5b8aba9ac63802ba06ea8e772d263f22a6a9fdcd7c33b`
- All 9 registered steps passed: typecheck, storage lint, port-reference scan,
  storage-lint contract, unit tests, Clerk release contract, Vite HMR tests,
  validation contracts, and manifest parity.
- Unit tests: 659 tests, 657 passed, 0 failed, 2 skipped.
- Cleanup was confirmed. No run failures were ignored or classified as
  pre-existing.

This delivery handoff was added after the bound run. It is documentation-only;
the application and test files represented by the tested target were not edited
after that run.
