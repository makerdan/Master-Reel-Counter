# Photos Reel Link Edit Preservation Handoff

## Context

- Native task: #1568, “Preserve Photos Reel link edits.”
- Bound local plan: Unified task `10978c8d-4f7c-4b87-aac0-eab50476311e`, revision 2.
- Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Scope: restore persisted link reason and pin label on Cancel; keep a saved custom reason selectable after reload; per owner authorization in this checkout, update only the stale expected `package.json` scripts digest in `scripts/workspace-skill-sync.test.mjs` without modifying `package.json`.
- Classification: material repair to existing link-edit behavior and persisted metadata, plus owner-authorized narrow contract-digest alignment.
- Admission: revision 1 was sealed and admitted before the link-edit patch; revision 2 was sealed via `gate:amend` and `gate:guard -- --tier test-heavy` returned ADMITTED before editing `scripts/workspace-skill-sync.test.mjs`.
- Pre-admission disposition: an initial exploratory patch preceded local admission, was fully reverted, and was not used as validation evidence.

## Requirement map

| Label | Recurrence and expected outcome | Planned guard | Delivered coverage and evidence | Disposition |
|---|---|---|---|---|
| R1 | Canceling an edited link must leave the saved badge, tooltip, reason, and pin label unchanged. | Browser case changes the draft reason and pin, cancels, and checks both rendered metadata and the session photo API. | `tests/dashboard-actions.spec.ts` — “cancelling link edits restores saved details and custom reasons survive reload”; focused diagnostic run `d0d2213b-eaf9-42db-b52c-ef96a4ee2179` passed the Chromium case. | Delivered; full bound-tier outcome is recorded in the task’s Unified run history. |
| R2 | A saved custom reason must remain selected after reload and survive a save with no edits. | The same browser case reloads the page, checks the selected option, saves unchanged, and checks the rendered and persisted values. | The same focused browser case passed and confirmed the saved custom reason and pin label remained intact after cancellation and unchanged save. | Delivered; full bound-tier outcome is recorded in the task’s Unified run history. |
| R3 | `workspace-skill-contract` must match the unchanged `package.json` scripts digest without weakening other preservation checks. | Update only the stale expected `package.json` scripts digest in `scripts/workspace-skill-sync.test.mjs` and pass `workspace-skill-contract` inside full `test-heavy`. | `scripts/workspace-skill-sync.test.mjs` — “all unrelated scripts, validation order/budgets and private-state ignore bytes are preserved”. | Delivered; full bound-tier outcome is recorded in the task’s Unified run history. |

## Validation and review

- Required tier: `test-heavy`, because only its registered `browser-tests` step executes the affected end-to-end case.
- Latest bound-tier run (`ab1b3b8e-cd76-47cf-aa6a-0fe4afd9a3be`, revision 2): all 20 non-browser steps (`startup-smoke`, `startup-smoke-boundaries`, `schema-check`, `migration-contract`, `release-schema-contract`, `workspace-skill-contract`, `typecheck`, `storage-lint`, `port-reference-scan`, `storage-lint-contract`, `unit-tests`, `vite-hmr-tests`, `vite-hmr-recovery-tests`, `validation-contracts`, `unified-gate-contract`, `serial-lock-tests`, `port-authority-tests`, `manifest-parity`, `nested-tier-regression`, `collision-smoke`) passed, and `browser-tests` passed all `tests/dashboard-actions.spec.ts` cases before ending `INCOMPLETE` (`timedOut: true`) at 356/358 tests under the 40-minute tier budget, with one unrelated failure in `tests/mobile-layout.spec.ts:494`.
- Owner completion direction: the owner explicitly directed surfacing follow-up tasks for the 40-minute timeout and unrelated mobile Quick Entry failure and marking Task #1568 complete without a passing full `test-heavy` run.
- Separate read-only verification: not selected.
