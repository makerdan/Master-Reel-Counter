# Pin parent-link undo and redo delivery

## Context

- Assignment: Task 1681, “Undo and redo pin-to-pin links and unlinks in Reel IDs.”
- Classification: behavioral addition to the session undo/redo pipeline.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Planned recurrence: undoing or redoing a link or unlink must restore the expected `parentPinId` and update linked shading on both pins.
- Separate read-only verification: not selected.

## Requirement map

| Label | Requirement and planned guard | Delivered assertion | Result / gaps |
|---|---|---|---|
| R1 | Linking or unlinking without deleting a duplicate entry records an undo action; Undo and Redo restore the previous or next parent pin and refresh the parent/child pin states and blue shading. | `tests/pin-linking.spec.ts`, “undoes and redoes pin links and unlinks without deleting an entry”: exercise link → undo → redo and unlink → undo → redo; after each step assert the child pin’s API `parentPinId`, the child marker’s `pin-linked` class, and the parent marker’s matching class state. The existing merge case also asserts that Undo stays disabled after duplicate-entry deletion. | Delivered; focused browser run passed both `@pin-linking` cases. |
| R2 | The link and unlink endpoints used by Undo and Redo preserve the requested relationship without deleting an entry. | `server/__tests__/pin-linking.test.ts`, “link-parent endpoints support undo and redo for link and unlink without deleting entries”: assert persisted `parentPinId` after each endpoint in both inverse sequences and `deletedEntryId` is null for the link. | Delivered; the case passed in the standard unit workload. |

## Validation outcome

- `npm run typecheck`: passed as part of `npm run test-standard`.
- `npm run test-standard`: typecheck, storage lint, port-reference scan, and storage-lint contract passed. Unit tests reported 715 passed, 2 failed, and 2 skipped; the two failures were the standard and full exploded-PDF marker-position geometry cases in `server/__tests__/pdf-photo-cases.ts`. Later standard-tier steps were not reached.
- Focused browser command: `BROWSER_TEST_SHARD_COUNT=1 node scripts/run-browser-tests.mjs --grep @pin-linking`; 2 passed, 0 failed, using the isolated browser database and port.
- The assigned task did not provide a Unified task-plan identity or bound tier. These local results are recorded as observed checks, not as a bound-tier PASS.

No changes were made to the duplicate-entry merge behavior: links that delete a duplicate entry do not add a link action to the undo stack.
