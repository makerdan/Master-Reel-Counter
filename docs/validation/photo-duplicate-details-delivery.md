# Photo duplicate details delivery

## Context

- **Task:** 1579 — Keep photo details when making duplicates.
- **Bound plan:** Gate task `db84b973-ef45-42fe-9e55-1da733b8ed53`, revision 1, plan hash `30e7808c478d28bb345b8ffd0ce9f5c11262243a39ec5607e08c00b7022c4384`.
- **Contracts:** Failure Gate Unified `fbabc043ffa91c5c03a5d6b8fbf7f8c533d1f1ec6293f0eba53c5540ebd1fc59`; Regression Guard `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- **Scope and classification:** Test-only mounted-route regression in `server/__tests__/routes.test.ts`; self-satisfying Regression Guard. No production route, metadata, storage, or session-duplication behavior changed.
- **Preflight:** The failure baseline was valid and had no exact `server/__tests__/routes.test.ts` match. `test-standard` covers typecheck and the unit suite containing the route test.
- **Pre-implementation admission:** `gate:new` provisioned the complete revision-1 plan; `gate:guard -- --tier test-standard` returned **ADMITTED** before implementation.
- **Tested snapshot:** Git revision `e8107637abb824376780dba0069de91e23e92fa2`; source fingerprint `f9ea6f00a0412b0dba36c6e48334836dccab9deddb1dd87fa9f6ef7d64de898b`.
- **Validation:** Bound run `c3e336f1-0082-4d8d-b27d-66ee94267a4a` returned **PASS** for all nine `test-standard` steps. The unit suite reported 659 passed, 0 failed, and 2 skipped; the new mounted route case passed. No baseline failure was ignored.

## Requirement map

| Local label | Recurrence / expected outcome | Planned guard or exception | Actual delivery and evidence | Gaps / disposition |
|---|---|---|---|---|
| R1 | Creating a single-photo duplicate must preserve the source's descriptive, capture, relationship, size, uploader, and creation metadata without changing the source row. | Self-satisfying mounted test in `server/__tests__/routes.test.ts`. | `mounted photo duplication preserves source details` seeds distinctive values and an actual parent photo, duplicates through the mounted POST route as an editor, compares each metadata field in the response and persisted row, asserts the actor and distinct key, verifies `intentionalUnassigned` is false, and deep-compares the unchanged source row. Passed in bound run `c3e336f1-0082-4d8d-b27d-66ee94267a4a`. | Delivered and passed. |

## Separate read-only verification

Not selected.
