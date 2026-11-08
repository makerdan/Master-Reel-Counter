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

## Deterministic scale regression

The test `scaled partitioned registries bound memory and preserve both parents
and staged history` in `scripts/__tests__/unified-gate.test.mjs` exercises the
unchanged production reader and merge guard. Its generator and isolated probe
live in `scripts/__tests__/fixtures/registry-scale.mjs`. This is test-only,
owner-directed gate maintenance, outside ordinary task admission: no live
identities, seals, baselines, bindings, tier workloads, or application code
are changed. The existing streamed implementation is retained; no additional
registry service or validation framework is introduced.

### Dataset and resource contract

- Generate **320 deterministic UUID-shaped fixture identities**, spread over
  all **256 two-hex-prefix task shards**, with matching permanent tombstones.
- Generate **32 events per ordinary task and 256 events for the selected task**:
  **10,464 valid chained events** in total. The first event reserves the
  identity; subsequent events are valid sealed amendments.
- Share **256 content-addressed 16 KiB specification objects** and one
  **8 KiB plan object** across histories. Two additional branch-specific,
  unreferenced objects test preservation even when no event references them.
  The merged store contains **259 immutable objects**. Fully hydrating all
  events would contain over **245 MiB of specification/plan string data**
  alone, excluding JSON/object overhead.
- Start a **fresh Node process per probe** with
  `--max-old-space-size=64`. Require its self peak RSS, measured through
  `process.resourceUsage().maxRSS` (Linux KiB), to remain below **192 MiB**.
  The old-space option limits V8 old space, not total heap or RSS. RSS includes
  the probe's module loading and temporary allocations; it excludes fixture
  generation, the test coordinator, and Git/tar subprocesses. This is a
  reproducible finite-dataset ceiling, not a proof of constant memory for
  arbitrarily long individual histories: one task's history is still hydrated.
- Bound each probe to **90 seconds**, force-killing that probe on expiry.
  Git fixture commands have **30-second** limits; the test declares an overall
  **180-second** budget. Use the outer command below as the hard wall-clock
  bound, including synchronous fixture generation and cleanup. Node's test
  timer cannot interrupt a synchronous filesystem call.
- Large recursive `git ls-tree` listings must send stdout to a file descriptor,
  not an in-memory pipe. The probe instruments this boundary, so a buffered
  path-list regression fails even if this dataset happens to fit in memory.
  This is narrower than a bound on every possible filesystem API.
- The selected task read must return exactly its 256-event history, perform
  fewer than `4 * 256 + 10` store-file reads, and never read an unrelated
  history or tombstone. Its observed read count is **771**.

All generated stores, Git objects, staged trees, and extracted parent archives
live inside the suite's disposable temporary repository and are removed by its
cleanup hook. Only generator/probe source is committed; no generated registry
fixtures are added to this project's history. The external timeout may interrupt
test cleanup; any leftover fixture directory is temporary, not live registry data.

### Requirement-to-delivery handoff

**Regression Guard classification:** self-satisfying pure test/guard work.
The entire implementation is the scale fixture, its assertions, and this
handoff; no material production behavior changes are included. Governing
sources are the currently pinned canonical Failure Gate and Regression Guard
packages identified in `docs/validation/unified-pin.json` and
`docs/validation/regression-guard-pin.json`. Separate read-only verification was
not selected. These are maintenance checks, not an ordinary task-tier PASS.

| Requirement | Detecting assertion |
| --- | --- |
| Bound task-scoped access as unrelated histories grow | Fresh capped process returns only the selected task; store-read instrumentation rejects unrelated task/identity reads and excessive reads; peak RSS stays below 192 MiB |
| Bound global merge checks and path lists | Both working-tree and exact staged-tree union checks return 320 tasks, 320 tombstones, and 259 objects under the same ceiling; recursive Git listings must stream |
| Preserve both parents at scale | Real divergent branches contribute 160 identities each; valid union succeeds; deleting a whole identity and its tombstone from either side is rejected as `task ID disappeared` |
| Use staged rather than working-tree bytes | Remove a task history only from the index while its working files remain intact; staged guard rejects the catalog mismatch |
| Preserve all immutable objects | Remove the right parent's unreferenced object only from the index; staged guard rejects `immutable object disappeared`; stage corrupt bytes while restoring valid working bytes and require `immutable object hash mismatch` |

### Bounded reproduction and observations

Focused scale check:

```sh
timeout --signal=TERM --kill-after=5s 200s \
  node --test --test-name-pattern='scaled partitioned' \
  scripts/__tests__/unified-gate.test.mjs
```

Observed exit 0: one scale test passed, 42 nonmatching cases skipped, in
136.6 seconds. Fresh-process peak RSS was **71.9 MiB** for the selected task
read, **125.0 MiB** for the working-tree union, and **123.3 MiB** for the
staged union. All five preservation-failure probes rejected their intended
mutations; the largest observed peak across all eight probes was **125.6 MiB**.
An initial instrumentation attempt also intercepted Node's recursive directory
cleanup rather than registry reads; that overbroad assertion was removed.
No production change or failed check was waived.

Full related maintenance suite (including the scale check):

```sh
timeout --signal=TERM --kill-after=5s 240s \
  node --test scripts/__tests__/unified-gate.test.mjs \
  scripts/__tests__/unified-gate-retry.test.mjs \
  scripts/__tests__/unified-gate-summaries.test.mjs
```

The full-suite command is intentionally given a larger outer budget than the
historical 180-second command above; the new scale test includes multiple real
Git archive/integrity passes. This does not change any registered tier budget.

Observed full-suite result: **exit 0, 67 passed, 0 failed, 0 skipped**, in
**180.1 seconds**. The scale case took 148.4 seconds. In that run the task read
peaked at **72.0 MiB**, the working-tree union at **176.3 MiB**, and the staged
union at **123.3 MiB**; every probe remained below 192 MiB. RSS varies between
fresh processes, so the ceiling is asserted rather than inferred from a single
representative measurement.

The bounded live `npm run gate:merge-guard` maintenance check also exited 0
with `READY`, preserving the existing 61 task identities and 61 tombstones.
`git diff --check` was clean. No application workflow restart was needed because
no application or runtime configuration changes were delivered.

## Unsafe staged and merge-parent entry regression

### Scope, preflight, and tested target

Owner-directed gate maintenance adds only test coverage in
`scripts/__tests__/unified-gate.test.mjs` and this handoff. The existing
`assertRegularGitFiles` implementation in
`scripts/lib/unified-gate/registry-v2.mjs` is unchanged. The selected plan remains
current and proportionate under Unified Light: retain the existing streaming
scan and use the existing disposable Git fixture, with no new framework.
No live identities, bindings, seals, registry data, historical records,
application code, tier workloads, baseline records, or runtime activation change.
No ordinary task admission or tier PASS is claimed.

Preflight verified both full canonical package identities against project pins:

- Failure Gate Unified:
  `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Regression Guard:
  `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.

**Regression Guard:** self-satisfying pure test/guard work; no material
production behavior change. Separate read-only verification was not selected.
The baseline catalog was reread and contains zero records; no failures may be
ignored on that basis. Tests run against base commit
`cd9b84f0095578f6d323cee7d7d787106847e606` plus the delivered test-only diff.

### Requirement-to-delivery map

The new test is named `partitioned merge guard rejects unsupported staged and
merge-parent Git entries before extraction`. Its eight disposable-repository
subcases cross staged/merge-parent location, nested event/object path, and
symlink (`120000 blob`)/gitlink (`160000 commit`) mode.

| Requirement | Delivered case and detecting assertion | Disposition |
| --- | --- | --- |
| Reject unsafe staged entries independently of working bytes | Stage an actual filesystem symlink to an outside sentinel, then restore valid working bytes without restaging; alternatively install a gitlink through `update-index --cacheinfo`. Assert the Git tree has the intended mode, working validation succeeds, and staged validation throws the exact `unsupported Git registry entry: <path>` error | Covered for both event and object paths |
| Scan the unsafe merge parent even when the candidate is clean | Create a divergent parent containing the unsafe tree, start an actual two-parent merge, and repair/stage only the candidate path. Assert `MERGE_HEAD` names the unsafe parent, the candidate index has regular mode and global working-store validation succeeds; both staged and working merge guards must reject the unsafe parent | Covered for both modes and paths |
| Reject before archiving/extracting the unsafe tree | Instrument the actual built-in subprocess boundary during each guard call. Fail immediately if `git archive` receives the unsafe tree/parent. Require zero archive/extraction calls for staged rejection; require only the clean candidate and/or `HEAD` archive/extraction calls before second-parent rejection | Covered; instrumentation restored in `finally` |
| Preserve outside data and regular controls | Keep a sentinel outside each repository, assert its exact bytes and the restored working bytes after rejection, clear the unsafe index or abort the merge, and require both regular working/staged checks to return the original report | Covered before and after unsafe cases |

The fixture's whole temporary repository and separate outside-sentinel directory
are removed by test cleanup. Gitlinks use disposable local commit objects and
do not initialize or fetch submodules. No generated store or archive is committed.

### Maintenance commands and observations

Focused development check:

```sh
timeout --signal=TERM --kill-after=5s 90s \
  node --test --test-name-pattern='unsupported staged and merge-parent' \
  scripts/__tests__/unified-gate.test.mjs
```

Observed exit 0: eight subcases plus their enclosing test passed, zero failures,
47 unrelated tests skipped, in 5.8 seconds. A subsequent assertion-only cleanup
removed an unused alternative from the regular index-mode matcher; the final
full-suite run below checks that delivered form.

Required final maintenance checks:

```sh
timeout --signal=TERM --kill-after=5s 240s \
  node --test scripts/__tests__/unified-gate.test.mjs \
  scripts/__tests__/unified-gate-retry.test.mjs \
  scripts/__tests__/unified-gate-summaries.test.mjs
timeout --signal=TERM --kill-after=5s 180s npm run gate:merge-guard
git diff --check
```

Final observed results:

- Full required suite: **exit 0; 80 passed, 0 failed, 0 skipped,
  0 cancelled**, in **190.5 seconds**. This includes all eight new subcases.
  The existing scale regression also passed (149.2 seconds). Raw local output
  is retained at `.local/task-1110-maintenance-tests.log` (not committed).
- Bounded `gate:merge-guard`: **exit 0; READY**, with **62 tasks, 62
  tombstones, 0 objects** in this checkout. Those are the observed current
  counts, not the older 61-identity observation above; this work did not
  provision or change live records.
- `git diff --check`: **exit 0**.

**Maintenance assessment: PASS.** Guard delivery is complete; no failures were
waived, no ordinary tier was run, and no activation state changed. Application
browser verification and workflow restarts are not applicable to this test-only
change. Native task completion is handled separately from these maintenance
observations.

## Failed snapshot cleanup maintenance

### Scope, preflight and governing revisions

This owner-directed repair is gate maintenance outside ordinary admission.
Classification is **material reliability/lifecycle work**, with normal Regression
Guard coverage. The assigned scope and declaration remain adequate: remove only
the snapshot directory created by a failed `archiveTree` invocation, preserve the
original failure and successful-return ownership, and retain working/index
history checks against both parents.

The canonical full normative package fingerprints were recomputed and matched
their independently stored project pins before implementation:

- Failure Gate Unified: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Regression Guard: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.

The baseline catalog was reread and has zero records; no failures are ignored.
The execution environment is the assigned project checkout, using disposable
repository fixtures. No live identity, seal, baseline, binding, contract pin,
registry history, application file, tier workload or activation state is changed.
Light disposition: **retain** the existing snapshot/caller ownership mechanism;
add only local failure cleanup, without new infrastructure. Separate read-only
verification was not selected.

### Delivery and requirement map

The delivered diff is limited to `scripts/lib/unified-gate/registry-v2.mjs`,
`scripts/__tests__/unified-gate.test.mjs`, and this handoff. `archiveTree` now
owns its directory until it returns successfully. Its outer failure handler
covers opening the archive as well as validation, archive creation, extraction
and descriptor closure. The descriptor closes before removal. Cleanup failures
are surfaced alongside the original error through an `AggregateError`, with the
original message and cause preserved; they are not silently swallowed.

| Label | Required outcome / planned guard | Actual assertion and evidence | Disposition |
| --- | --- | --- | --- |
| SNAPSHOT-FAILURE | Normal guard: failed creation must not retain a newly owned directory | `failed registry snapshots remove only their owned directory`: real symlink Git entries fail in staged and committed-parent snapshots; injected archive-open, recursive tree-scan, Git archive and tar extraction failures run in fresh bounded child processes | Delivered |
| SNAPSHOT-ERROR | Preserve original rejection while removing partial files | Archive and extraction inject nonzero exit, timeout-shaped result, and thrown exception; partial archive/listing bytes or extracted data are written first. Tests assert the expected message and strict identity for thrown errors. Each child has a 5-second bound and asserts the production subprocess timeout remains 30 seconds | Delivered |
| SNAPSHOT-ISOLATION | Remove only the just-created snapshot, not other checks or live registry data | Each probe creates an unrelated snapshot directory with a sentinel archive, compares exact before/after snapshot names, and asserts unchanged sentinel bytes and contents. Cleanup uses only the exact `mkdtempSync` result, never a prefix scan | Delivered |
| SNAPSHOT-SUCCESS | Keep successful-return ownership and both-parent history protection | Existing `partitioned merge protection checks both parents and accepts independent task identities` checks the real divergent-branch union in working and staged modes, preserves both identities, and now asserts no snapshot directory remains. Existing scale, corruption and staged-deletion checks remain unchanged | Delivered |

The directory-set assertion detects the original defect directly: an exception
before successful return previously left the newly created prefix directory
outside every caller's cleanup ownership. No live negative-control mutation was
used. OS-level timeout behavior is represented at the synchronous child-process
result boundary; no deliberate 30-second hang or claim of host-restart acceptance
is needed for this cleanup repair.

### Bounded checks and results

Focused development check:

```sh
timeout --signal=TERM --kill-after=5s 75s node --test \
  --test-name-pattern='failed registry snapshots|partitioned merge protection checks both parents' \
  scripts/__tests__/unified-gate.test.mjs
```

Observed exit 0: 2 passed, 46 nonmatching tests skipped, 0 failed (2.3 seconds).
The failure-cleanup case covers 18 disposable-process probes. This focused
result is not a replacement for the required complete maintenance suite.

Required final maintenance commands:

```sh
timeout --signal=TERM --kill-after=5s 240s node --test \
  scripts/__tests__/unified-gate.test.mjs \
  scripts/__tests__/unified-gate-retry.test.mjs \
  scripts/__tests__/unified-gate-summaries.test.mjs
timeout --signal=TERM --kill-after=5s 180s npm run gate:merge-guard
```

Observed complete-suite result: **exit 0, 72 passed, 0 failed, 0 skipped,
0 cancelled**, in **150.5 seconds**. This includes the failure-cleanup case,
successful working/staged two-parent checks, and the existing scale and staged
history-preservation cases. The bounded `gate:merge-guard` exited 0 with
**READY**, preserving **62 task identities, 62 tombstones and 0 v2 objects**.
`git diff --check` passed. No failing check was waived or classified as
pre-existing.

These are passing maintenance checks, not ordinary task-tier admission or a tier
PASS. No application workflow restart or signed-in UI verification is applicable
to this scripts-only change. Acceptance of this scoped repair is supported by
the executed fixtures and merge guard; previously unobserved workspace restart
and restore boundaries remain unobserved, with existing activation states intact.

During validation the host removed the inactive port 5001 `exposeLocalhost`
flag from `.replit`. No port mapping or command was edited by this maintenance.
The host-managed change was left alone rather than re-enabling an inactive port.

### Integration with unsafe-entry coverage

Rebase resolution retained both the unsafe staged/merge-parent entry test and
the snapshot failure-cleanup test, along with both historical handoffs above.
The combined focused command used the pattern
`unsupported staged and merge-parent|failed registry snapshots|partitioned merge protection checks both parents`
under a 90-second outer timeout. It exited 0: **11 passed, 0 failed,
46 nonmatching cases skipped**, in **7.2 seconds**. The test file also passed
`node --check`, and `git diff --check` was clean. This is integration evidence,
not a new claim that the earlier complete-suite observations ran after rebase.
