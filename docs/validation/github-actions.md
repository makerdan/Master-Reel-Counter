# GitHub Actions application validation

This document records the repository-level GitHub Actions validation contract for
Master Reel Counter under the build-aware `install-github-actions` skill and
`ARCHITECTURE (Unified Light)` (2026-10-26, §§1–6 and 9).

## Repository visibility and observed remote state

- **Repository:** `makerdan/Master-Reel-Counter`
- **Visibility (read-only GitHub evidence):** **public** (satisfies the
  unrestricted public path of the mandatory visibility gate).
- **Default branch (observed remote state):** `main` at `6a99073e`
  (`6a99073e51bb19915183f3e1f4f4dcc683bc40b8`), `protected: true`.
- **Active branch protection (verified via read-only GitHub API):**
  - `required_status_checks.strict: true`
  - Required checks (GitHub Actions, `app_id: 15368`): `Validation result` and
    `Audit locked dependencies`
  - `allow_force_pushes: false`, `allow_deletions: false`,
    `enforce_admins: false`
- **Observed passing remote runs at `6a99073e`:**
  - `Canonical validation` (`push` to `main`): run `49710076517` (attempt 1) —
    `Validate canonical contract` (job `153128202354`, `success`, ~8m18s) and
    `Validation result` (job `153132059182`, `success`, 4s).
  - `Dependency security audit` (`workflow_dispatch` on `main`): run
    `49711366008` (attempt 1) — `Audit locked dependencies` (`success`, ~18s).
- **Local vs. remote boundary:** Documentation-only edits after `6a99073e`
  trigger a new push run once pushed; YAML presence alone never proves remote
  activation, passing runs, or enforced branch protection.

## Local-to-remote coverage

| Canonical local check | Exact remote command / job | Coverage | Event scope | Evidence |
|---|---|---|---|---|
| `node --test scripts/__tests__/github-actions-workflow.test.mjs` | `.github/workflows/validation.yml` → `validate` (`Check workflow contract`) and `node scripts/run-ci-portable.mjs` (`unit-tests`) | direct (preflight + unit suite) | `pull_request`, `push` (`main`), `merge_group`, `workflow_dispatch` | observed remote pass (`49710076517` at `6a99073e`) + local |
| `NODE_ENV=production npm run build` + fresh `dist/` verification | `.github/workflows/validation.yml` → `validate` (`Build production bundle and verify fresh artifacts`) | direct | `pull_request`, `push` (`main`), `merge_group`, `workflow_dispatch` | observed remote pass (`49710076517` at `6a99073e`) + local |
| `node --test scripts/__tests__/github-actions-empty-database.test.mjs` | `.github/workflows/validation.yml` → `validate` (`Verify blank-database startup and test authentication`) and `node scripts/run-ci-portable.mjs` (`startup-smoke-boundaries`) | direct (isolated pre-push + manifest step) | `pull_request`, `push` (`main`), `merge_group`, `workflow_dispatch` | observed remote pass (`49710076517` at `6a99073e`) + local |
| Portable `test-heavy` checks (19 of 20 manifest steps: `startup-smoke`, `startup-smoke-boundaries`, `schema-check`, `migration-contract`, `release-schema-contract`, `workspace-skill-contract`, `typecheck`, `storage-lint`, `port-reference-scan`, `storage-lint-contract`, `unit-tests`, `vite-hmr-recovery-tests`, `validation-contracts`, `unified-gate-contract`, `serial-lock-tests`, `port-authority-tests`, `manifest-parity`, `nested-tier-regression`, `collision-smoke`) | `.github/workflows/validation.yml` → `validate` (`Run canonical validation`: `node scripts/run-ci-portable.mjs`) → `Validation result` aggregator | direct (secret-free portable manifest runner) | `pull_request`, `push` (`main`), `merge_group`, `workflow_dispatch` | observed remote pass (`49710076517` at `6a99073e`) |
| `npm run test:managed-clerk-release-contract` (`clerk-release-contract`, 5 portable files from `test-standard` / `test-standard-plus`) | `.github/workflows/validation.yml` → `validate` (`Run canonical validation`: `node scripts/run-ci-portable.mjs`, step 20) → `Validation result` | direct | `pull_request`, `push` (`main`), `merge_group`, `workflow_dispatch` | observed remote pass (`49710076517` at `6a99073e`) + local |
| `browser-tests` (`node scripts/run-browser-tests.mjs` / `npm run test:e2e`, `test-heavy` step 20) | None in PR CI (explicitly excluded by `scripts/run-ci-portable.mjs`) | intentionally local-only | N/A in GitHub Actions PR CI (runs locally via `npm run test-heavy` / `npm run test:e2e`) | `tests/global-setup.ts` calls the live Clerk Backend API; excluded from untrusted PR CI to preserve zero-secret PR security (owner-approved) |
| `npm audit --audit-level=high` | `.github/workflows/dependency-audit.yml` → `audit` (`Audit locked dependencies`) | direct (single owner; not duplicated in `docs/validation/manifest.json`) | `pull_request`, `merge_group`, `schedule` (weekly Monday 08:17 UTC), `workflow_dispatch` | observed remote pass (`49711366008` at `6a99073e`) |
| `npm run verify:managed-clerk-published` | `.github/workflows/managed-clerk-release.yml` → `require-trusted-main` → `verify-managed-clerk` | direct | `workflow_dispatch` only (`refs/heads/main`, `environment: production`) | contract verified; requires manual dispatch with production env |
| `npm run release:build` (`scripts/build-and-verify-release.sh`) | None in PR CI | intentional production-only gap | N/A in PR CI (Replit `[deployment]` build command) | requires live managed-Clerk candidate credentials, TLS proxy for `master-reel-counter-ai.replit.app`, and release smoke DB; excluded from PR CI to avoid production secrets |
| `artifacts/mockup-sandbox` (`vite build`) | None in CI | non-production exclusion | N/A | design/component preview sandbox artifact; not part of `.replit` `[deployment]` `build`/`run` targets |
| `npm run test-fast`, `npm run test-standard`, `npm run test-standard-plus` | All portable steps covered by `node scripts/run-ci-portable.mjs` in `validation.yml` | indirect / local Failure Gate tiers | local task admission | observed remote pass (`49710076517`) + local `test-standard` pass |

## Production build target mapping

Production targets are traced from `.replit` (`[deployment]`), `package.json`,
`script/build.ts`, and `vite.config.ts`:

- **Production bundle (`NODE_ENV=production npm run build`):** Runs `tsx script/build.ts`,
  which removes `dist/`, builds the React/Vite client into `dist/public/`
  (`dist/public/index.html` and `dist/public/assets/*`), and bundles the Express
  server entrypoint `server/index.ts` into `dist/index.cjs` via esbuild.
  Running with `NODE_ENV=production` disables dev-only Replit Vite plugins and
  verifies bundling without any production secrets.
- **Fresh-artifact check:** `validation.yml` clears `dist/` before building and
  asserts that `dist/index.cjs`, `dist/public/index.html`, and at least one
  non-empty file under `dist/public/assets/` are freshly produced.
- **Documented production-only gap (`npm run release:build`):** `.replit`
  configures `[deployment].build = ["npm", "run", "release:build"]`, which wraps
  `npm run build` with live managed-Clerk release-candidate verification against
  a temporary release smoke database and HTTPS proxy. That wrapper cannot run
  safely in untrusted PR CI without production credentials and is intentionally
  excluded from `validation.yml`.
- **Non-production exclusion (`artifacts/mockup-sandbox`):** Standalone component
  preview sandbox not deployed by `.replit` `[deployment]`.

## Event scopes, routing, and security

- **Single-owner routing:**
  - `.github/workflows/validation.yml` owns canonical validation and production
    bundling on `pull_request`, `push` to `main`, `merge_group`, and
    `workflow_dispatch`. Feature-branch `push` triggers are intentionally omitted
    to avoid duplicate runs alongside `pull_request`.
  - `.github/workflows/dependency-audit.yml` owns `npm audit --audit-level=high`
    on `pull_request`, `merge_group`, weekly `schedule`, and `workflow_dispatch`
    (no duplicate `push` trigger, and no audit step in `docs/validation/manifest.json`).
  - `.github/workflows/managed-clerk-release.yml` owns published production
    Clerk verification via manual `workflow_dispatch` restricted to
    `refs/heads/main` and `environment: production`.
- **Fail-closed required aggregator:** `validation.yml` exposes the stable
  `Validation result` job (`if: ${{ always() }}`, `needs: [validate]`), which
  exits non-zero on failure, cancellation, or skip.
- **Least privilege and pinning:** All workflows and jobs declare
  `permissions: { contents: read }`. Every third-party action is pinned to an
  immutable 40-character commit SHA. PR workflows use zero production secrets
  and only clearly synthetic test-only environment values.

## Concurrency and efficiency

- **Event-scoped PR-only cancellation:**
  - `validation.yml` uses group
    `canonical-validation-${{ github.workflow }}-${{ github.event_name }}-${{ github.event.pull_request.number || github.ref }}`
    with `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`.
  - `dependency-audit.yml` uses group
    `dependency-audit-${{ github.workflow }}-${{ github.event_name }}-${{ github.event.pull_request.number || github.ref }}`
    with `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`.
  - `managed-clerk-release.yml` retains `group: managed-clerk-production-release`
    and `cancel-in-progress: false`.
  - This cancels only superseded `pull_request` runs on the same PR while never
    cancelling `push` to `main`, `merge_group`, `schedule`, `workflow_dispatch`,
    or release runs.
- **Caching and runner setup:** `setup-node` caches npm packages and
  `actions/cache` caches Playwright Chromium (`~/.cache/ms-playwright`, key
  `playwright-chromium-${{ runner.os }}-${{ runner.arch }}-${{ hashFiles('package-lock.json') }}`,
  needed for `vite-hmr-recovery-tests`; unused WebKit installation is omitted).
  Dependencies install via `npm ci --ignore-scripts --no-audit --no-fund`,
  followed by a scoped `npm rebuild better-sqlite3` step for the local SQLite
  addon used by `validation-contracts` / `unified-gate-contract`, and
  `poppler-utils` (`pdfinfo`) for PDF unit tests. Build outputs (`dist/`) are
  never cached.
- **Before/after efficiency note:** Superseded rapid pushes to the same PR now
  cancel older `validation.yml` and `dependency-audit.yml` runs instead of
  queuing full duplicate runs. Observed passing wall times on `6a99073e`:
  `Canonical validation` completed in ~8m29s (run `49710076517`) and
  `Dependency security audit` completed in ~18s (run `49711366008`).

## Remaining manual GitHub settings

Branch protection on `main` is already enabled and verified (`protected: true`,
requiring `Validation result` and `Audit locked dependencies` with
`strict: true`, `allow_force_pushes: false`, `allow_deletions: false`,
`enforce_admins: false`). The repository owner only needs to configure or verify
these optional settings when ready:

1. Decide whether to enable `enforce_admins: true` or required pull-request
   review approvals on `main` (currently `enforce_admins: false` and
   `required_pull_request_reviews: null` so the owner can administer `main`
   directly).
2. Verify whether GitHub Merge Queue is desired; `merge_group` triggers are
   already wired and non-cancellable.
3. Ensure the `production` GitHub environment defines `PRODUCTION_BASE_URL`,
   `PRODUCTION_DEPLOYMENT_ID`, `CLERK_PUBLISHABLE_KEY`, and
   `VITE_CLERK_PUBLISHABLE_KEY` before manually dispatching
   `managed-clerk-release.yml`.

## Historical archive

Old activation records, run IDs, and task decisions are preserved in
[the historical report](archive/legacy-failure-gate/docs/validation/github-actions.md).
They are not proof that a current remote revision passed.
