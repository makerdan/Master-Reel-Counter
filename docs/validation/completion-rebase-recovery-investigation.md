# Completion rebase recovery investigation

## Decision

**Investigation delivered; worker-dependent attribution and recovery BLOCKED.**
No supported executable recovery is exposed in this session. Recommend a
preservation-first Replit support handoff for the **existing Task #1100 worker**,
not another completion attempt, replacement task, or live Git operation.

Observed on 2026-11-08 from `/home/runner/workspace`, initially clean at
`3540ca8d94f9a87fae2ad3255c0c8e5bd52e12c3`. This is the checkout available to
this investigation, **not an identified copy of Task #1100's executor**.
Only this report is added. No application, gate, Git configuration, registry,
task identity, binding, seal, baseline or archived source was changed.

### Owner-reported facts, not independently linked worker evidence

- Task #1100's implementation is preserved.
- Its full 19-step `test-heavy` run passed.
- Failed completion attempts committed large `.merge_file_*` snapshots.
- The latest temporary files were removed.

These remain owner-reported. Neither their absence here nor absence from main
refutes them. The investigation does not claim lost implementation, failed
historical validation, successful recovery, native completion of Task #1100,
or main-to-worker synchronization.

## Scope and preflight

The assigned read-only scope remains accurate and proportionate against
`AGENTS.md`, the selected Unified Light guidance, current partitioned storage,
and the canonical Failure Gate and Regression Guard contracts. Retain partitioning,
immutable archives, event chains, identities, seals and preservation guards;
defer infrastructure changes and gate repair. No admission, ID allocation,
ordinary application tier, independent review or replacement implementation was
appropriate or performed.

The canonical Failure Gate package and its pinned snapshot both recompute to
the selected full-contract fingerprint
`5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
All five package-file byte counts and hashes also match its manifest.
Regression Guard's selected revision is
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
`failure-baseline.json` is readable schemaVersion 1 with `records: []`.
These are local source observations, not worker admission or acceptance.

**Regression Guard: self-satisfying**, as declared by the investigation plan:
the delivered work is read-only evidence collection and recovery-condition
checks, with no material implementation or live recovery.

## Evidence collected and access boundary

The commands below were read-only, with `--no-optional-locks` for status/ref
inspection and finite subprocess limits for scripted Git reads. Outputs were
summarized rather than storing registry contents or platform-private state.

| Evidence | Observed result |
| --- | --- |
| `git status --short --branch`; `git rev-parse HEAD` | Clean `main`, 49 commits ahead of local `origin/main`; HEAD as above |
| `git for-each-ref`; targeted subject filtering | 475 accessible refs; no `main-repl/main`, Task #1100-labelled ref, or identifiable matching implementation tip |
| `git log --all -i --extended-regexp --grep='1100\|reconcile poe\|chatbot fallback' --format='%H %s' -30` | No matching subjects; this does not exclude anonymously named commits |
| `git worktree list --porcelain` | Only this workspace/HEAD listed |
| Git-path existence checks | No `rebase-merge`, `rebase-apply`, `MERGE_HEAD`, `REBASE_HEAD`, `CHERRY_PICK_HEAD`, or `sequencer` here |
| Root `.merge_file_*` enumeration | None here; not evidence of their worker history or cleanup |
| Last eight local reflog entries | No completion trace identifying Task #1100; cannot reconstruct its attempt |
| Local task/evidence filename inventory | No `task-1100.md`; accessible planning document is `.local/tasks/reconcile-poe-static-models-fallback.md` |
| Partitioned JSON search for the plan slug/title | No matching task evidence found; no inference of absence in the worker |
| Existing gate run/summary search | 38 files, 288,745 bytes total, searched for task/title/plan markers; no matching evidence |
| Two accessible `test-heavy.shell.exec.0` workflow logs | One ends in security-audit FAIL; the other in browser-tests SIGTERM/INCOMPLETE; neither links to Task #1100 or its reported successful run |

The workflow logs inspected were:

- `.local/state/workflow-logs/Jpjo7a761x2gprvmZSu_C/test-heavy.shell.exec.0`
  (8,248 bytes).
- `.local/state/workflow-logs/_MuOChLtQARWiZxaEBGYy/test-heavy.shell.exec.0`
  (110,857 bytes).

Their unrelated failures are **not** Task #1100 failures, ignored baselines, or
counterevidence to the owner's report. The accessible planning document is an
unadmitted draft, not the worker's sealed revision or passing run record.
No private Agent-state binary was inspected.

### Precisely unavailable

This session exposes local shell/file access and completion of this assigned
investigation, but no supported control for reading another worker's filesystem,
refs, process tree, completion logs, or command-specific Git configuration.
There is no identified worker filesystem mount/worktree or known task commit
in the accessible evidence.

Consequently the following remain **unknown**: worker HEAD and dirty/index
state; preserved implementation and snapshot commit IDs; actual completion
target OID; merge base and replay sequence; active worker Git operation;
attempted commit and conflict path; exact Git argv/environment and driver
activation; driver input triplet; timeout owner/stage; and successful run's
sealed revision, implementation fingerprint, workload identity and results.
Local `origin/main` (`9930bd45c382afd188c0845c60e63487a166133d`) is **not**
substituted for the worker completion target.

The bounded search ends here. No network Git fetch, dangling-object scan,
repeated restoration search, authority initialization, worker restart, or
completion retry was performed.

## R1 — Historical replay inputs

**Verified historical exposure; actual replay range unverified.**

| Accessible tree/path | Blob OID | Bytes |
| --- | --- | ---: |
| HEAD active registry | `64d67ccd450ebac095e9b9c8eae91c6a6ad19d6a` | 242 |
| `d109475a38b8da447f964885f43d29b26fad9585` active registry | same descriptor blob | 242 |
| `ab31ae72912a0418c3d9bf0adedf6b8382ce87a9` active registry | `0b2ddde93d52e7d6fa4767b4e7ad29b181d2457d` | 49,133,017 |
| `915689fcc5a51d5455aa70220a57ec43148a880d` active registry | `d69096944333c6aa1572defec0367bbf3472cbd4` | 46,879,381 |
| HEAD and `d109475a` immutable v1 archive | `0b2ddde93d52e7d6fa4767b4e7ad29b181d2457d` | 49,133,017 |

These identities/sizes come from `git rev-parse <ref>:<path>` and
`git cat-file -s <oid>`. Streaming `git cat-file blob <oid>` returned exit 0
for both large blobs. Both begin with JSON, not an LFS pointer. Their SHA-256:

- 49,133,017-byte blob:
  `e8aae85678fa139144d33d7a1bcafcf749d0f8d3230b381c27736afa55612f53`.
- 46,879,381-byte blob:
  `6b883fafcce57f2ca32e239b25e9332080cb0b1a4bdfac1e63d8e5cb846a9216`.

The archive fingerprint matches the descriptor and migration manifest.
Partitioning did not rewrite historical trees or remove the archive.
See [storage maintenance evidence](unified-registry-storage-update.md).
These are known main-history samples, **not an inventory of an established
worker replay range**. No worker-specific committed temporary path inventory
is possible without that range.

No root or `docs/` ancestor `.gitattributes` exists in the three sampled trees
(`HEAD`, `ab31ae72`, `915689fc`). Current `/etc/.gitattributes` selects
`merge=replit-ent-merge` for JSON; `git check-attr merge filter` selects it
for both registry paths and reports filter unspecified. The system comment
documents per-command activation:
`weave-driver %O %A %B %L %P`. Installed version: **weave-driver 0.6.1**.
The inspected persistent configuration contains no driver command definition;
the worker's command-level `-c` configuration and historical local attributes
are unavailable. Selection is not proof of activation or execution.

## R2 — Timeout-stage attribution

**Cannot confirm or refute that completion still replays old large registries.**
It is a plausible hypothesis supported by exposure, not an observed causal
chain. The exact offending commit, input triplet and stage are inaccessible.

| Layer | What is established | What would attribute the timeout |
| --- | --- | --- |
| Git semantic driver | JSON selects the named driver; version 0.6.1 is installed locally | Worker Git argv/config, driver start/end, path and base/ours/theirs OIDs, elapsed time and exit/signal |
| LFS materialization | LFS process/required configuration exists; the two inspected blobs are full JSON and current registry filters are unspecified | Worker historical pointer bytes, effective filters and timed LFS process trace; `.git/lfs` existence alone proves nothing |
| Project hooks | Current `core.hooksPath=.githooks`; pre-commit and pre-merge-commit invoke `merge-guard --staged` | Attempt-specific hook invocation and timing under the actual historical hook source; installation alone does not prove a hook ran during rebase |
| Validation workloads | No matching successful worker result is accessible; ordinary tiers were not run here | Existing completion phase trace and bound run evidence linking workload start/end to the tested target |

Git three-way temporary files and gate-owned `.local/unified-registry-parent-*`
directories are different mechanisms. The separate parent-directory cleanup
issue is excluded. Bounded gate-reader/merge-check tests do not establish
bounded weave-driver behavior on historical JSON.

### Conditional disposable probe, not executed

Do not fabricate a reproduction from the main samples. Only after support
provides the actual input OIDs/bytes, exact invocation, applicable attributes
and driver version may an authorized diagnostic run:

1. Preserve input bytes, sizes, Git OIDs and SHA-256 fingerprints in a disposable
   diagnostic copy outside the live workspace. Include the current partitioned
   triplet for comparison without changing either live registry.
2. Use a supported environment with network access denied, no provider secrets,
   no hooks/workloads, and the exact driver executable/argv. If network denial
   or process-tree containment cannot be provided, do not execute.
3. Bound each driver case to 60 seconds, TERM then KILL within 5 seconds,
   supervising its entire process tree; cap stdout/stderr at 64 KiB each and
   record truncation. Keep input/output files separate because `%A` is mutable.
4. Record each triplet, driver version, exit/signal, duration, output fingerprint,
   and verified process-tree cleanup. Timeout, interruption, containment failure
   or missing cleanup is not success.
5. Preserve diagnostic evidence separately from application-tier records.
   Even successful isolated replay would not prove live recovery or authorize it.

## R3 — Commit and validation preservation

**Owner report preserved; tested revision linkage unavailable.** No accessible
worker commit or retained successful 19-step record can be linked. No replacement
result was created, no validation history was edited, and no assertion is made
that local logs validate Task #1100.

Support must retain and link the original permanent execution identity, sealed
plan revision/hash, tier/workload definition, run ID, 19 step outcomes and tested
implementation/target fingerprint. Where a run covered an uncommitted tree,
retain that tree/fingerprint rather than falsely equating it with a later commit.
A future integration target is not certified by an earlier run merely because
the same feature commits survive. Reassess only affected required validation
through the original supported binding after separately authorized integration;
do not waive, replace, rebind or reclassify the historical result.

## R4 — Supported recovery and registry compatibility

**Recommended action now: preservation-first support handoff.** This is a
supported escalation recommendation, not an executable Git recovery recipe.
No documented/exposed worker refresh or non-rewriting integration control was
identified, so no live commands are proposed for this session.

`compareLegacyParent` in
`scripts/lib/unified-gate/registry-v2.mjs` requires legacy parent bytes and
SHA-256 to equal the candidate's archived source/descriptor, then checks
tombstones and complete history prefixes. Two v2 parents must retain matching
descriptor/manifest metadata as well as history/object preservation.
A different worker v1 snapshot cannot be assumed compatible. Choosing
ours/theirs, concatenating JSON, replacing the archive or bypassing guards
does not satisfy this contract.

### Exact conditional recovery procedure for support/owner decision

1. **Location and authority:** Replit support must identify the original
   Task #1100 executor and supported recovery controls. Obtain owner approval
   for the specific execution action separately. Keep the existing executor
   idle by supported evidence; a BLOCKED label alone is insufficient. Do not
   restart it or duplicate its task/execution identity to obtain access.
2. **Preserve before action:** In support's authorized recovery environment,
   preserve a complete worker snapshot including Git objects/refs, reflog,
   dirty/index state, operation metadata, committed temporary snapshots,
   completion logs, original gate identities/events/seals/bindings and run
   records. Record the worker HEAD and actual target OIDs and all fingerprints.
   Verify snapshot readability and object availability without modifying live
   state. A Git commit alone does not preserve uncommitted work or local evidence.
3. **Diagnose:** Read the retained completion invocation/trace and reconstruct
   its exact replay sequence and stage. Inventory registry and temporary files
   only in that established range. Link the existing passing result as above.
   Stop if any preservation or ownership dependency is unresolved.
4. **Prove a supported candidate in isolation:** Prefer a non-rewriting
   integration only if the platform actually offers it. A disposable copy must
   retain every known task commit OID and historical record, preserve archive
   fingerprints, satisfy the existing registry guards, and contain the exact
   completion target in ancestry. In addition demonstrate that the **exact
   platform completion rebase**, with its real options, becomes a no-op.
   Target ancestry alone is insufficient: explicit rebase options can replay
   merged history. No such candidate/control has been demonstrated here.
5. **Registry mismatch stop:** If the worker legacy snapshot differs from
   the immutable archive, stop dependent integration and request separately
   authorized supported gate reconciliation preserving both histories and
   permanent identities. No guard bypass or archive rewrite is authorized.
6. **Execution and result:** Only support/owner-approved controls in the
   identified original recovery environment may apply a proven candidate.
   Preserve before/after identities and evidence; assess changed-target
   validation applicability separately. Retrying completion or reconciling
   Task #1100's native status remains outside this investigation.

**Rollback limits:** This investigation changes no live recovery state.
For any later action, support must establish a supported restore path before
execution. A disposable copy or bundle is preservation evidence, not proof of
live rollback capability; it does not restore database, external effects,
native task status or uncommitted state by itself. Broad checkpoint rollback,
reset, history rewrite, force push and cleaning are not authorized remedies.

### Support handoff

> Please investigate the preserved executor for Task #1100, “Reconcile Poe
> models and chatbot fallback.” The owner reports preserved implementation,
> a passing full 19-step test-heavy run, and failed completion attempts that
> committed large `.merge_file_*` snapshots; latest temporary files were removed.
> Please preserve all worker objects/refs, local evidence and permanent gate
> identity/history before any action. Provide read-only worker HEAD/index/
> operation state, implementation/snapshot commit IDs, exact completion target
> and replay sequence, actual Git argv/config and trace showing driver/LFS/hook/
> validation phases, and the successful run linked to its tested revision.
> Accessible main history retains 49,133,017-byte JSON registry blob
> `0b2ddde93d52e7d6fa4767b4e7ad29b181d2457d`; installed weave-driver is 0.6.1.
> Historical exposure is verified, not timeout causation. Please identify a
> supported non-rewriting recovery route and preservation/restore guarantees;
> do not retry completion, restart the worker, rewrite history, bypass guards,
> delete evidence or change task status under this investigation's authority.
> The original task identity and historical validation must remain intact.

Official documentation consulted:
[Task system](https://docs.replit.com/core-concepts/agent/task-system),
[Build in parallel](https://docs.replit.com/learn/build-in-parallel),
[Task lifecycle](https://docs.replit.com/features/agent/task-lifecycle).
The documentation search describes isolated task copies, task logs/test
results and Agent-managed integration, but does not expose the needed
cross-worker read-only Git API or exact non-rewriting recovery control.
A targeted follow-up documentation query returned no relevant information;
that is a discovery limit, not a claim that support has no internal remedy.

## Delivery assessment

| Requirement | Delivered | Remaining gap |
| --- | --- | --- |
| R1 historical inputs | Main-history object/size/hash/content and local attribute evidence | Actual worker replay range and triplet inaccessible |
| R2 timeout stage | Explicit separation of semantic driver, LFS, hooks and workloads; bounded conditional probe | No attempt trace; no causal attribution or probe result |
| R3 preservation | Owner facts retained without replacement; accessible records assessed | Worker commit/run/target linkage unavailable |
| R4 recovery | One recommended support handoff and conditional non-destructive procedure with stop/rollback limits | Platform must expose evidence and supported recovery; no executable recovery demonstrated |

The permitted inaccessible-worker stopping condition is reached. No ordinary
tier PASS, independent verification, live recovery or Task #1100 completion
is claimed. The investigation's local delivery and any native completion of
this investigation are separate from those outcomes.
