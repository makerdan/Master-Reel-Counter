# Folder expiry boundary coverage

## Context

- Assignment: 1041; test-only coverage of unchanged folder expiry selection.
- Local identity: `9b3dac0c-1be6-43e9-91d7-604d0591e2fe`, initial sealed revision 1;
  owner-approved amendment admitted as revision 2 before the upload-fixture edit.
- Plan hash: `dbf90e062bf18870161fd136785157c04221341f175a7409c9835a987170fae7`.
- Unified contract: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`;
  self-satisfying pure test work, no material production change.
- Pre-implementation `gate:guard -- --tier test-standard`: ADMITTED.
- Baseline catalog inspected: valid, empty records; no ignored or owned failures.
- Target: parent revision `176ff5b43cfbb16150c230a7d7cb3cbff85cdd72` plus
  the test and this handoff; exact run target is retained in the gate evidence.
- Keep the existing isolated-schema pattern and scheduled suite. No new framework,
  workload, retention setting, production code or live purge is needed or changed.
- Separate read-only verification: not selected.

## Requirement map

| Label | Requirement and planned guard | Delivered assertion | Result / gaps |
|---|---|---|---|
| R1 | Strict retention boundary, identical for both accounts | `server/__tests__/routes.test.ts`, `folder expiry honors its exact retention boundary across accounts`: freeze `Date.now`, seed older/equal/newer/active rows for each owner, compare exact returned IDs and require only `older` for each owner. Adjacent controls differ by one millisecond around the existing 30-day cutoff. | Implemented; bound-tier execution recorded below. |
| R2 | Read-only selection in disposable PostgreSQL schema | Same case: full `SELECT *` snapshots before/after must be deeply equal. Real storage method uses real SQL via schema-scoped Drizzle select; bounded dedicated pools, clock/select restoration and owned-schema cleanup run on failures too. | Implemented; no live purge or shared timestamps touched. |
| R3 | Owner-approved upload-fixture expected-count correction | Existing production upload route case explicitly requires four setup intents, initializes its counter to four, then retains exact per-upload counts and invalid-upload no-side-effect assertions. | Revision 2 guard ADMITTED before correction; unchanged `test-standard` tier will rerun all required checks. |

The exact-ID oracle rejects inclusive equality, reversed comparison, active-row
selection, missing filtering and account-specific cutoffs. Full snapshots reject
deletion or mutation of any seeded persisted field. These are assertion-level
detection arguments, not claims of deliberately changing production behavior.

## Validation

Bound tier: `test-standard`, all eight steps in `docs/validation/manifest.json`,
300000 ms workload bound. `unit-tests` schedules `routes.test.ts`.

```sh
TASK_ID=9b3dac0c-1be6-43e9-91d7-604d0591e2fe \
TASK_PLAN_FILE=.local/tasks/9b3dac0c-1be6-43e9-91d7-604d0591e2fe.md \
npm run gate:run -- --tier test-standard
```

### Observed results

- Full required tier run `f771204c-e122-4612-8fb3-9b561f197a95`: **FAIL**,
  112352 ms. Target files hash
  `a93b672f704f5fed0a10f4ee16e709016919ff5ea873ab9eee23ddf6a62d015b`.
  Typecheck, storage lint, port-reference scan and storage-lint contract passed.
  Unit suite: 388 passed, 1 failed, 1 skipped. Fail-fast left
  clerk-release-contract, vite-hmr-tests and manifest-parity unexecuted.
- Guarded file diagnostic `2bd9cde0-3ec9-48f4-b97c-d7282c82640c`:
  222 passed, 1 failed. Its structured `.tests.json` records the exact
  folder-expiry case **passed/executed** and the upload test failed.
  The aggregate diagnostic reports `EVIDENCE_UNAVAILABLE` because its reporter
  cannot admit the whole file's evidence; the retained individual case outcome
  is an observation, not an accepted full-tier PASS.
- Guarded exact upload-case diagnostic
  `67270c0f-53ba-45c5-bf0b-be43c29ff384` reproduced the upload failure with the
  new expiry test skipped. A subsequent exact-case diagnostic used a temporary
  bounded local failure capture (run `d895048b-b746-4225-a4cd-76cf83c595fd`) and identified:
  `AssertionError: each stored direct photo gets an intent; 5 !== 1`.
  All temporary instrumentation was removed; the upload test and following
  source were compared byte-for-byte with parent HEAD and are unchanged.
- Root cause evidence: the existing upload fixture makes four successful
  direct uploads before its format loop, while `directUploadCount` remains zero.
  Its next successful upload produces five intents, but the counter expects one.
  This arithmetic mismatch persists without running the new expiry case;
  no production files, dependencies or shared timestamps were changed here.
  Classified pre-existing using `untouched-diff` evidence through `gate:classify`,
  not inferred from a passing retry. No baseline catalog waiver was added.
- After restoring all diagnostic instrumentation, exact expiry-case run
  `45a530dd-d001-48e2-8c8b-397384df5dea` again records the folder-expiry case
  **passed/executed**. Target files hash:
  `f7c5e9cd032f313cccf483615625e29654450605afea0377118956590b5063bf`.
  This diagnostic is **INCOMPLETE / EVIDENCE_UNAVAILABLE** overall, not a
  replacement for the failed full tier. Its reporter's cross-file imported-case
  evidence limitation is disclosed rather than treated as an accepted PASS.

R1 and R2 assertions are delivered and observed passing. Overall required
validation for revision 1 remains **FAIL**, not PASS; the existing upload-test repair and the
unreached checks were gaps. The owner subsequently approved “Fix the test fixture.”
The supported amendment preserved identity and tier, adding only R3's test-counter
correction; revision 2 was sealed and guarded before editing. This does not
retroactively turn revision 1 evidence into PASS. This results-only handoff update follows the measured target
and does not claim its final documentation bytes were part of the earlier run.

Two separate pure-test draft suggestions were published for session-expiry cutoff
coverage and folder-list owner/state/order isolation; neither defers current scope.
No signed-in UI or visual validation is claimed: preview capture found no server
on port 5000, and this test-only task did not start or alter application services.

## Approved amendment validation

Revision 2 retains pure-test self-satisfaction: no application behavior changed.
The counter uses a literal expectation of four successful setup uploads, not
the measured array length, so missing or extra setup intents still fail.
The existing loop then independently increments its expected count once per
successful direct upload; failed uploads must still leave counts unchanged.
Full bound-tier validation is rerun after the coherent test/documentation change.
Its observed outcome is retained in the current task's gate record.

### Final revision 2 outcome: PASS

- Run: `a1246c22-4b71-4300-838d-c1da46cdcad7`, revision 2, **PASS**.
- Plan hash: `5b37388209c9a7602151f04cfac38f75caee409a489e9c53a52be9284ac55bc3`.
- Tested target: HEAD `fc8f63ab1e419c91c5d1f6a2cfc536fc0c8088db` plus
  changes with files hash
  `6aa526babe739e0748927c1ce43cd0a3690780ccc2e2ae64861edab5ee2711e9`.
- All eight required steps passed; no steps were omitted or left unreached.
- Unit suite: **389 passed, zero failed, one skipped**, including the new
  folder-expiry case and corrected upload-intent fixture.
- Vite suite: nine passed, zero failed, one conditional recovery-only skip.
- Clerk release contracts: 88 plus nine passed, zero failures or skips.
- R1, R2 and R3 delivered and validated. No remaining current-scope gaps.
- `gate:merge-guard`: **READY**, 77 tasks/tombstones, 200 objects. The earlier
  60-second shell limit was not a gate defect; the subsequent bounded invocation
  completed without modifying gate machinery.

This final results-only update documents the completed run; it does not claim the
new results paragraph was present in the earlier measured documentation bytes.
Historical failed runs remain recorded and are not relabeled as passing.

## Merge reconciliation

The incoming folder-mutation tests and this task's expiry tests are both retained.
Incoming upload-fixture changes already increment the expected counter after each
successful setup upload. Preserve those increments, explicitly require four setup
uploads and four intents, then compare subsequent intents to the cumulative
counter alone. Adding a measured baseline again would double-count setup uploads.
This preserves the approved exact-count contract without changing production code.
The recorded revision 2 run above predates this merge reconciliation.
