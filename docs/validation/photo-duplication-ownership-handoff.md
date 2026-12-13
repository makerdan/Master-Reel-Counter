# Photo duplication ownership handoff

## Context

- **Task:** 1526 — Prevent photo duplication from exposing another user's image.
- **Bound plan:** Gate task `714e1f85-b751-4d22-a764-a0598942251a`, revision 2, plan hash `389547d3de6f5bb71cc567f3c5978fb656d3302d2c6be22b81785e1913d6f11d`.
- **Contracts:** Failure Gate Unified `fbabc043ffa91c5c03a5d6b8fbf7f8c533d1f1ec6293f0eba53c5540ebd1fc59`; Regression Guard `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- **Scope and classification:** Test-only mounted-route regression coverage in `server/__tests__/routes.test.ts`. The admitted Regression Guard declaration is self-satisfying; no production authorization or storage behavior changed.
- **Preflight:** Inspected `docs/validation/failure-baseline.json`; it contains no applicable `server/__tests__/routes.test.ts` failure record, so no failure was ignored. The intended `test-standard` tier includes typecheck and unit tests, including the route suite. The plan guard admitted revision 2 before implementation.
- **Tested snapshot:** Git revision `04cbfcff3794a755d45d80f85a8a805e4c58b8a1`; source fingerprint `434288bc84ad87459effc450aa1709db47841e4d74949691d1e967ab8482015b`.
- **Validation:** Bound `test-standard` run `8556dcfe-bb33-4064-a729-102a8012cdf1` passed all nine registered steps. Earlier attempts stopped at typecheck; the test-fixture typing issues were corrected before this passing run.

## Requirement map

| Local label | Recurrence / expected outcome | Planned guard or exception | Actual delivery and evidence | Gaps / disposition |
|---|---|---|---|---|
| R1 | A user without access to the source session receives the existing 404 and cannot cause a copy, photo row, broadcast, or activity event. | Self-satisfying mounted test in `server/__tests__/routes.test.ts`. | `mounted photo duplication blocks foreign and viewer access before copying` sends a foreign user to the registered `POST /api/photos/:id/duplicate` route and asserts the exact 404, zero storage copies, zero broadcasts, no added photo row, and no activity call or persisted activity row. | Delivered; case passed in bound run `8556dcfe-bb33-4064-a729-102a8012cdf1`. |
| R2 | A source-session viewer receives the existing edit-permission 403 before any duplicate side effect. | Self-satisfying mounted test in `server/__tests__/routes.test.ts`. | The same case asserts the exact viewer 403, zero storage copies, zero broadcasts, no added photo row, and no activity call or persisted activity row. | Delivered; case passed in bound run `8556dcfe-bb33-4064-a729-102a8012cdf1`. |
| R3 | An authorized editor can duplicate with photo management enabled but session creation disabled, and receives an independent storage key. | Self-satisfying mounted test in `server/__tests__/routes.test.ts`. | The same case asserts the editor's 200 response, distinct storage key, exactly one copy from the pre-seeded tracked source object, one added photo row, and the expected sync/activity broadcasts and persisted `photo_duplicated` event. | Delivered; case passed in bound run `8556dcfe-bb33-4064-a729-102a8012cdf1`. |

## Separate read-only verification

Not selected.
