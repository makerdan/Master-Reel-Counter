# Concurrent capability edits delivery

## Scope and admission

- Assigned task: 979. Unchanged supplied scope: atomic partial permission saves,
  validation, Admin immutability, deny-by-default normalization and notifications.
  No client, schema or role-promotion feature changes.
- Local identity: `dede9b5a-fa33-4b62-9975-a9b3ffc36ac3`, sealed revision 1.
- Plan SHA-256: `ab4c4e9a2d02f18ca0a8cc40c26e2dfa9709b5a6b99ed169c66ff6f79323c8d7`.
- Unified contract: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: material authorization integrity/concurrency; normal guard.
- Pre-implementation `gate:guard -- --tier test-standard`: ADMITTED, revision 1.
  No amendments. Baseline catalog was valid and empty.
- Retain the existing transaction and mounted HTTP test mechanisms; row-level
  locking needs no new synchronization infrastructure.
- Separate read-only verification: not selected.

## Requirement map

| Label | Required outcome and planned guard | Actual delivery | Evidence / gaps |
| --- | --- | --- | --- |
| R1 | Concurrent disjoint API patches preserve both edits in PostgreSQL, including reductions | Row-locked merge in `AuthStorage.setUserCapabilities`; route passes only the partial body. Mounted HTTP case `capability R1 disjoint concurrent HTTP edits compose from identical stale snapshots` forces matching target snapshots through a bounded read barrier before either request may save. It asserts two HTTP 200s, both persisted edits, the composed response and two notifications. | See bound run evidence below for the delivered source snapshot and final outcome. |
| R2 | Unauthorized, malformed and Admin-target edits leave persisted rows unchanged; malformed saved values deny by default; reductions notify | The three `capability R2` cases assert exact HTTP denials, unchanged persisted rows and no events; normalize malformed JSONB to known strict booleans; assert reduction event; recheck targets becoming Admin or disappearing between route read and write. | See bound run evidence below for the delivered source snapshot and final outcome. |

## Validation target

Base revision: `f22abae637e95f218f3e16e76684c6d05cad13fe` plus the task's
source/test diff. The bound runner records the exact content-based target and
workload hash in its retained run record.

Assigned tier: `test-standard`; `docs/validation/manifest.json` includes
`typecheck` and `unit-tests` (including `server/__tests__/routes.test.ts`).
Required invocation:

```sh
TASK_ID=dede9b5a-fa33-4b62-9975-a9b3ffc36ac3 \
TASK_PLAN_FILE=.local/tasks/dede9b5a-fa33-4b62-9975-a9b3ffc36ac3.md \
npm run gate:run -- --tier test-standard
```

The registered total execution bound is 300000ms. Database fixtures use disposable
schemas, real PostgreSQL transactions and real mounted API handlers. The
test identity adapter does not exercise the external Clerk service.

The development workflow was restarted after the source changes and served the
public landing page normally. Screenshot inspection covered only that signed-out
page; the signed-in Admin UI was not visually verified. No UI was changed.

## Evidence and guard sensitivity

- Initial full run `c4468470-c352-4b36-9751-38658d53871c`: FAIL in the new R1
  response assertion (the nested case and its parent failed). The assertion
  compared JSON strings, incorrectly treating PostgreSQL JSONB key ordering as
  significant. Changed it to compare each known permission's boolean value.
  No application behavior was changed to make this assertion pass.
- Supported isolated retry `26b6ebd2-baed-4a5b-9849-ed08f5819d02` reproduced the
  R1 failure before that test correction. The runner recorded
  `EVIDENCE_UNAVAILABLE` for aggregate diagnostic admission, although its native
  report recorded the executed failing leaf and passing R2 leaves. This is
  diagnostic evidence only, not a passing check or pre-existing provenance.
- The R1 barrier would reject the original route/storage behavior: both route
  snapshots are identical, each full-object save contains only its own edit,
  and whichever replaces the row last necessarily erases the other edit.
  No unsafe implementation was reintroduced into shared resources.
- Final bound-tier observations are retained under this local identity in
  `docs/validation/unified-registry-v2/tasks/de/dede9b5a-fa33-4b62-9975-a9b3ffc36ac3/`.
  The latest complete full-tier run, its target hash and per-step observations
  are the authoritative outcome, not the earlier failed/filtered runs.
- To avoid a self-referential tested fingerprint, final results are reported in
  the activity entry and task completion response rather than rewriting this
  document during validation.
