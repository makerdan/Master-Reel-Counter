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
Task completion is not claimed pending direction on that separate failure.
Separate review remains not selected; nothing was deployed.
