# Port Authority Runtime Activation Report

## Outcome

**Canonical Port Authority runtime controls activated and verified on this host.**
The pinned `standing-quiescent-recovery` package
(`7d1a118513773befa92239e1d88cbcda14c967e2b86aeff110d403e4cc313722`) remains
untouched under `.agents/skills/port-authority/`, and its five canonical runtime
modules are installed in `scripts/`:

- `scripts/free-ports.mjs` — read-only port inventory (`REPLIT_ENVIRONMENT=production`
  admitted; `NODE_ENV=production` and `REPLIT_DEPLOYMENT=1` denied)
- `scripts/validation-lock.mjs` — version-2 cooperative validation lease with
  independent IPC watchdog, monotonic budgets, and descendant cleanup
- `scripts/recover-lock.mjs` — standing proven-quiescent lease recovery
  (quarantines to `lock-recovery/` with `recovery.json`, never signals or deletes)
- `scripts/runtime-environment.mjs` — production guard and bounded JSON/host helpers
- `scripts/host-capabilities.mjs` — deliberately unavailable default adapter
  (live reclaim remains `NOT_ENABLED`)

Legacy `scripts/serial-lock.mjs` has been retired after migrating all active
callers and regression suites to `scripts/validation-lock.mjs`.

Historical archive and prior staged snapshots remain preserved under
`docs/validation/archive/port-authority/2026-10-24/`,
`docs/validation/archive/standing-recovery/`, and
`docs/validation/port-authority-revisions/`. Adoption metadata is recorded in
`docs/validation/port-authority-adoption.json`.

## Caller/resource mapping

| Control / caller | Active runtime wiring | Effective limits | Readiness |
|---|---|---|---|
| `scripts/dev-supervisor.mjs` | `node scripts/free-ports.mjs --dry-run <port>`; manages only its own detached child process group with bounded TERM/KILL shutdown and verifies `/api/healthz` JSON `{ ok: true }` | `DEV_STARTUP_TIMEOUT_MS` (30s), `DEV_STOP_GRACE_MS` (3s), `DEV_STOP_KILL_MS` (5s) | `CORE_VERIFIED` |
| `scripts/startup-smoke.sh` | `node scripts/free-ports.mjs --dry-run <port>`; runs smoke server in its own `setsid` process group with bounded cleanup and verifies `/api/healthz` HTTP 200 JSON `{ ok: true }` with `--max-redirs 0` | `SMOKE_TIMEOUT` (20s), `SMOKE_DB_TIMEOUT` (10s) | `CORE_VERIFIED` |
| `scripts/run-tier.mjs` | `node scripts/validation-lock.mjs --advanced --resource validation --priority 1..3 -- node scripts/run-tier.mjs --execute <tier>`; forwards only same-resource `VALIDATION_LOCK_CONTEXT_*` for verified ancestor reentry | Queue `VALIDATION_LOCK_TIMEOUT_MS` (600000ms), execution `VALIDATION_LOCK_MAX_HOLD_MS` = tier manifest `timeoutMs` (`test-fast` 180s, `test-standard` 480s, `test-standard-plus` 600s, `test-heavy` 3600s) | `ADVANCED_VERIFIED` |
| `package.json` `test:e2e` | `node scripts/validation-lock.mjs --advanced --resource e2e-port --priority 3 -- node scripts/run-typechecked-playwright.mjs` | Queue 600000ms, execution 900000ms | `ADVANCED_VERIFIED` |
| `package.json` `verify:managed-clerk-release` | `node scripts/validation-lock.mjs --advanced --resource managed-clerk-release --priority 3 -- node scripts/run-typechecked-playwright.mjs --config playwright.release.config.ts` | Queue 600000ms, execution 900000ms | `ADVANCED_VERIFIED` |
| `scripts/verify-published-release.mjs` | `node scripts/validation-lock.mjs --advanced --resource managed-clerk-release --priority 3 -- <playwright>` | Queue 600000ms, execution 900000ms | `ADVANCED_VERIFIED` |
| `scripts/recover-lock.mjs` | Standing owner-authorized recovery route for proven-quiescent v2 leases | Read-only `--dry-run` or quarantine move; never signals or deletes | `INSTALLED` |
| `scripts/host-capabilities.mjs` | Unconfigured default adapter; throws `HOST_ATTESTATION_UNAVAILABLE` / `FAILURE_GATE_AUTHORIZATION_UNAVAILABLE` | Live reclaim disabled | `NOT_ENABLED` |

## Per-control readiness

| Control | Readiness | Verification scope |
|---|---|---|
| Read-only port inventory (`scripts/free-ports.mjs`) | `CORE_VERIFIED` | `scripts/port-authority-test.mjs` and live `startup-smoke.sh` / `dev-supervisor.mjs` checks; `REPLIT_ENVIRONMENT=production` admitted, `NODE_ENV=production` and `REPLIT_DEPLOYMENT=1` denied, pre-existing listeners never signaled |
| Managed startup and smoke lifecycle (`dev-supervisor.mjs`, `startup-smoke.sh`) | `CORE_VERIFIED` | `scripts/__tests__/dev-supervisor.test.mjs`, `scripts/__tests__/github-actions-empty-database.test.mjs`, and live `bash scripts/startup-smoke.sh` |
| Non-reclaim version-2 serialization (`validation-lock.mjs --advanced`) | `ADVANCED_VERIFIED` | `server/__tests__/ci-serial-lock.test.ts`, `scripts/ci-collision-test.mjs` (both default and `--non-smoke`), `scripts/__tests__/unified-gate.test.mjs`, and two consecutive `npm run test-standard-plus` runs |
| Standing quiescent recovery (`scripts/recover-lock.mjs`) | `INSTALLED` | Verified in `server/__tests__/ci-serial-lock.test.ts` (same-boot dead-owner, previous-boot, live-owner block, corrupt-lease block); no live production/workspace lease recovery performed |
| Live reclaim of pre-existing listeners (`host-capabilities.mjs`) | `NOT_ENABLED` | Default adapter deliberately throws unavailable; verified fail-closed in `scripts/port-authority-test.mjs` |

## Host acceptance evidence

Content verifier (read-only):

```sh
python3 scripts/check-port-authority-package.py .agents/skills/port-authority
```

Host acceptance route (executed twice consecutively against the final delivered
snapshot with no manual port, process, or lock cleanup between runs):

```sh
npm run test-standard-plus && \
  bash scripts/startup-smoke.sh && \
  npm run test:validation-reentrancy && \
  node scripts/ci-collision-test.mjs
```

Separate independent review: **not selected** (not pending or a blocker).

## Preservation and rollback

All Failure Gate Unified task history, seals, reservations, and baselines are
untouched. No new validation tiers were added and no existing queue or execution
budgets were widened. `.agents/skills/port-authority/` remains byte-for-byte
identical to the pinned `standing-quiescent-recovery` revision.
