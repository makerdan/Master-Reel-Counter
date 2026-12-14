# Queued photo version-3 upgrade regression handoff

## Context

- Assigned task: 1564, “Verify queued photos survive offline database upgrades.”
- Local sealed plan: `a511e63c-80df-442a-ad25-0f08005316e5`, revision 3 (amended for the owner-approved 60-minute `test-heavy` budget and 75-minute CI headroom).
- Governing Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Approved scope: browser coverage for a queued photo and its Blob, registration, owner, filename, and capture metadata surviving a version-3-to-current IndexedDB upgrade. Production migration changes are excluded unless the test demonstrates data loss.
- Classification: material data-integrity risk; normal Regression Guard form.
- Required tier: `test-heavy`, including its `browser-tests` step.
- Separate read-only verification: not selected.

## Requirement-to-delivery map

| Label | Recurrence / expected outcome | Planned guard | Actual delivery and evidence | Gaps / disposition |
|---|---|---|---|---|
| R1 | A queued photo or its registration, owner, filename, or capture metadata is lost while a real version-3 database upgrades. | Seed the version-3 stores and Blob, invoke the production queue initializer, then compare the complete record and Blob digest and check owner scoping. | `tests/mobile-photo-upload.spec.ts` — “queued photo survives a real offline database schema upgrade.” Passed in full bound `test-heavy` run `33bb5266-539f-415a-ab0f-4bb4b911ef0d` (revision 3; all 21 steps PASS; `browser-tests` 373 passed, 2 skipped, 0 failed in 30.4m). | Delivered and verified by full bound `test-heavy` PASS. |
| R2 | A check falsely accepts a missing photo, changed Blob, or missing registration key. | Apply the same full-snapshot matcher to a missing record and altered Blob/registration controls. | The same test asserts that the matcher rejects `null`, a changed Blob digest, and a missing registration key; verified in full bound `test-heavy` run `33bb5266-539f-415a-ab0f-4bb4b911ef0d` (PASS). | Delivered and verified by full bound `test-heavy` PASS. |

## Validation and blocker

- Pre-implementation `gate:guard -- --tier test-heavy`: ADMITTED, revision 1.
- Focused browser diagnostic: the new case passed in Chromium. This does not replace the full tier.
- Required full-tier run `624ab46d-0803-4d60-b649-5d48c6ae2f5d`: **FAIL** at `workspace-skill-contract`, before later steps including the full browser suite.
- The failing assertion expected package-script hash `70e2adc8c7f3ca0ce1d0c8392cb4b798d5602d291de4b534494cd9034cdfe49b`; the current hash was `62fe71356cb6dc46ca70f414592212ae0f3475602c5d5d1ab481a51409bd97fd`.
- Supported isolated retry `38820e1b-5984-42ef-9708-7c8dfcd73780` reproduced the same failure.
- [SELF-CLASSIFIED PRE-EXISTING] `workspace-skill-contract` — evidence: the failing assertion compares a hardcoded package-script fingerprint; both `package.json` and `scripts/workspace-skill-sync.test.mjs` are unchanged by this task, and the exact isolated retry reproduced the same mismatch. The retry establishes reproducibility, not provenance.
- Task 1566's merged snapshot (`main-repl/main` `91dd8bf1`) was merged cleanly into this checkout (`b050fa67`), and `npm run test:workspace-skill` passed (21/21).
- Plan `a511e63c-80df-442a-ad25-0f08005316e5` was amended to revision 2 for the updated 45-minute (`2700000ms`) `test-heavy` workload and re-guarded (`ADMITTED`).
- Full-tier run `86561547-f6f3-4977-a5f9-413dbd99d74b` (revision 2): **INCOMPLETE** (timeout). All 20 preceding steps passed in 553s (9.2m). `browser-tests` reached **286 passed, 2 skipped, 0 failed** in 2147s (35.7m) — including the new `tests/mobile-photo-upload.spec.ts` case — before the 45-minute whole-tier cap sent `SIGTERM` with ~45 tests still unrun (`review-tab`, `scan-parity`, `shared-wire-catalogs`, `undo-redo`, and `mobile-chromium`).
- Owner approved raising the shared `test-heavy` budget from 45m (`2700000ms`) to 60m (`3600000ms`) with 75-minute CI headroom in `.github/workflows/validation.yml` and matching assertions in `scripts/workspace-skill-sync.test.mjs` and `scripts/__tests__/github-actions-workflow.test.mjs`. Plan `a511e63c-80df-442a-ad25-0f08005316e5` was amended to revision 3 and re-guarded (`ADMITTED`).
- Full-tier run `675beef8-0096-4e76-929c-243528240be2` (revision 3): **FAIL** at `browser-tests` (370 passed, 2 skipped, 3 failed in 31.5m; all 20 preceding steps passed). All three failures were test-only issues in `tests/mobile-photo-upload.spec.ts`: (1) the new v3 upgrade test attached its `page.on("request")` listener before navigating to `/__offline-queue-v3-upgrade-fixture`, capturing leftover `beforeEach` dashboard `GET /api/...` requests; (2) two `mobile-chromium` session-error tests unconditionally expected `dialog-help-onboarding` after merged commit `34e836a0` persisted Welcome guide dismissal per account.
- Fixed all three test-only issues in `tests/mobile-photo-upload.spec.ts` (moved the request listener after `page.goto` and switched the two session-error tests to `page.addLocatorHandler` for `dialog-help-onboarding`). Focused isolated verification passed all 3 cases in 40.0s.
- Final required full-tier run `33bb5266-539f-415a-ab0f-4bb4b911ef0d` (revision 3): **PASS** across all 21 steps, including `browser-tests` (373 passed, 2 skipped, 0 failed in 30.4m). This final handoff entry is a document-only observation recorded after the passing run.

No production migration code was changed; the focused test did not demonstrate data loss.
