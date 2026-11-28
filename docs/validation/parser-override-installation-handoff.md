# Parser override installation recovery handoff

## Context

- Native task: **#1275**, Reconcile Parser Override Installation.
- Unified task: `6686b644-46ad-49d9-a3a7-472c6c09342e`, revision 1.
- Sealed plan: `.local/tasks/6686b644-46ad-49d9-a3a7-472c6c09342e.md`.
- Failure Gate pin: `93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525`.
- Regression Guard pin: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: material security, installation reliability and parser compatibility.
- Assigned tier: `test-standard`; separate read-only verification was not selected.
- Tested checkout: `/home/runner/workspace`, HEAD `bdb792ace371aaf4a92a3260714d853e1cc36c09`.
- Runtime: Node `v20.20.0`, npm `10.8.2`; npm reports the configured Replit package-firewall registry, two fetch retries and a 300000 ms fetch timeout.
- Current cgroup memory limit: 17,179,869,184 bytes; observed `oom` and `oom_kill` counters were zero.

The owner-reported source request `^5.12.0`, locked/resolved `5.7.3`, and managed-installer heap failure were not reproduced in this checkout. This is a distinct observation, not evidence that the report was mistaken or repaired in its original environment.

## Observed dependency state

| Boundary | Observation |
|---|---|
| Root `package.json` | `@google-cloud/storage` remains `^7.19.0`; its existing override requests `fast-xml-parser: ^5.12.1`. |
| Root lock | Google Cloud Storage retains its dependency range; the only locked `fast-xml-parser` copy is `node_modules/fast-xml-parser` version `5.12.1`, from the portable `registry.npmjs.org` tarball. |
| Installed storage consumer | `@google-cloud/storage` resolves `/home/runner/workspace/node_modules/fast-xml-parser/lib/fxp.cjs`; installed package metadata reports `5.12.1`. |
| Other artifact lock | The independent Mockup Sandbox lock has no `fast-xml-parser` copy. |
| Override targets | No file-based or picomatch override was found in the root overrides object. |

No dependency manifest, lockfile, installed package, security floor or test file was changed.

## Requirement-to-delivery map

| Label | Expected result | Actual check and evidence | Outcome / gap |
|---|---|---|---|
| R1 — parser and consumer agreement | All relevant parser copies remain patched and Google Cloud Storage resolves the approved parser after clean installation. | In bound run `cef89b81-239f-45cf-b4c3-8fbcbe97e7a9`, the `unit-tests` step passed: 436 passed, 0 failed, 1 skipped. Its complete `npm run test:unit` workload includes `scripts/__tests__/dependency-tooling-security.test.mjs`, which checks all locked copies and installed consumer versions, rejects `5.7.3` and `5.11.2`, and checks the storage consumer after a disposable install. The step evidence output hash is `f4bca8952a6761b4251f9f41d41efdd5f608d528ee6560beecd82006dc0e054c`. | **PASS for this checkout and observed unit step.** The distinct owner-reported checkout remains inaccessible and unverified. |
| R2 — bounded installation recovery | The current dependency inputs install in a bounded disposable process without heap exhaustion, or a specific external blocker is identified. | The same passing unit step includes `portable locked installs retain fixed Zod and compatible adapters`, which runs bounded disposable `npm ci` for the root and artifact manifests and verifies the storage consumer's parser after the root install. No install failure or OOM was reported by the test. The current process cgroup showed no OOM events. | **PASS for the current checkout's disposable clean install.** The original managed installer and its reported heap failure were not reproduced; no memory limit is inferred for that separate execution. |
| R3 — XML behavior and resource bounds | Valid XML remains compatible and malformed repeated stop-node input terminates within existing bounds. | The same passing unit step includes `storage XML parser bounds unterminated stop-node tags and preserves valid XML`; the fixture uses the existing 128 MB child heap and 10-second hard deadline and asserts expected valid stop-node and storage-listing values. | **PASS for the observed unit step.** |

## Full-tier result and unresolved run

The required command was run with the sealed task context:

```sh
TASK_ID=6686b644-46ad-49d9-a3a7-472c6c09342e \
TASK_PLAN_FILE=.local/tasks/6686b644-46ad-49d9-a3a7-472c6c09342e.md \
npm run gate:run -- --tier test-standard
```

The synchronous shell observation ended at its five-minute limit while
`clerk-release-contract` had been dispatched. The run record therefore remains
`RUNNING`, not PASS or a confirmed tier timeout. Recorded completed steps were:

- `typecheck` — PASS
- `storage-lint` — PASS
- `port-reference-scan` — PASS
- `storage-lint-contract` — PASS
- `unit-tests` — PASS (436 passed, 0 failed, 1 skipped)
- `clerk-release-contract` — dispatched; no result or cleanup confirmation recorded
- `vite-hmr-tests` and `manifest-parity` — not reached

The cleanup deadline recorded for the run elapsed and the recorded owner and
supervisor processes were no longer present. The supported recovery command was
then attempted with the same task and tier:

```sh
TASK_ID=6686b644-46ad-49d9-a3a7-472c6c09342e \
TASK_PLAN_FILE=.local/tasks/6686b644-46ad-49d9-a3a7-472c6c09342e.md \
npm run gate:run -- --tier test-standard --recover
```

It returned `BLOCKED`: `previous supervised workload cleanup is uncertain; run
remains unresolved`. The supervision journal contains a dispatch intent and
supervisor identity for `clerk-release-contract`, but no corresponding
`step-cleanup` record. The gate's recovery check requires that record and will not
infer successful cleanup from absent processes alone. No run history, seal,
supervision journal or ledger record was edited manually. A second tier run is
not safe through the current supported route while this run remains unresolved.

The first run was later recovered and a full rerun completed; see below.

## Owner-authorized gate maintenance and completed rerun

With owner authorization, gate recovery was extended so that a missing
`step-cleanup` record is accepted only when (a) it belongs to the final
dispatched step, (b) that step's recorded supervisor is proven stopped, and (c)
either the host boot ID changed, or a complete same-user `/proc` scan finds no
live process that started at or after the lost supervisor (excluding only the
recovery process and its ancestor chain). Any unreadable same-user process keeps
the run unresolved. This over-approximation fails closed when unrelated newer
processes exist. Recovery records `cleanupRecordMissing: true` and a distinct method.

Revision history: a first version used the inherited `UNIFIED_TASK_ID`
environment marker as the containment signal. Completion review correctly found
that registered workloads can launch children with a sanitized environment, so
the marker cannot prove containment; it was replaced by the start-time scan.
Regression tests: a real supervisor stand-in launches a detached, empty-environment
child and is SIGKILLed — recovery stays blocked while the child lives; a missing
cleanup record for an earlier step stays unresolved; a `cleanupComplete: false`
record stays unresolved.

- Recovery of `cef89b81-239f-45cf-b4c3-8fbcbe97e7a9` was performed with the first
  (marker-based) version and recorded **INCOMPLETE** (not PASS). Supplementary
  observation afterwards: every live same-user process started after that run's
  lost supervisor was identified as editor or host infrastructure (TypeScript
  language server and its tsserver/typings children, the VNC display server,
  window manager, and agent shells); none belonged to the `clerk-release-contract`
  workload. Under the final start-time rule this recovery would have stayed
  blocked by those unrelated processes.
- Subsequent bound `test-standard` runs (revision 1) on the final gate code passed
  all eight steps: typecheck, storage-lint, port-reference-scan,
  storage-lint-contract, unit-tests (437 tests: 436 passed, 0 failed, 1 skipped),
  clerk-release-contract, vite-hmr-tests and manifest-parity. The authoritative
  final run is the latest bound run in this task's gate history, executed after
  this document revision so its target fingerprint includes it.

**Overall validation: PASS** for the bound `test-standard` tier on this checkout.
R1–R3 are satisfied here. The owner-reported managed installer environment
(`5.7.3` lock, heap failure) was not reproduced and remains separately
unverified. No package-policy bypass, heap increase, baseline waiver or Task #1243
change was made.
