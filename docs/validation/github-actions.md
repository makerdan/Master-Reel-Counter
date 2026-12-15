# GitHub Actions application validation

This document records the repository-level GitHub Actions validation contract for
Master Reel Counter under the build-aware `install-github-actions` skill and
`ARCHITECTURE (Unified Light)` (2026-10-26, §§1–6 and 9).

## Repository visibility and observed remote state

- **Repository:** `makerdan/Master-Reel-Counter`
- **Visibility (read-only GitHub evidence):** **public** (satisfies the
  unrestricted public path of the mandatory visibility gate).
- **Default branch (observed remote state):** `main` at `9930bd45`,
  `protected: false` (no active branch protection or required-check policy
  observed remotely).
- **Local vs. remote boundary:** Workflow edits in this repository are local
  until pushed to GitHub. YAML presence does not prove remote workflow
  activation, passing remote runs, or enforced branch protection.

## Local-to-remote coverage

| Canonical local check | Exact remote command / job | Coverage | Event scope | Evidence |
|---|---|---|---|---|
| `node --test scripts/__tests__/github-actions-workflow.test.mjs` | `.github/workflows/validation.yml` → `validate` (`Check workflow contract`) and `npm run ci` (`unit-tests`) | direct (preflight + unit suite) | `pull_request`, `push` (`main`), `merge_group`, `workflow_dispatch` | local observed; remote unrun for local edits |
| `NODE_ENV=production npm run build` + fresh `dist/` verification | `.github/workflows/validation.yml` → `validate` (`Build production bundle and verify fresh artifacts`) | direct | `pull_request`, `push` (`main`), `merge_group`, `workflow_dispatch` | local observed; remote unrun for local edits |
| `node --test scripts/__tests__/github-actions-empty-database.test.mjs` | `.github/workflows/validation.yml` → `validate` (`Verify blank-database startup and test authentication`) and `npm run ci` (`startup-smoke-boundaries`) | direct | `pull_request`, `push` (`main`), `merge_group`, `workflow_dispatch` | local observed; remote unrun for local edits |
| `npm run ci` (`npm run test-heavy`, 20 manifest steps including typecheck, storage lint, port scan, unit tests, contract suites, Vite HMR recovery, serial lock, port authority, reentrancy, collision smoke, and 4-shard Playwright Chromium + mobile-Chromium E2E) | `.github/workflows/validation.yml` → `validate` (`Run canonical validation`) → `Validation result` aggregator | direct | `pull_request`, `push` (`main`), `merge_group`, `workflow_dispatch` | local `test-standard` + build observed; remote unrun for local edits |
| `npm audit --audit-level=high` | `.github/workflows/dependency-audit.yml` → `audit` (`Audit locked dependencies`) | direct (single owner; not duplicated in `docs/validation/manifest.json`) | `pull_request`, `merge_group`, `schedule` (weekly Monday 08:17 UTC), `workflow_dispatch` | local contract verified; remote unrun for local edits |
| `npm run verify:managed-clerk-published` | `.github/workflows/managed-clerk-release.yml` → `require-trusted-main` → `verify-managed-clerk` | direct | `workflow_dispatch` only (`refs/heads/main`, `environment: production`) | contract verified; requires manual dispatch with production env |
| `npm run release:build` (`scripts/build-and-verify-release.sh`) | None in PR CI | intentional production-only gap | N/A in PR CI (Replit `[deployment]` build command) | requires live managed-Clerk candidate credentials, TLS proxy for `master-reel-counter-ai.replit.app`, and release smoke DB; excluded from PR CI to avoid production secrets |
| `artifacts/mockup-sandbox` (`vite build`) | None in CI | non-production exclusion | N/A | design/component preview sandbox artifact; not part of `.replit` `[deployment]` `build`/`run` targets |
| `npm run test-fast`, `npm run test-standard`, `npm run test-standard-plus` | Covered by `npm run ci` (`test-heavy`) except `npm run test:managed-clerk-release-contract` (runs in local `test-standard` / `test-standard-plus`) | indirect / local Failure Gate tiers | local task admission | local observed |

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
- **Caching:** `setup-node` caches npm packages and `actions/cache` caches
  Playwright browser engines (`~/.cache/ms-playwright`) keyed by runner OS,
  architecture, and `package-lock.json`. Build outputs (`dist/`) are never cached.
- **Before/after efficiency note:** Superseded rapid pushes to the same PR now
  cancel older `validation.yml` and `dependency-audit.yml` runs instead of
  queuing full duplicate runs (reducing both wait time and wasted runner
  minutes), while `validation.yml` adds one production bundle step (`npm run build`)
  to close the bundling coverage gap. Exact remote before/after runner minutes
  are **unknown** locally because remote benchmark runs were not triggered.

## Remaining manual GitHub settings

Repository workflow edits do not change remote GitHub settings. The repository
owner must configure or verify these settings in GitHub when ready:

1. Enable branch protection or a repository ruleset on `main` requiring the
   stable `Validation result` check (and optionally `Audit locked dependencies`).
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
