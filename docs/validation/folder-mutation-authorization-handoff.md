# Cross-account folder mutation guards

## Context

- Assigned task: #1040; test-only scope, no production authorization changes.
- Local plan: `ff797216-ffd0-4123-aeba-56feff9497bb`, sealed revision 2.
- Plan hash: `467fbf18116b3bbc719e3a22d67c464c00d5c429ac6abb82ad311f927f1f10aa`.
- Unified contract: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: self-satisfying, non-material pure tests for unchanged authorization.
- Preflight: `gate:guard -- --tier test-standard` returned `ADMITTED` before implementation, including revision 2 before the upload-counter repair.
- Amendment: user explicitly chose “Fix the counter (recommended)”. The supported amendment preserved the local identity and `test-standard` binding, adding only upload fixture accounting. No production code changes.
- Baseline catalog inspected: empty; no ignored failures.
- Separate read-only verification: not selected.

## Requirement map

All cases live in `server/__tests__/routes.test.ts` under
`cross-account folder mutations — production HTTP and PostgreSQL`.
They mount production routes with the existing authenticated fixture and use real
storage against its disposable PostgreSQL schema, not simulated authorization.

| Label | Requirement | Actual guard and detecting assertion | Disposition |
| --- | --- | --- | --- |
| R1 | Foreign PATCH, trash, restore and permanent-delete cannot mutate inventory | Eight cases cover active and trashed foreign targets. Assert 404 and exact `Folder not found` body, zero calls across all four folder mutation methods, and full unchanged folder/session snapshots for both accounts, including nested children and relink metadata. | Implemented; required tier result recorded in local gate evidence. |
| R2 | Owned folder cannot move under a foreign parent | PATCH also attempts rename/sort changes; assert 403 and exact parent-access denial, zero mutation calls and unchanged database snapshots. | Implemented; required tier result recorded in local gate evidence. |
| R3 | Positive control proves authorization denials are not an unreachable handler | Owned PATCH returns 200, invokes real storage once with the intended ID/patch, and persists rename, ordering and unparenting. Full snapshots prove no other folder or session changes. | Implemented; required tier result recorded in local gate evidence. |
| R4 | Upload fixture counts all successful direct uploads, not only the later format loop | Increment the expected counter after each of four earlier successful HTTP responses; assert the exact intent count before the format loop and retain its exact per-upload equality. No expectations derive from actual intent counts. | User-approved test-only repair; required tier result recorded in local gate evidence. |

The spies call through rather than replacing writes with no-ops. Removing an
ownership guard would therefore violate the HTTP denial, mutation-count and/or
persisted-state assertions. No unsafe behavior was introduced into production.

## Validation and tested target

Bound tier: `test-standard`, defined by `docs/validation/manifest.json`.
Its `unit-tests` step explicitly schedules `server/__tests__/routes.test.ts`;
the full tier also checks TypeScript, storage lint/contracts, port references,
Clerk release contracts, live Vite HMR and manifest parity (300000 ms bound).

Invocation:

```sh
TASK_ID=ff797216-ffd0-4123-aeba-56feff9497bb \
TASK_PLAN_FILE=.local/tasks/ff797216-ffd0-4123-aeba-56feff9497bb.md \
npm run gate:run -- --tier test-standard
```

Implementation base: `176ff5b43cfbb16150c230a7d7cb3cbff85cdd72`.
Delivered diff: the new test block, user-approved upload counter repair and this handoff, plus automatically generated
admission/run records. The append-only local gate history records the tested
content fingerprint, sealed revision, exact workload and observed results.
No UI changes or browser assertions are part of this task.

## Original validation failure (revision 1)

The original full bound run failed:
`1478ed18-3a03-4ef7-806a-6d65d77f4bf3` passed typecheck, storage lint, port
references and storage-lint contracts, then failed `unit-tests` (398 passed,
one failed, one skipped). Clerk release contracts, HMR and manifest parity
were not reached.

The route-file diagnostic `122ad5dd-124a-4c0a-8a0a-fdafc851af28` produced a
complete native reporter artifact with all ten new folder cases marked
`passed` and `executed: true`. Its overall diagnostic status was
`EVIDENCE_UNAVAILABLE` because imported cases have different declaring-file
paths; this is not reported as a successful guarded diagnostic or full tier.
The sole failed native case was
`production upload routes validate image content before all persistence and replacement effects`.

A guarded exact-case diagnostic with temporary bounded assertion capture
identified `each stored direct photo gets an intent`: actual 5, expected 1.
The existing fixture successfully uploads four direct images before its
counted loop, but initializes `directUploadCount` to zero. That fixture and all
production files were unchanged by this task; it executes before the new
folder test, and the exact-case retry filtered the folder test out. This is
strong evidence of an existing fixture bookkeeping defect, not a folder
authorization failure. Temporary instrumentation was removed.

No failure was waived and no baseline or production code was changed.
The user subsequently authorized repairing the unrelated upload fixture's counter.
Revision 2 was sealed and admitted before that repair. A new full
`test-standard` run against revision 2 is required; its append-only run record
is the authoritative observed result for the delivered target. Historical failures
above remain historical evidence, not a claim about the revised target.
No independent review was selected; no browser UI was verified (the preview
server was not running, and this task has no UI changes).
