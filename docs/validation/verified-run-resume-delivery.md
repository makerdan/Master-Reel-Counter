# Verified run resume delivery handoff

## Context

- Task reference: 1137, “Add Verified Run Resume.”
- Governing Failure Gate Unified pin: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Regression Guard package revision: `portable-enforcement-and-full-contract-revision`; normative contract SHA-256: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: Normal. This changes validation recovery, checkpoint reuse, run evidence, and summary-comparison behavior.
- Authorization: owner-directed gate maintenance outside ordinary task admission. No live Unified task ID, tier binding, or ordinary task-tier PASS was created or claimed.
- Tested source snapshot: `HEAD` `0a1b28ce7603595d98bac49607d9db8ea3405eec` plus the working diff for the changed execution, summary, test, and operator-guide files. That diff had SHA-256 `c1042ae4d272230cbc0a79b68448223331e2a39f852f9b87327b81e980a36d43` before this handoff was added.

## Requirement map

| Local label | Recurrence / expected outcome | Planned guard | Actual delivery and evidence | Gaps / disposition |
|---|---|---|---|---|
| R1 | Changed or uncertain run evidence must not authorize stale checkpoint reuse, overlapping workloads, or a false PASS. | `scripts/__tests__/unified-gate.test.mjs`: interrupt a supervised child, remove its cleanup record, and assert recovery leaves the run `RUNNING` and ordinary execution remains blocked; corrupt checkpoint evidence and assert step-one rerun. | The cleanup-uncertainty and corrupt-checkpoint cases passed in the full gate suite. Source, plan, runtime, and workload mismatch cases also assert zero reused checkpoints. | Delivered for the Linux test host. Recovery remains fail-closed where supervisor identity cannot be confirmed. |
| R2 | Reuse only complete successful checkpoints for the same applicable task, plan, contract, workload, source target, and runtime. Preserve prior attempts and exact provenance. | `scripts/__tests__/unified-gate.test.mjs`: assert eligible reuse, suffix rerun, repeated-resume lineage, actual versus planned reruns after fail-fast, and refusal to resume a completed PASS. | The explicit-resume, repeated-resume, fail-fast, mismatch, and completed-PASS-refusal cases passed. Resume records now distinguish planned steps from steps actually reused or rerun. | Delivered. No automated retry-until-green behavior or PASS reopening was added. |
| R3 | A resumed full-tier PASS must be based on coverage of every required step, and history must not present reused durations as fresh execution. | `scripts/__tests__/unified-gate-summaries.test.mjs`: validate version-2 resume provenance, omit current-attempt duration for reused steps, and compare timing only for steps actually executed in both runs. `scripts/__tests__/unified-gate.test.mjs`: inspect persisted history for the resumed source, reused steps, rerun steps, and completion state. | The summary and end-to-end reporting cases passed. Version-1 summaries remain readable. | Delivered; filtered diagnostic evidence remains separate from full-tier completion. |
| R4 | Recovery and resume must preserve existing task, tier, plan, single-flight, cancellation, cleanup, and append-only guards. | Existing gate lifecycle and retry suites, plus the new recovery/resume cases. | `scripts/__tests__/unified-gate.test.mjs`: 64/64 passed. `scripts/__tests__/unified-gate-retry.test.mjs`: 11/11 passed. `scripts/__tests__/unified-gate-summaries.test.mjs`: 14/14 passed. `npm run gate:merge-guard`: READY; 72 tasks, 72 tombstones, 140 objects. `git diff --check` and JavaScript syntax checks passed. | These are bounded maintenance checks on disposable fixtures, not a bound-tier PASS or host-acceptance claim. |

## Evidence notes

`docs/validation/failure-baseline.json` remained schema version 1 with an empty
records array. The successful commands were:

```sh
timeout 270s node --test scripts/__tests__/unified-gate.test.mjs
timeout 120s node --test scripts/__tests__/unified-gate-retry.test.mjs
timeout 120s node --test scripts/__tests__/unified-gate-summaries.test.mjs
npm run gate:merge-guard
```

The full gate fixture suite completed in about 158 seconds. No production data,
external integrations, or application workflows were used. No separate
independent verification was selected or required.
