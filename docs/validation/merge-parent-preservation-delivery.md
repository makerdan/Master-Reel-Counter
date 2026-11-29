# Preserve Every Merge Parent — Delivery Handoff

## Scope and outcome

Owner-directed Failure Gate maintenance for finding F-002. The change is limited
to merge-parent discovery, the V1/V2 registry guards, and isolated gate tests.
No live task identity, ledger, tombstone, binding, seal, baseline, skill contract,
application behavior, or checkout history was changed. Separate read-only
verification was **not selected**.

**Implementation:** delivered in the current checkout.
**Maintenance validation:** **PASS**. After the initial 180-second timeout, the
owner explicitly authorized a 15-minute limit. The complete existing gate suite
passed all **79 tests**, with zero failures, cancellations or skips, in
181.653 seconds.
**Acceptance:** the assigned repair's isolated maintenance criteria passed;
this is not broader host lifecycle acceptance.
**Activation:** no separate activation or propagation was performed. Existing
staged hooks still call `merge-guard --staged`; running task copies were not
inspected or updated. This is not an application-tier PASS.

## Tested implementation revision

Original base `HEAD`: `e224b17141f1246bc00543a5c87374b22e33767c`.
The full successful run tested implementation commit `3a2620f6`, whose source and
test hashes match the delivered implementation below. Only delivery evidence was
updated afterward.

The executor verified the canonical full-contract pins through the current
read-only contract functions:

- Failure Gate Unified:
  `93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525`.
- Regression Guard:
  `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.

Classification: normal Regression Guard coverage for a material data-integrity
and compatibility repair. Agent-first preflight confirmed the selected task's
owner-directed maintenance exception before implementation, without live
admission or ledger writes. The existing Light guidance is retained: one narrow
shared resolver, existing parent comparisons and fixture suite, no service,
policy layer or workload. The only amended validation condition was the owner's
explicitly authorized outer deadline; scope and R1/R2 stayed unchanged.

SHA-256 identities:

| File | SHA-256 |
| --- | --- |
| `scripts/lib/unified-gate/merge-parents.mjs` | `12e730e16d5450bcf8f3dfd690e37bfd2a38aa55d3eb842b38448d3dd20ad04b` |
| `scripts/lib/unified-gate/store.mjs` | `32ebff50f85c99e8b0982d31f3fca5516bd7799661dedacb3a36291ceaecd27d` |
| `scripts/lib/unified-gate/registry-v2.mjs` | `9befc548d61f0a8ace47a108b92d7abc0b86254607d31cb2fea9f9fcd3c01323` |
| `scripts/__tests__/unified-gate.test.mjs` | `f6d17a2ec27549a926ade34882a24abe2da7c0c32a814021248981a260571729` |

## Requirement-to-delivery map

| Requirement | Actual guard and assertion | Evidence and disposition |
| --- | --- | --- |
| R1 — Keep identities and append-only history from later merge parents | `every merge parent protects later-only identities and history in staged and working guards`: V1 and V2 subtests build a three-parent candidate; preserving candidates pass in both modes, dropping a later-parent identity/tombstone is rejected, and a valid shortened history from the later parent is rejected. | PASS in both the focused and complete repaired runs. An expanded original-code negative control observed all eight combinations accepting the losing candidate: identity/history loss × V1/V2 × working/staged. |
| R1 — Enforce the same protection at the staged hook | `staged Git hook rejects later-parent loss and accepts the complete three-parent merge`: the real staged hook refuses a candidate missing a later parent's identity before creating a commit; the preserving candidate creates a commit with all three parents. | PASS in the focused and complete repaired runs; Git's recorded merge parents are asserted exactly. |
| R2 — Do not skip unreadable or malformed merge-parent state; permit ordinary commits | `merge-parent discovery fails closed for malformed state and permits ordinary commits`: V1/V2 working and staged checks accept absent `MERGE_HEAD`, reject malformed contents, and reject an existing directory at its path. | PASS in both repaired runs. Existing normal commits, two-parent merges, staged integrity, parent extraction safety and hook tests also passed in the complete suite. |

The pre-repair run used a disposable scratch tree populated from the unmodified
gate modules at base `HEAD`; it did not alter this checkout or its Git history.
The first original-code run stopped at the first missing rejection per format.
A second disposable run changed only its assertion recorder to observe all eight
R1 outcomes before reporting failure. All eight printed `OLD_ACCEPTED`, and that
negative-control run exited 1. Preserving candidates still passed. This demonstrates
the actual pre-repair runtime behavior in both formats and modes without changing
the live checkout. The hook and malformed-state cases were not rerun against old
code.

## Validation observations

Focused repaired check:

```sh
timeout --signal=TERM --kill-after=10s 180s node --test \
  --test-name-pattern='every merge parent protects|merge-parent discovery fails closed|staged Git hook rejects later-parent' \
  scripts/__tests__/unified-gate.test.mjs
```

Observed exit 0: **7 passed, 0 failed, 64 skipped by name filter**. The seven
include the V1/V2 preservation subtests, V1/V2 discovery-boundary subtests, and
the real staged-hook test.

Required full maintenance suite:

```sh
timeout --signal=TERM --kill-after=10s 180s node --test \
  scripts/__tests__/unified-gate.test.mjs
```

Observed exit **124** at the 180-second deadline. The output reached test 53,
`corrupt v1 input cannot activate a partial partitioned migration`, with no
failure observed in the emitted portion; the process ended before a final test
summary. No matching test process remained afterward. This result is
**INCOMPLETE**, not a pass. The initial run was not reclassified after the later
success.

That full-suite attempt used the immediately preceding helper revision,
`f86849e2242b4735245a2749b9dfd7fe354905017a4061ee2c78f25af62a1e2f`. The final
helper adds an early file-size rejection before reading `MERGE_HEAD`; the
focused suite was rerun successfully against the final hash listed above. The
full suite was subsequently rerun against the final target under the owner's
explicitly authorized limit:

```sh
timeout --signal=TERM --kill-after=10s 900s node --test \
  scripts/__tests__/unified-gate.test.mjs
```

Observed exit **0**: **79 passed, 0 failed, 0 cancelled, 0 skipped**, duration
**181653.455 ms**. All 67 top-level cases and their 12 nested cases completed,
including the scaled partitioned-registry checks. That isolated scale case took
114.064 seconds. No workload, tier, baseline or suite filter was changed.

Raw local evidence is retained outside Git and deployment output under:

- `generated-artifacts/merge-parent-preservation/full-suite.tap`.
- `generated-artifacts/merge-parent-preservation/old-parent-matrix.tap`.
- `generated-artifacts/merge-parent-preservation/merge-guard.log`.

The tracked requirement map and exact outcomes above remain the portable handoff;
raw fixture logs are generated evidence, not ledger or seal records.

`docs/validation/failure-baseline.json` was read successfully and contains an
empty records array; no failure was classified as pre-existing.

## Final checkout preservation check

The read-only `npm run gate:merge-guard` completed with exit **0** under a
900-second outer deadline and a 10-second cleanup bound. Its result was
`READY` for task/tombstone and committed-history preservation, reporting
**97 tasks, 97 tombstones and 636 immutable objects**. This reads the actual
checkout without changing its live ledger or Git history. An earlier 60-second
bounded attempt timed out and remains incomplete; it was not a preservation
failure or a baseline waiver. `git diff --check` also passed.

The native follow-up route published two optional test-only compatibility
drafts: linked-worktree isolation and SHA-256 Git commit identities. Neither
defers an assigned R1/R2 requirement or authorizes runtime changes.
