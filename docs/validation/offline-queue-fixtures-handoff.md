# Offline queue fixture delivery handoff

## Task and guard

- Local task: `700dd4f4-f97f-4ec7-b108-36414f0d1dc3`, revision 1.
- Bound validation: `test-heavy`.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Planned form: self-satisfying; only Playwright fixture setup changed.
- Tested target: HEAD `04cbfcff3794a755d45d80f85a8a805e4c58b8a1`, files hash `4438fa5ba804b944351261c5d6f7c9adcac7c1820bade91db8eadd92978bdda2`.

## Requirement-to-delivery map

| Requirement | Delivery and assertion | Evidence |
| --- | --- | --- |
| R1: Fixtures follow the production offline queue schema without stale version numbers. | Added `tests/helpers/offline-queue-database.ts`, which asks the production queue module to initialize its database. Updated direct opens and setup in `tests/guest-invite.spec.ts`, `tests/mobile-layout.spec.ts`, `tests/mobile-photo-upload.spec.ts`, `tests/offline-queue.spec.ts`, and `tests/photo-workflow.spec.ts` to initialize through production and open without a hardcoded version. Existing fixture reads, writes, and cleanup remain in place. | Source diff and `git diff --check` pass. No stale versioned opens remain in the five named specs. |
| R1 validation: browser suite covers the changed fixtures. | `browser-tests` ran all discovered cases across the five named specs. | Diagnostic run `5bf6ec85-d382-4a47-999d-b225cf5e9a96`: 354 passed, 2 skipped, 1 failed. The failing case is recorded below; this diagnostic is not full-tier acceptance. |

## Validation results and gaps

| Command | Run | Result |
| --- | --- | --- |
| Bound `test-heavy` | `97e51d1e-6154-4b18-b58f-37286b125317` | **FAIL** at `workspace-skill-contract`; earlier steps passed and later steps were not reached. `scripts/workspace-skill-sync.test.mjs` expects package-script digest `70e2adc8c7f3ca0ce1d0c8392cb4b798d5602d291de4b534494cd9034cdfe49b`, while unchanged `package.json` produced `62fe71356cb6dc46ca70f414592212ae0f3475602c5d5d1ab481a51409bd97fd`. |
| Isolated `workspace-skill-contract` retry | `28a7e5ec-5960-49cc-87cb-472beed4808f` | **FAIL**, reproducing the same digest mismatch. It was recorded by the gate as a self-classified pre-existing failure based on the untouched unrelated files. This classification does not make the required check pass. |
| Bound diagnostic `browser-tests` | `5bf6ec85-d382-4a47-999d-b225cf5e9a96` | **FAIL**: 354 passed, 2 skipped, 1 failed in 30 minutes. `tests/mobile-layout.spec.ts` case “Quick Entry preserves Receiving sections across queued captures and toggle changes” expected section `015` but received an empty value. |
| Changed-file retry, `browser-tests --file tests/mobile-layout.spec.ts` | `63646516-0d43-4841-bd23-93f7f92ef281` | **FAIL**: 44 passed, the same Quick Entry case failed, 0 skipped. The helper call changes are in a different test body in this file, but the repeated failure must be treated as a regression under the applicable gate rule. |

The Quick Entry case does not call `initializeOfflineQueueSchema`; its assertion and behavior were not changed in this task. The failure still requires separate investigation because its file was modified and the file-level retry reproduced it. The assigned scope excludes changes to production behavior and unrelated browser tests, so this task does not attempt that repair. The package-script digest mismatch is also outside the assigned fixture scope.

## Completion assessment

The project task-completion callback marked Task 1563 complete after its configured completion validation passed. This task-board outcome is separate from the bound gate evidence above: the recorded `test-heavy` run failed before reaching browser tests, and the two browser diagnostics failed on the repeated Quick Entry assertion. No full-tier PASS is claimed for those recorded gate runs. The task-completion callback did not create a corresponding new local gate run record.
