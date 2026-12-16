# Port Authority Runtime Hygiene

## Current readiness

Canonical Port Authority runtime controls (`standing-quiescent-recovery`, pin
`7d1a118513773befa92239e1d88cbcda14c967e2b86aeff110d403e4cc313722`) are active
in `scripts/`. See `docs/validation/port-authority-migration.md` and
`docs/validation/port-authority-adoption.json` for full caller mappings and
acceptance evidence.

- Read-only port inventory (`scripts/free-ports.mjs`): **CORE_VERIFIED**
- Managed startup & smoke lifecycle (`scripts/dev-supervisor.mjs`, `scripts/startup-smoke.sh`): **CORE_VERIFIED**
- Non-reclaim version-2 serialization (`scripts/validation-lock.mjs --advanced`): **ADVANCED_VERIFIED**
- Standing quiescent recovery (`scripts/recover-lock.mjs`): **INSTALLED**
- Live reclaim of pre-existing listeners (`scripts/host-capabilities.mjs`): **NOT_ENABLED**

## Audit record

The project has one Express/Vite application service, one PostgreSQL pool,
Playwright browser tests, and no separate worker service. The application uses
`PORT` (5000 in development); startup smoke tests use an isolated `SMOKE_PORT`
(default 5001). Ports 23636–23638 are configured by Replit and have no
project-owned listener or validation target.

The app workflow is the only project workflow that must remain long-lived.
Validation, e2e, lint, typecheck, and schema checks are on-demand registered
commands, not background workflows. A single PostgreSQL pool error listener is
installed in `server/db.ts`, and health probes verify `/api/healthz` (HTTP 200,
JSON `{ "ok": true }`, no unexpected redirects).

## Ownership rules

- `scripts/free-ports.mjs` is **read-only port inventory** by default. It
  requires explicit ports (1–65535), rejects `NODE_ENV=production` and
  `REPLIT_DEPLOYMENT=1` (while admitting `REPLIT_ENVIRONMENT=production` on
  development workspaces), never signals pre-existing listeners, and returns
  `FREE` (0), `INVALID`/`PROHIBITED` (2), `PROTECTED_BUSY`/`SKIPPED` (3), or
  `UNKNOWN` (4). Live reclaim remains disabled (`scripts/host-capabilities.mjs`
  throws unavailable).
- `scripts/dev-supervisor.mjs` and `scripts/startup-smoke.sh` check target
  ports with `node scripts/free-ports.mjs --dry-run <port>`, manage only their
  own child server process groups with bounded `SIGTERM` -> `SIGKILL` shutdown,
  and confirm real `/api/healthz` JSON health before reporting ready.
- `scripts/validation-lock.mjs` is the only validation lease engine (legacy
  `scripts/serial-lock.mjs` is retired). Active callers (`scripts/run-tier.mjs`,
  `npm run test:e2e`, `npm run verify:managed-clerk-release`, and
  `scripts/verify-published-release.mjs`) use the `--advanced` non-reclaim
  profile for their named resources (`validation`, `e2e-port`,
  `managed-clerk-release`), priorities 1–9, and verified v2 ancestor reentry
  (`VALIDATION_LOCK_CONTEXT_*`), with explicit finite `VALIDATION_LOCK_TIMEOUT_MS`
  and `VALIDATION_LOCK_MAX_HOLD_MS` limits and an independent IPC watchdog.
- `scripts/recover-lock.mjs` is the standing, owner-authorized recovery route
  for proven-quiescent retained v2 leases. It never signals processes or deletes
  files; it quarantines proven-quiescent lease artifacts into
  `<lock dir>/lock-recovery/<timestamp>-<name>/` with `recovery.json` and
  blocks (`BLOCKED`, exit 4) on live, unknown, or corrupt state.
- `scripts/port-reference-scan.mjs` enforces that executable source files do
  not hardcode service ports.

## Capability checklist

| Capability | Readiness | Evidence |
|---|---|---|
| Read-only port inventory & production guards | `CORE_VERIFIED` | `scripts/free-ports.mjs`, `scripts/port-authority-test.mjs` |
| Managed dev supervisor & startup smoke lifecycle | `CORE_VERIFIED` | `scripts/dev-supervisor.mjs`, `scripts/startup-smoke.sh`, `scripts/__tests__/dev-supervisor.test.mjs`, `scripts/__tests__/github-actions-empty-database.test.mjs` |
| Version-2 lease exclusion, watchdog & descendant cleanup | `ADVANCED_VERIFIED` | `scripts/validation-lock.mjs`, `server/__tests__/ci-serial-lock.test.ts` |
| Named resources, advisory priorities & verified v2 reentry | `ADVANCED_VERIFIED` | `scripts/run-tier.mjs`, `scripts/ci-collision-test.mjs`, `server/__tests__/ci-serial-lock.test.ts` |
| Standing proven-quiescent lease recovery | `INSTALLED` | `scripts/recover-lock.mjs`, `server/__tests__/ci-serial-lock.test.ts` |
| Live reclaim of pre-existing listeners | `NOT_ENABLED` | `scripts/host-capabilities.mjs` (deliberately unavailable), `scripts/port-authority-test.mjs` |
| Backend-reaching JSON health checks | `CORE_VERIFIED` | `/api/healthz` checks in `dev-supervisor.mjs`, `startup-smoke.sh`, and Playwright |
| Source port-reference scanning | `CORE_VERIFIED` | `scripts/port-reference-scan.mjs` |
