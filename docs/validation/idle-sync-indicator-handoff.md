# Idle sync indicator delivery

## Scope and admission

The approved repair separates queue maintenance from user-visible synchronization.
It retains the five-second stale-claim sweep, ownership reconciliation barrier,
atomic claims, concurrency ref, abort controller, retries and warning presentation.
No production data, deployment, provider configuration or indicator styles change.
The targeted change is compatible with Unified Light: retain the safety mechanisms,
simplify only the meaning of visible sync activity; no shared-state rewrite.

Execution is in the assigned isolated checkout. Local admission:
`66920d8d-fc85-415d-b872-c403b48433b4`, revision 1, `test-heavy`.
The sealed plan and stubs are in `.local/tasks/`; durable specification, contract
pins and run evidence are in the partitioned Unified registry. Pre-implementation
`gate:guard` returned `ADMITTED`. No amendment was required. Classification:
material existing-behavior/lifecycle repair, normal Regression Guard; separate
read-only verification not selected.

## Implementation

`client/src/hooks/use-network-status.ts` retains `syncingRef` for scans but sets
`isSyncing` only after an eligible entry is successfully claimed and the account
rechecked, or after a claimed photo is reread and found. Retry activity also starts
after the entry claim, not for skipped attempts. The existing finally block still
resets activity and refreshes pending counts. Empty/foreign-only scans, fresh
claims and permanently failed records no longer initiate visible sync cycles.

## Requirement-to-delivery map

| Requirement | Planned guard | Actual delivery / evidence | Disposition |
| --- | --- | --- | --- |
| R1: Silent startup and periodic idle scans | Continuous DOM observation before mount with delayed queue reads | `tests/offline-queue.spec.ts`, `queue indicator activity`: empty, fresh-entry, fresh-photo and permanently-failed idle cases; 200ms asynchronous reads, three actual recovery sweeps, zero transient Syncing appearances. Authenticated mobile dashboard case covers the globally mounted indicator without mocking auth. | Delivered; focused harness cases passed. Full-tier execution below owns final aggregate evidence. |
| R2: Real sync and queue safety | Delayed successful submissions, fresh/expired claims and real warning states | Active entry/photo and claim-expiry cases assert visible Syncing during a held request, one submission/upload/registration, and clearing after success. Foreign-owner records stay excluded. Offline, reconnect countdown, startup recovery-error/reload and permanent-failure warnings are asserted on the production indicator. | Delivered; all ten initial focused cases passed. Existing browser coverage remains included in the full tier. |
| R3: Distinguish confirmed defect from phone identification | Controlled reproduction and truthful handoff | Before the fix, the empty-queue browser assertion observed transient `Syncing...` text. A served-module negative control reinstates only the old transition in a disposable browser page and detects it. | False-sync defect reproduced; the user's exact phone-visible red box remains unconfirmed. |

The fixture uses the actual hook, indicator and IndexedDB with an isolated owner.
Its API responses and optional old-transition control are page-local, not changes
to application auth or live services. Mutation observation runs before mounting;
the guard does not merely inspect the final hidden state.

## Validation evidence

Supported task-context invocation:

```sh
TASK_ID=66920d8d-fc85-415d-b872-c403b48433b4 \
TASK_PLAN_FILE=.local/tasks/66920d8d-fc85-415d-b872-c403b48433b4.md \
npm run gate:run -- --id 66920d8d-fc85-415d-b872-c403b48433b4 --tier test-heavy
```

Focused diagnostics under the same binding reproduced the pre-fix idle transition,
then passed all ten initial harness cases after the repair. Earlier fixture-load
failures were test-harness defects, not reproductions or pre-existing failures.
The authoritative final full-tier outcome, tested source fingerprint, step results
and run ID are recorded by the gate in the task's latest `bound-tier` run; filtered
diagnostics cannot establish full-tier PASS. This handoff is written before that
run so documentation edits do not invalidate its target fingerprint.

Local browser policy enables Chromium and mobile Chromium; WebKit remains CI-only
unless explicitly enabled. A mobile viewport is not observation of the user's
physical phone. Nothing in this delivery claims production deployment or device-
specific symptom identification.

### Observed aggregate limitation

Full bound-tier run `042f3a8a-494f-484e-ad5c-d3c4cdf74d9e` returned **FAIL**
at `workspace-skill-contract`, case “all unrelated scripts, validation
order/budgets and private-state ignore bytes are preserved.” The first five
steps passed (startup smoke, startup boundaries, security audit, schema check
and release-schema contract). Subsequent steps were not reached in that run.

The failing package-scripts checksum is already present in `HEAD:package.json`:
`e6e6ae4d60296699603b21931824012c4984a9c737cb9730ee1c0cc78d66eecb`.
The untouched test expects
`8623eaaf2e0e200d9413d2ad07518a512b4f7697166725809304f054f81d3f1d`.
Both files have empty task diffs; this assertion reads only package-script JSON,
not the changed hook or browser tests. A supported isolated retry reproduced the
failure. This is self-classified pre-existing from committed-source evidence,
not from retry success. No baseline, checksum, workload or binding was altered.
The failed aggregate remains failed; no full-tier PASS is claimed.

The final affected-layer browser diagnostic is retained under this same admitted
task's registry, using `--step browser-tests --file tests/offline-queue.spec.ts`.
It includes compiler checks and the new authenticated dashboard case. Its actual
result is recorded by that diagnostic and reported at delivery, not inferred
from the earlier ten-case focused pass.
