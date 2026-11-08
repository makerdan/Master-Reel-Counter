# Bounded registry storage maintenance

## Scope and result

This was owner-directed Failure Gate Unified maintenance, performed outside
ordinary task admission. No gate task ID was minted, bound, amended, cancelled,
or resealed for this work. No application data, tier policy, baseline, or
deployment was changed.

The active registry now uses partitioned v2 storage. The exact former v1 source
remains at `docs/validation/unified-registry.json.v1.json`; the active
`docs/validation/unified-registry.json` is a 242-byte descriptor. The archived
source is **49,133,017 bytes**, SHA-256
`e8aae85678fa139144d33d7a1bcafcf749d0f8d3230b381c27736afa55612f53`.

Migration retained **61 task identities, 61 permanent tombstones, and 637
historical events** (59 currently sealed and 2 cancelled/closed). Historical
event digests, plans, evidence, bindings, and seals remain logically unchanged.
No prior event was converted to the new object-reference format. Consequently
the migrated v2 object store currently has zero objects; new-format events store
specifications, plans, and run evidence once as immutable SHA-256-addressed
objects. There is no retention pruning or total disk-usage cap.

## Requirement-to-delivery evidence

| Requirement | Delivery | Maintenance evidence |
| --- | --- | --- |
| Preserve exact v1 history and interpretation | Fingerprinted v1 archive, v2 task histories, tombstone identities, and original event digests | Migration reported 61 tasks/61 tombstones; archive bytes and SHA-256 match the source; global validation counted 637 events; `gate:merge-guard` compared the migrated history with committed v1 |
| Bound routine storage access | Two-hex-prefix buckets; direct task-history and claim-index reads; global iteration visits one task at a time | Fixture corrupts an unrelated task history, then proves new-task provisioning and amendment of a different task remain task-scoped; a subsequent global validation rejects the corruption |
| Store new plans and evidence by content digest | New event wire format references immutable plan/specification/run-evidence objects | Fixture validates object hashes, proves repeated specification content shares one object, and checks run evidence is referenced rather than embedded |
| Fail closed on interrupted or corrupt migration | Staging is fingerprinted and verified before active-descriptor switch; v1 remains authoritative until the switch; incomplete staging blocks writes | Fixtures inject a pre-switch interruption and retry successfully; a corrupt v1 event cannot activate v2 or change the active v1 bytes |
| Preserve merge protection | Global check streams shards and checks staged state plus both merge parents; it accepts compatible independent task-ID unions | Fixtures reject changed event chains, missing tombstones, changed objects, and staged task deletion; a two-parent branch merge with independent identities is accepted |

`npm run gate:migrate-storage` runs the owner-directed migration under the
existing writer lock. Do not remove staging files manually. `npm run
gate:merge-guard` runs the global preservation check; its READY result is a
maintenance result, not a task-tier PASS.

## Observed maintenance checks

1. `timeout --signal=TERM --kill-after=5s 180s npm run gate:migrate-storage`
   - Exit 0; `MIGRATED`, 61 tasks and 61 tombstones; source fingerprint recorded
     above. The command explicitly reports that this is not a task-tier PASS.
2. `timeout --signal=TERM --kill-after=5s 180s npm run gate:merge-guard`
   - Exit 0; `READY`; 61 tasks, 61 tombstones, 0 v2 objects. This compared
     current v2 histories with the committed v1 parent.
3. `node --input-type=module ... validateV2Store(...)`
   - Exit 0; 61 tasks, 61 tombstones, 637 events, 0 objects; descriptor is 242
     bytes and archived-source fingerprint matches.
4. `timeout --signal=TERM --kill-after=5s 180s node --test scripts/__tests__/unified-gate.test.mjs scripts/__tests__/unified-gate-retry.test.mjs scripts/__tests__/unified-gate-summaries.test.mjs`
   - Exit 0; 66 passed, 0 failed, 0 skipped, 0 cancelled (27.8 seconds).
   - The suite includes intentionally simulated PASS/FAIL/INCOMPLETE/BLOCKED
     results in disposable fixtures. Those are test evidence, not live task
     results or ordinary-tier validation.
5. `npm run gate:status`
   - Original observation: exit 2; top-level `BLOCKED` because 33 historical tasks were missing local
     `.local/tasks/<id>.md` plan files. It reported `CHECKS_AVAILABLE`, 61
     tasks, zero baseline entries, and zero warnings. This is an observed
     limitation; its provenance was not established and it was not treated as
     pre-existing or ignored.
6. Focused migration, recovery, corruption, bounded-access, object-integrity,
   staged-deletion, and two-parent merge fixtures passed. `git diff --check`
   was clean at the time of the final maintenance run.

Earlier implementation-time focused runs exposed defects in the staged-tree
reader and fixture assertions. Those were fixed; no failed check was waived or
classified as pre-existing. No normal validation tier was run or claimed.

## Subsequent owner-requested local plan restoration

At the owner's request, the 33 missing local plans were restored through the
supported `restorePlan` operation under the gate's writer lock. Each plan was
copied from its existing sealed registry contents, and its required stub file
was restored from the recorded identity, revision, and assertions. Existing stub
files were checked for conflicting contents before restoration.

All 33 restored plans matched their stored bytes and plan hashes, all 33 stub
files matched their recorded declarations, and all 33 guards succeeded. Each
affected task's logical history was compared before and after restoration and
remained unchanged. No identity, binding, seal, event, or run result was changed.
The environment-local files remain ignored rather than bulk-committed.

After restoration, the bounded `node scripts/unified-gate.mjs status` command
exited 0 with `CHECKS_AVAILABLE`, no historical blockers, 61 tasks, and zero
baseline entries. The bounded `npm run gate:merge-guard` check also exited 0
with `READY`, 61 identities, and 61 tombstones. No task workload was executed;
these results establish local plan restoration and gate checks, not a new
ordinary-tier PASS or authorization to resume historical tasks.

## Limits

- Restored plan files are environment-local. This does not establish their
  availability in other isolated workers or after an unobserved host restore.
- The archived v1 source is retained exactly, but the migration does not cap
  total historical disk usage or prune old data.
- Global status and merge checks perform a streaming full integrity pass.
  Routine task operations do not scan unrelated task histories.
