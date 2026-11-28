# Duplicate migration ordering repair

## Scope and revision

Assigned repair: Fix Duplicate Migration Ordering. Execution admission:
`2115698f-9a2c-46c9-accd-da442d52e97b`, revision 1, plan hash
`95b1863fabd0e86426147b862d9896d15d2a2f43efb88ef84c373ea9ddefc604`.
FGU contract: `93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525`.
Regression Guard: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.

This is a material migration-configuration compatibility repair. The approved
scope remains current and proportionate: retain the existing validator and
workload, declare the existing order, and cover it in the owning suite.
Separate review was not selected. No database changes or deployment are included.
The baseline catalog was successfully inspected: schemaVersion 1, empty records.
No baselines are ignored. Gate preflight reported ADMITTED before implementation.

## Requirement map

| Requirement | Planned and delivered guard | Evidence / disposition |
| --- | --- | --- |
| R1: Real journal validates with both 0033 migrations in existing order | `scripts/__tests__/migration-contract.test.mjs`: tracked migrations acceptance asserts both ordered filenames and exact declaration; private journal negative control removes only that declaration and asserts the original duplicate-prefix error | Focused migration-contract step passed, including the negative control |
| R2: Missing/reversed declarations remain rejected | Same suite: disposable fixtures assert matching declaration passes and omitted/reversed declarations throw the duplicate-prefix error | Focused migration-contract step passed all three ordering cases |

## Validation

Bound tier: `test-heavy`, defined in `docs/validation/manifest.json`, including
`schema-check` and `migration-contract`; registered timeout 1020000 ms.
Invocation uses the admitted TASK_ID and TASK_PLAN_FILE with `npm run gate:run`.
Focused diagnostics do not establish tier PASS.

An initial attempt to diagnose `schema-check` alone was rejected before dispatch:
it is a lint step, not a registered test step eligible for diagnostics. No
standalone substitute was run; schema-check will execute in the full bound tier.

Focused diagnostic run `431128e9-f0ca-4721-af3f-388a0f3979bb` passed all 27 tests
(zero failures/skips/cancellations). The diagnostic correctly ended INCOMPLETE,
not tier PASS, with process exit 1 despite a passing step. Tested target:
HEAD `f9e88ae012a7303b986fcbc428fc0c2c1d8c22a7`, files hash
`159907f01b63fa37d1a263b07555ee2d3eba6556960c69c60f57be42097b2c64`.
Evidence is retained in the matching `.local/failure-gate-unified/runs/` journal
and the task's portable registry history.

## Full bound run and remaining failure

Run `7d2f1fed-d36a-4603-bfc4-b89769053774` finished **FAIL**, exit 1.
Target HEAD remained `f9e88ae012a7303b986fcbc428fc0c2c1d8c22a7`;
before/after files hash remained
`e015142be40c5d7c60af1b43ac8da8c4337e378274e6fc4c2a18c285f6c93f40`.
The supported journal and portable registry retain all results.

- startup-smoke, startup-smoke-boundaries and security-audit: PASS.
- schema-check: PASS, 37 journal-ordered SQL migrations and four explicit
  same-prefix groups.
- migration-contract: all 27 tests passed, zero skips/cancellations/failures.
- release-schema-contract: all 20 tests passed, including isolated PostgreSQL
  execution.
- workspace-skill-contract: 17 passed, one failed. The file-preservation assertion
  at `scripts/workspace-skill-sync.test.mjs:252` expected package scripts digest
  `e6e6ae4d60296699603b21931824012c4984a9c737cb9730ee1c0cc78d66eecb`
  but observed
  `ed4c4c4f4be51b6f61426cdb0615e342eec02aee51f57daf40ca333a7dd53ce5`.
- The runner stopped there. Typecheck, storage-lint, port-reference-scan,
  storage-lint-contract, unit-tests, both Vite HMR steps, serial-lock-tests,
  port-authority-tests, manifest-parity, nested-tier-regression, collision-smoke
  and browser-tests were not reached.

The supported exact-case workspace retry failed again (one executed/failed,
17 filtered). This retry is diagnostic evidence, not provenance.
Read-only comparison establishes that package.json, the asserting test,
the validation manifest and both ignore files are byte-identical to pre-task
HEAD. Computing the scripts digest directly from `git show HEAD:package.json`
produces the same mismatching `ed4c4c4f...` value; the old test contains the same
expected literal. Thus the deterministic mismatch predates this repair, not
merely an inference from untouched paths. No ignored baseline was added and the
failed tier is not converted to PASS.

The manifest's current byte hash also differs from the next hardcoded expected
hash in that assertion; that assertion was not reached, so this is an inspection
finding, not another executed failure. Reconciliation must establish authorized
script/workload changes, not blindly replace hashes.

All journal entries and prior same-prefix groups compare equal to pre-task HEAD;
no migration SQL or validator code changed. R1 and R2 guards are delivered and
passed in the full tier, but overall validation remains FAIL. Repairing the
workspace preservation contract is outside the approved migration-only scope.
Task completion was not claimed pending direction on that separate failure.
Separate review remains not selected; nothing was deployed.

## Owner-authorized preservation repair

The owner authorized “Repair and rerun validation.” Supported amendment retained
the same task identity and tier, sealing revision 2 with plan hash
`ddf8e0c2e65547f4c10335ce4eb708a543e88a462fc71f60d45afed835b75293`.
The revision-2 guard returned ADMITTED before this additional repair.
Earlier migration work is retained; prior failed/incomplete records are unchanged.

R3 covers the separate stale preservation expectation. Inspection of merged
commit `f0676891` establishes its exact delta: two package test aliases plus the
migration-contract step and corrected release-schema-contract command. Hashing
its parent's scripts and manifest reproduces both old expected digests exactly.
No unrelated delta is accepted. The test now reconciles those two digests and
explicitly asserts both aliases and steps; original ignore hashes, heavy
priority, timeout and workspace step assertions remain intact.
Package scripts, manifest, ignore files and workloads themselves are unchanged.
This is test-only repair within the mixed material task, not a validator change.
Focused workspace diagnostic `c398b3ae-4c9f-493e-84d3-10bde569c7cf` passed
all 18 tests with zero failures/skips/cancellations. As a filtered diagnostic it
correctly ended INCOMPLETE, not tier PASS. Full heavy validation is pending.

## Revision-2 full rerun: preservation repaired, dependency fetch blocked

Full bound run `f2f534dd-a5bc-454c-a7fd-bd64d463fbf5` finished **FAIL**,
exit 1, with cleanup confirmed. Revision 2, unchanged workload hash
`d9b654774ecfcc51e5478756da4a6687b7b7be684718a3b8b77f006fcec8642a`.
Tested HEAD `4fb99eff203239dedcf4cb329e26e56850090e30`, identical before/after
files hash `2d3d3ac50e94c4c2882d9bdeaa362f7a685db8a4401b32cd0d435209d16d041f`.
The prior migration-only work had been checkpointed before this continuation;
revision-1 records remain attached to their original tested HEAD and revision.

Passed steps: startup-smoke, startup-smoke-boundaries, security-audit,
schema-check (37 migrations; four explicit duplicate-prefix groups),
migration-contract (27 tests), release-schema-contract (20 tests),
workspace-skill-contract (18 tests), typecheck, storage-lint,
port-reference-scan and storage-lint-contract.
R1, R2 and R3 have passed execution evidence under revision 2.

Unit-tests stopped the tier: 422 tests, 419 passed, two failed, one skipped.
The existing skip was not introduced or changed by this repair.
Not reached: both Vite HMR steps, serial-lock-tests, port-authority-tests,
manifest-parity, nested-tier-regression, collision-smoke and browser-tests.
The unit-only diagnostic `6b59682c-0113-4cca-92b3-4b4993a800ee` reproduced
the same aggregate counts. Its retained excerpt omitted earlier failure details;
narrower supported selectors established the following actual failures:

- `06d0cbd5-2828-4422-85df-e742568b6e6c`, tooling file: 26 passed, one failed,
  no skips. Failed case: `portable locked installs retain fixed Zod and compatible adapters`.
- `4b5dba38-6022-4e8b-a633-a823ea43ea55`, exact media case:
  `portable locked install resolves only patched Multer copies`; one failed,
  19 deliberately filtered in this diagnostic (not full-tier skips).

Both clean-install attempts produced npm **E403** fetching `vite-7.3.7.tgz`,
with `Blocked by Security Policy`. The npm logs identify the respective private
`zod-locked-install` and `multer-locked-install` fixture directories as cwd:
`2026-11-27T23_29_21_872Z-debug-0.log` and
`2026-11-27T23_31_38_040Z-debug-0.log`. These logs are diagnostic environment
evidence, not a claim about an advisory or pre-task provenance.
No registry bypass, dependency update, baseline ignore or skip was applied.
Installed-tree security-audit passed; that does not establish clean-install
availability.

The requested preservation repair is delivered. Overall required validation
remains FAIL; completion is blocked on clean-install dependency availability.
The active **Repair Dependency Audit Findings** task already covers Vite and
disposable clean installs. Do not overlap its dependency edits here.
After its repair is merged or package access is restored, rerun the full bound
tier against the resulting target. Nothing was published or deployed.

## Post-dependency-merge reruns

After the dependency repair merged, HEAD `d38757ae` contains the 0033 order,
R1–R3 tests and Vite 7.3.8. The guard returned ADMITTED for revision 2.

- Run `329b2652-d9dd-4fef-bddd-856302a661db`: **INCOMPLETE**. Steps through
  storage-lint-contract passed; unit-tests had two failing Mockup Sandbox tests.
  Diagnostic `b88a2a1f-9f36-4ee0-b77b-209e4225169c` found that Mockup Sandbox still
  had Vite 7.3.7 installed while its lockfile required 7.3.8. A lockfile-exact
  `npm ci` in that folder fixed this without changing tracked files. Diagnostic
  `ca6e7387-4ec5-4e7e-bf7c-03d147ca81ad` passed all 20 media clean-install tests,
  so the earlier E403 no longer reproduces. The host also changed `exposeLocalhost`
  in `.replit` during the run, which changed the tested files.
- Run `37a02131-40b6-442c-aab2-d5440f0ba268`: **INCOMPLETE**, cleanup confirmed.
  Every step through collision-smoke passed, including unit-tests,
  both Vite HMR steps, manifest-parity and nested-tier-regression. Browser-tests
  hit the 1020000 ms tier budget at 124 of 210 tests. The host-managed
  `.replit` exposure flag changed again during the run.
- One browser failure was observed and reproduced by exact-file diagnostic
  `5443849d-8671-4cda-ad99-ab19f3da783b` (FAIL, 1/1).
  `tests/multi-user-photo-concurrency.spec.ts:401` expected two direct-upload request
  bodies but received three. The page showed "Session ownership changed" and was
  reconnecting.
  [SELF-CLASSIFIED PRE-EXISTING] multi-user-photo-concurrency › two collaborators
  overlap Mobile Flow uploads — evidence: this task changes only the migration
  journal declaration and migration/workspace contract tests. It does not change
  upload, session or realtime code, or that spec. This is an inference from the
  diff, not a baseline record.

Overall state: **INCOMPLETE**. No bound tier PASS was established, and completion
is not claimed. No baseline, skip, budget or tier change was made. Nothing was
published or deployed.

## Owner-directed administrative closure

The owner selected option 3: “I choose option 3, because I am changing the
upload rates in a different task”.

Completion mode: `owner_direction`. This is **administrative closure**, not a
successful test run. The migration-ordering and preservation repairs were
delivered and their checks passed; the required full tier remains **INCOMPLETE**
for the reasons recorded above. Upload-rate changes remain in the separate task.
No further validation, upload changes, baseline changes or deployment are
included in this closure.
