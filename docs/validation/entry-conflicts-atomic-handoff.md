# Atomic entry conflicts delivery

## Scope and admission

Native task 1372, local execution identity `487f591d-d9c1-4581-9a70-9abcf8b34334`,
sealed revision 1, plan SHA-256
`a32ad3af5b07cafbf22f36c6017d59f9a4055d379329cfacc81eb79e25c31fb5`.
The stable retry claim reconciled accessible admission before writes.
Execution occurred in the assigned task checkout, not production.
Pre-implementation `gate:guard -- --tier test-standard` returned ADMITTED.

Governing Unified full-package pin:
`adf23227add37a8fe513f7907baacfbe63cc9c5cf1eb1bed1b6aaa27401657b5`.
Regression Guard full-package pin:
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
Classification: material data-integrity/concurrency repair; normal guard.
Separate read-only verification: not selected.
No scope or tier amendment was needed. Retain the existing transaction, shared
encoding lock, optional revision contract, downstream location behavior and undo UX;
do not add a coordination framework.

## Requirement map

| Requirement | Planned protection | Actual delivery | Evidence / disposition |
|---|---|---|---|
| R1 | Same-revision overlapping PATCH requests permit exactly one winner; rejected contender never changes linked state | `server/routes.ts` locks and rereads the entry inside its existing transaction, compares revision before any writes, then writes entry and pin metadata together. `server/__tests__/routes.test.ts` registers `entry-conflict-cases.ts`: two actual authenticated route requests wait at PostgreSQL locks; asserts one 200/one existing 409, winner entry/pin values, only winner parent/detail/sibling location calls and activity, stale undo snapshots unchanged, and a subsequent edit using the winner token succeeds. | Implemented; bound workload result recorded below after execution. |
| R2 | Deletion while waiting is controlled; normal partial, encrypted and unversioned edits remain supported; rapid edits cannot reuse a revision | Locked reread returns missing before row dereference or pin/location writes. Tests delete on the blocking database connection, for conditional and unversioned requests, asserting 404 and unchanged post-deletion dependent rows. Encrypted partial-edit test freezes `Date.now`, checks four strictly advancing millisecond tokens, replay rejection, ciphertext persistence/plaintext response, omitted-field preservation and null/zero unversioned compatibility. | Implemented; bound workload result recorded below after execution. |

The fixture reuses the existing production route registration/auth harness and
disposable PostgreSQL schema. Contention barriers observe real waiting SQL via
`pg_locks`, with five-second polling deadlines, twelve-second
HTTP aborts, rollback/release in finally, and schema cleanup. No shared application
rows, auth bypass in application code, production requests or migrations.

Detection assessment: the old implementation's unconditional UPDATE also waits
on these locks, but both overlapping requests then return 200 and perform linked
writes, violating R1. A deleted row formerly reached `row.reelCount` and failed
instead of returning 404, violating R2. A clock fixed at the old revision formerly
reissued the same token, violating the strict revision assertions. This assessment
does not claim an old-code runtime reproduction.

## Validation contract and results

Bound command: `test-standard`, from `docs/validation/manifest.json`, including
typecheck, storage lint/contracts, port references, `unit-tests` (the owning route
suite), managed Clerk release contract, Vite HMR and manifest parity.
No ignored baseline applies; the catalog's mobile browser settings-restoration
watch is not ignored and is outside this tier.

Supported dispatch:

```sh
TASK_ID=487f591d-d9c1-4581-9a70-9abcf8b34334 \
TASK_PLAN_FILE=.local/tasks/487f591d-d9c1-4581-9a70-9abcf8b34334.md \
npm run gate:run -- --tier test-standard
```

The gate registry retains the exact tested target fingerprint, plan/workload
hashes, actual commands, outcomes and run records. Execution results are not
claimed by this pre-run handoff. Final observations are appended after completion;
documentation-only updates do not change tested executable behavior.

## Initial validation and fixture correction

The first bound run `e2d5a58b-3762-4ff9-9496-394276ca4cba` failed at
`unit-tests`: 484 cases, 481 passed, 1 failed, 2 skipped. Typecheck, both storage
checks and port references passed; the three later steps were not reached.
No failure was ignored or classified as pre-existing.

Guarded route-file diagnosis `e750bbd8-f636-4163-84e9-e06fc0b6bd06` executed the
three new cases: encrypted partial/revision case passed; both contention cases
failed. Its aggregate diagnostic was EVIDENCE_UNAVAILABLE because imported case
modules have a different declaring filename from the selected entry file.
Temporary bounded test-owned error capture in a second guarded diagnosis
(`43fd444f-d6ac-4081-a520-d32e83922730`)
identified both failures as the waiter-observation assertion, not HTTP outcomes.
The barrier had polled transaction-cached `pg_stat_activity`; it now counts live
ungranted `pg_locks` for backends holding the isolated entries relation. Temporary
error capture was removed. Mocks are explicitly restored before fixture disposal.
This is a fixture repair, not a flaky/pre-existing failure exemption.

The corrected fixture and original repair passed the complete bound workload in
run `cd09d727-116d-4938-a9ce-fd4fc1e14075`, target files hash
`c945395e3488bc2776f286aaecf14157623d5e4bb5cb591a6725a93764246092`.
All eight steps passed; unit-tests: 484 cases, 482 passed, 2 existing skips.
The read-only history-preservation check initially exceeded its 60-second
inspection limit, then completed successfully under a bounded background run:
123 task identities/tombstones and 1,184 objects preserved. No reset or cleanup.

### Returned-token edge case found during requirement check

R2 also requires the returned winner token to match the final persisted entry.
A parent pin and detail pin can reference the same entry. Existing downstream
location sync would then update that entry again, replacing its just-returned
revision. Skip this redundant self-update, consistent with the parent-photo
sibling filter. The R1 case now includes both linked pins, deliberately orders
actual queried pins parent-first to select this branch, checks both pins' metadata,
requires the returned token to match persisted data, and uses it for the next edit.
Other sibling/detail location propagation remains intact. This falls within the
admitted returned-revision requirement, not a scope/tier amendment. A fresh full
bound run is required after this executable/test change; the earlier PASS is not
claimed as final delivery evidence.

## Final delivery — PASS

Final unfiltered bound run: `4d2ee903-686f-4a4d-a723-4c36be3120d0`,
2026-12-04 04:28:38–04:32:14 UTC. Sealed plan revision 1 and the bound
`test-standard` workload remained unchanged. Tested base HEAD:
`d3b1227e887211ead0e3d965b2bc4a35cd854c88`; exact dirty target files hash:
`129ee65cd5ce54bf003fb2da73501db31ce53b5312059c5f8a7ed619a1e9a824`.
The before/after target fingerprints matched and process cleanup was confirmed.
The tracked task registry stores the immutable run evidence and all earlier
unsuccessful attempts; local JSONL is at
`.local/failure-gate-unified/runs/4d2ee903-686f-4a4d-a723-4c36be3120d0.jsonl`.

| Bound step | Observed result |
|---|---|
| typecheck | PASS |
| storage-lint | PASS |
| port-reference-scan | PASS |
| storage-lint-contract | PASS, 16 cases |
| unit-tests | PASS, 484 cases: 482 passed, 2 suite-reported skips, 0 failures |
| clerk-release-contract | PASS, 91 + 9 cases |
| vite-hmr-tests | PASS, 9 passed, 1 suite-reported skip |
| manifest-parity | PASS |

R1 and R2 are delivered. All three new, unconditional route/database cases ran
within the full unit workload; none were skipped. Coverage includes concurrent
conditional requests, stale undo payloads, main/shared-detail pin metadata,
winner-only parent/detail/sibling location propagation and activity, returned
revision validity with a shared detail pin, deletion while waiting (conditional
and optional-token requests), encryption, partial omitted fields, null/zero and
rapid revision/replay behavior. No ignored failures, baseline changes or deferrals.

The development workflow restarted cleanly after the final code change. A public
landing-page screenshot loaded successfully; authenticated UI interaction was
not exercised, as this task's selected coverage is the real API/PostgreSQL
boundary. No production operation or deployment was performed.

Separate out-of-scope proposals were published once: conditional entry deletion
and conditional pin edit/flag atomicity. Those are source-traced findings, not
claimed runtime reproductions, and neither was implemented here.

Only this delivery record was updated after the final run; executable application
code, test code, configuration, dependencies and sealed plan remain the tested
versions. Separate read-only verification remains not selected.
