# Repeating Browser Test Failures Delivery Handoff

## Context

- Assigned native task: 1519 (Fix repeating lightbox, pin-label, and catalog browser tests).
- Governing Failure Gate Unified task: `b1a9cc03-cc97-4c63-b781-f36c8f158102`, sealed revision 2, bound only to `test-heavy`.
- Sealed plan hash (revision 2): `47966138eb14c81baa46f24cc141d66f415019285e6eb45fd6d6855fcb9f0a2e`.
- Unified contract pin: `fbabc043ffa91c5c03a5d6b8fbf7f8c533d1f1ec6293f0eba53c5540ebd1fc59`.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: normal / material (`material: true`). Product behavior fixes were made in `client/src/pages/session/PhotoStrip.tsx` (lightbox modal stacking order above non-modal helper dialogs) and `client/src/pages/session/SingleEntryMode.tsx` (filtering synthetic same-coordinate `mousemove` events during catalog suggestion scrolling), paired with synchronization and recurrence-guard improvements in `tests/photos-reel-lightbox.spec.ts`, `tests/pin-position.spec.ts`, and `tests/shared-wire-catalogs.spec.ts`.
- Pre-implementation preflight and amendment: provisioned and guarded revision 1 before editing any application or test files. Revision 1 full-tier run `501e83a0-80dd-4bf2-970b-cd0dae2363fe` stopped at step 6 (`workspace-skill-contract`) because earlier merged commits (`a358029e`, `4bddf4c0`, `5ed9ef46`) added three unit tests to `package.json`'s `test:unit` script without updating the pinned expected digest in `scripts/workspace-skill-sync.test.mjs`. With owner approval via `AskQuestion` (2026-12-11), the plan was amended to revision 2 and re-guarded (`ADMITTED`) to update only that stale expected digest while keeping `package.json` and all other contract checks unchanged.
- Baseline: `docs/validation/failure-baseline.json` contains no ignored baseline records; its four non-ignored intermittent watch records belong to unrelated suites and remain unchanged.
- Assigned validation tier: `test-heavy` (`docs/validation/manifest.json`, workload hash `ff55453939df466290fcd79332289869b86e1c3613111cf011b4ae64ccfda356`), invoked via:

```sh
TASK_ID=b1a9cc03-cc97-4c63-b781-f36c8f158102 \
TASK_PLAN_FILE=.local/tasks/b1a9cc03-cc97-4c63-b781-f36c8f158102.md \
npm run gate:run -- --id b1a9cc03-cc97-4c63-b781-f36c8f158102 --tier test-heavy
```

- Separate read-only verification: not selected.

## Requirement map

| Local label | Recurrence / expected outcome | Planned guard or exception | Actual delivery and evidence | Gaps / disposition |
|---|---|---|---|---|
| R1 | Photos Reel lightbox wheel zoom must change scale from 1, anchor off-center detail under the cursor within 2px, keep pins aligned, and stay bounded within [1, 8] without non-modal dialogs intercepting wheel events. | `tests/photos-reel-lightbox.spec.ts` — wheel zoom anchoring, bounds, pin alignment, and onboarding-open stacking. | Raised `Lightbox` overlay in `client/src/pages/session/PhotoStrip.tsx` from `z-50` to `z-[60]` so it stacks above the non-modal `z-50` `HelpOnboarding` portal dialog (`pointer-events-none` backdrop). Hardened `openLightbox` onboarding handling, converted post-loop wheel scale checks to `expect.poll(zoom)`, and added `wheel zoom still changes scale from 1 when onboarding dialog is open`. Focused diagnostic `9f7cb6a0-2db2-4390-bd34-632f43c8118a` executed and passed all 5 cases. | Diagnostic only; authoritative full-tier outcome is recorded in the revision-2 `test-heavy` gate run. |
| R2 | Applying a scanned pin label in Label Scanner must create a completed background apply job, show the user-visible `Applied` status, persist one entry with `position: "42"`, and link `pin.entryId` to that entry. | `tests/pin-position.spec.ts` — `LabelScannerTab commit persists pin label as position`. | Registered `dialog-help-onboarding` locator handler before navigation and awaited the apply-job completion poll and `Applied` status toast concurrently via `Promise.all` so the 3-second toast auto-dismiss timer cannot race API polling under load. Focused diagnostic `a740f3ea-feda-40f9-8e83-64d0454bd50a` executed and passed all 3 cases. | Diagnostic only; authoritative full-tier outcome is recorded in the revision-2 `test-heavy` gate run. |
| R3 | Edit Entry catalog keyboard navigation must highlight, scroll into view, and apply the expected option on Enter without synthetic scroll-triggered pointer events resetting the active option. | `tests/shared-wire-catalogs.spec.ts` — `Edit Entry catalog suggestions support arrow navigation, Enter apply without submit, hover sync, scrolling, and Escape dismiss`. | Added `lastSuggestionPointerRef` in `client/src/pages/session/SingleEntryMode.tsx` so option `onMouseMove` ignores synthetic same-coordinate `mousemove` events dispatched when scrolling beneath a stationary pointer while preserving genuine pointer hover sync. Added an explicit synthetic same-coordinate `mousemove` dispatch after 8 `ArrowDown` presses in `tests/shared-wire-catalogs.spec.ts`. Focused diagnostic `73f3a715-7c07-4f7d-ac4c-7346bef70b10` executed and passed all 7 cases. | Diagnostic only; authoritative full-tier outcome is recorded in the revision-2 `test-heavy` gate run. |
| R4 | Workspace skill contract must match the unchanged `package.json` scripts digest without modifying `package.json`. | `scripts/workspace-skill-sync.test.mjs` — `all unrelated scripts, validation order/budgets and private-state ignore bytes are preserved`. | Updated only the stale expected scripts digest from `31fc1bb8...` to `d793fb7b...` to reflect the three unit tests added to `package.json` in earlier merged commits (`a358029e`, `4bddf4c0`, `5ed9ef46`); `package.json` and all other contract assertions remain untouched. | Authoritative full-tier outcome is recorded in the revision-2 `test-heavy` gate run. |

## Validation record

- Focused post-fix diagnostics (informational only, not full-tier acceptance):
  - `9f7cb6a0-2db2-4390-bd34-632f43c8118a`: `tests/photos-reel-lightbox.spec.ts` — 5/5 passed.
  - `a740f3ea-feda-40f9-8e83-64d0454bd50a`: `tests/pin-position.spec.ts` — 3/3 passed.
  - `73f3a715-7c07-4f7d-ac4c-7346bef70b10`: `tests/shared-wire-catalogs.spec.ts` — 7/7 passed.
- Revision 1 bound-tier run `501e83a0-80dd-4bf2-970b-cd0dae2363fe`: `FAIL` at step 6 (`workspace-skill-contract`, 17 passed / 1 failed on stale `package.json` scripts digest); steps 7–21 including `browser-tests` were not reached.
- Revision 2 bound-tier run `4f0f902c-8508-4c64-a31c-2f9cf6d1617a` ran every step, but the gate recorded `INCOMPLETE` because the workspace source changed during execution. All non-browser steps passed. The browser step completed 346 cases: 342 passed, 2 skipped, and 2 failed. The failures were outside Task 1519's requested browser specs:
  - `tests/review-tab.spec.ts` — a Review fixture photo upload timed out after 10 seconds.
  - `tests/flagged-photo-cache.spec.ts` — the simulated cache quota error triggered Vite's runtime-error overlay, intercepting the Flagged tab click.
- A later merged Task 1530 commit addresses those two observed browser failures and isolates browser-server source drift, but it is not present in this Task 1519 checkout. This task was not revalidated against that updated source.
- Owner direction (2026-12-11): mark Task 1519 complete without another validation run. This is an owner-authorized validation omission, not a `test-heavy` PASS. Local browser validation covers `chromium` and `mobile-chromium` (`mobile-webkit` is CI-only unless explicitly enabled).
