# Standing-recovery package maintenance

## Scope and preservation

Owner-authorized package installation and Gate owner-identity maintenance only.
No task was provisioned or updated. No tier, budget, application code, baseline,
caller wiring, live lease, service, database or deployment was changed.

Both canonical packages exactly match their attached ZIP contents, including
all manifest-listed file sizes and SHA-256 hashes. Both new revision snapshots
exactly match the installed packages. The prior complete package snapshots
remain preserved:

| Package | Previous project pin | Selected package pin |
|---|---|---|
| Port Authority | `eed2f79de206ef073f333ad26d541d1096919d3bd445a8fd7b672723f245bc2e` | `7d1a118513773befa92239e1d88cbcda14c967e2b86aeff110d403e4cc313722` |
| Failure Gate Unified | `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b` | `93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525` |

The Port Authority adoption record before this update is archived byte-for-byte
at `archive/standing-recovery/before/port-authority-adoption.json`. Its two
historical 79-test runs are not evidence for the new package.

All five historical Gate revision mappings remain verified and unchanged.
The new Gate pin covers all four normative files. Verification selects the
contract closure by the externally selected pin, not by trusting an editable
package manifest. Older sealed tasks retain their original three-file or
single-file contracts; no task seals or records were rewritten.

## Runtime adaptation

The Gate writer mutex is a SQLite transaction, not a PID lock file. There is
no separate active-token owner file in this implementation. The requested
identity rule is applied to actual attempt owner records and supervised-process
journal records: PID, process start time and available boot ID are written
before supervised work. Recovery accepts a different recorded boot ID as
proof that owner is gone and still requires the existing cleanup evidence.
Same-boot live owners block; legacy records retain PID/start-time behavior.
Recovery remains `INCOMPLETE`, never validation `PASS`.

`unified-runner.md` documents the standing authorization, the current Gate
recovery route, and the exact Port Authority `recover-lock.mjs` command. No
recovery was run on live state. Gate recovery has no reason argument; this
maintenance does not add a new recovery interface or change that interface.

## Lock-script comparison

The named path
`.agents/skills/port-authority-clock-test-repair/scripts/validation-lock.mjs`
does not exist in this checkout. Its preserved attached clock-test-repair ZIP
contains a script with SHA-256
`7d1ac732db42a85bfc6c5a747e24fa293dd398ed9ca4499cd549a751e99bdfe2`.
The new package's lock script has SHA-256
`b84acef317e3ee1d4561a25f9dcf6a071dc844410900462cd7a01e9292a3d863`.
They are **not identical**. This archive comparison is not a claim that the
missing path is installed.

The actual `scripts/serial-lock.mjs` callers were not moved or rewired.
Port Authority recovery accepts version-2 leases, not the legacy serial-lock
record format. The command must not be used indiscriminately on every lock.

## Regression Guard

**Covers:** A four-file contract falsely failing integrity checks, lost historical
contract verification, previous-boot owners blocking legitimate recovery, or live
and legacy owners being incorrectly recovered.

**Test location:** `scripts/__tests__/unified-gate.test.mjs`, including package
closure tamper cases, selected/historical revision checks, actual owner-record
creation, previous-boot recovery, same-boot live-owner denial and legacy recovery.
Port Authority's supplied core, recovery and supervised hardening suites remain
unchanged package fixtures.

**What it checks:** Each normative file is protected independently of the manifest;
historical pins verify; new records contain identity fields; recovery of a dead
owner produces only `INCOMPLETE`; live owners remain unresolved; legacy identity
checks retain their prior behavior.

## Verification

Port Authority core: **12 passed**; recovery: **14 passed**. Two sequential
supervised hardening runs at the same package bytes each reported **78 passed**,
zero failures/skips/cancellations, raw exit 0 and `workloadStopped: true`.
The hardening suite includes the 12 core cases; those counts are not distinct
coverage to sum.

Commands:

```sh
timeout --signal=TERM --kill-after=10s 120s node --test .agents/skills/port-authority/tests/core.test.mjs
timeout --signal=TERM --kill-after=10s 120s node --test .agents/skills/port-authority/tests/recovery.test.mjs
timeout --signal=TERM --kill-after=10s 210s node .agents/skills/port-authority/tests/hardening.test.mjs --supervised
```

The hardening command ran twice sequentially. No manual fixture cleanup occurred
between acceptance runs. All recovery execution was confined to private fixtures.

Gate verification:

| Check | Actual result |
|---|---|
| Initial focused owner/contract checks | 6 passed; 54 excluded by the diagnostic name filter |
| Initial complete main/retry/summary run | 92 passed, 1 failed, zero skipped; exit 1 |
| Corrected predecessor fixture, focused check | 1 passed; 59 excluded by the diagnostic name filter |
| Complete affected main-suite rerun | 68 passed, zero failed/skipped/cancelled; exit 0 |
| Unchanged retry/summary suites in the initial complete run | 25 passed, zero failed/skipped |

The initial failure was an outdated test assumption: the new package's upstream
predecessor need not be an installed project revision. The fixture now uses the
project's preserved previous revision and retains the reference-only integrity
rejection and old-seal checks. The failure was repaired, not waived or classified
as pre-existing. Its original log remains `gate-full.log`; the final affected
suite's evidence is `gate-main-repaired.log`. The unchanged supporting suites'
passing results remain applicable; they were not rerun. Final coverage is
**93 passing tests across the three Gate self-test suites**, not a claim that
the original combined run passed.

```sh
timeout --signal=TERM --kill-after=10s 600s node --test --test-concurrency=1 scripts/__tests__/unified-gate.test.mjs scripts/__tests__/unified-gate-retry.test.mjs scripts/__tests__/unified-gate-summaries.test.mjs
timeout --signal=TERM --kill-after=10s 600s node --test scripts/__tests__/unified-gate.test.mjs
```

The package checker and Gate verification accepted the new pins and all five
historical Gate mappings. All 1,544 captured protected file hashes remained
unchanged, including the task registry, workload manifest, existing serialization
callers and package scripts. `git diff --check` passed. Project instructions now
refer to the four-file Gate contract and distinguish current Port Authority
evidence from the historical migration report.

Execution evidence is retained under the ignored
`generated-artifacts/standing-recovery-maintenance/` directory. These are
maintenance/package checks, not an application-tier PASS, live-recovery
acceptance, worker propagation or production activation.

Separate review was not selected. Existing optional capabilities and caller
activation remain unchanged. No workspace restart, isolated-worker refresh or
publication was performed or claimed.
