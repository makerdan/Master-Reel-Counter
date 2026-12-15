# Git Workflow Skill Setup and Baseline Health Review

## Summary

Installed the canonical `git-workflow` skill and applied its non-destructive initial setup to project instructions, `.gitignore`, and `.github/dependabot.yml`. No legacy tracked files were untracked, no Git history was rewritten, and no remote GitHub repository settings or branches were mutated.

## Canonical Skill Installation

- **Status:** `PASS`
- **Canonical path:** `.agents/skills/git-workflow/SKILL.md`
- **Source archive:** `attached_assets/git-workflow_(12.13.2026)_1797364586117.zip` (`SKILL.md`, 23,522 bytes)
- **Verified SHA-256:** `a75359cd0241fd65bb140845a2789d0853c43bf228c3a24391f31c95272cd908`
- **Runtime mirrors:** `.local/custom_skills` was not edited and no skill mirrors were created.
- **Project instructions:** Added `## Git Workflow` to `AGENTS.md` referencing `.agents/skills/git-workflow/SKILL.md` alongside Failure Gate Unified, Regression Guard, and CI Validation Parity without adding new Git hooks, daemons, scheduled scans, validation tiers, or duplicate CI workflows.

## Idempotent Setup Checks

### `.gitignore` exclusions
- **Status:** `PASS`
- **SHA-256:** `abe4bb0a9738623c036d0198917fe7e84f0279e4e2f5770ede339b785913dd8e`
- **Merged rules:** `/uploads/`, `/screenshots/`, `/backups/`, `*.[zZ][iI][pP]`, `.[eE][nN][vV]`, `.[eE][nN][vV].*`, `*.[eE][nN][vV]`, and `*.[eE][nN][vV].*`.
- **Preserved rules:** All pre-existing entries, private-state ignores (`.agents/skills/.workspace-projections/`, `/.local/failure-gate-unified/`, `/.local/fgu-migration/`, `/.local/tasks/`), and historical archive negations (`!docs/validation/archive/legacy-failure-gate/.local/**` and `!docs/validation/archive/legacy-failure-gate/test-results/**`) remain intact. Removed the duplicate `.crash_log.json` line.
- **Verification:** `git check-ignore -q --no-index` confirms exclusion of root runtime paths, case-insensitive `.zip` files, and `.env` variants while leaving `docs/validation/archive/legacy-failure-gate/` negations and non-root `client/src/uploads/` unignored. Pinned and asserted in `scripts/workspace-skill-sync.test.mjs`.

### `.github/dependabot.yml` update grouping
- **Status:** `PASS`
- **Covered ecosystems (non-overlapping):**
  1. `npm` at `/`
  2. `npm` at `/artifacts/mockup-sandbox`
  3. `github-actions` at `/`
- **Preserved settings:** Weekly Monday `09:00` `America/Chicago` schedule, `open-pull-requests-limit: 10`, and independent `security-patches` group (`applies-to: security-updates`, `patterns: ["*"]`, `update-types: [patch]`) on `npm` blocks.
- **Added version-update groups:** `weekly-compatible` (`minor`, `patch`) and `weekly-majors` (`major`) across all three update blocks so routine updates batch into reviewable weekly PRs while keeping major upgrades separate.
- **Excluded local shims:** `vendor/picomatch-v2-compat/package.json` and `vendor/picomatch-v4-compat/package.json` are local vendored shims without lockfiles and are intentionally excluded from Dependabot.
- **Verification:** Structural YAML and group contract asserted in `scripts/__tests__/github-actions-workflow.test.mjs`.

## Legacy Tracked-File Inventory and Backup Verification

Updated on 2026-12-15 against `HEAD` (`70a963ebd1d212e312befb7a0b067cb60ae7d250`, after commit `19bdab85e693b2bd61db55d0e6788297c8fd82af` removed the 326 legacy files from the Git index without rewriting history or deleting local disk copies):

| Category | Tracked Count | Current Tracked Size | Local Disk Count | Status | Notes |
|---|---:|---|---:|---|---|
| `uploads/` | 0 | 0 | 321 (~1.3 GB) | `PASS` | Consumer audit found 123/321 referenced by the production database and 247/321 referenced by the development database, with 0/321 originally in App Storage. With explicit owner approval (2026-12-15), all 321 local files were uploaded to Replit App Storage (`.private/uploads/`) and verified 321/321 by byte size (890 total objects under `.private/uploads/`). All 321 remain untracked in Git, ignored by `.gitignore`, and preserved on local disk. |
| `screenshots/` | 0 | 0 | 5 (~108 KB) | `PASS` | All 5 files (`screenshots/clerk-sign-in-preview-fixed.jpg`, `screenshots/clerk-sign-in-preview.jpg`, `screenshots/task-646-preview-sign-in-final.jpg`, `screenshots/task-646-preview-sign-in-schema-current.jpg`, `screenshots/task-646-preview-sign-in.jpg`) remain untracked in Git, ignored by `.gitignore`, and preserved on local disk with explicit owner approval (2026-12-15). Note: `docs/validation/clerk-repair-review-2026-09-14.md` retains a historical text reference to `screenshots/task-646-preview-sign-in-final.jpg`. |
| `backups/` | 0 | 0 | 0 | `PASS` | No tracked files. |
| `*.zip` (case-insensitive) | 0 | 0 | 0 tracked | `PASS` | No tracked ZIP archives (`attached_assets/*.zip` are untracked local uploads). |
| `.env` / `*.env*` (case-insensitive) | 0 | 0 | 0 tracked | `PASS` | No tracked environment files. |

Other Git checkouts pulling past `19bdab85` will no longer receive tracked copies of `uploads/` or `screenshots/`; runtime `/uploads/:filename` requests are now backed by Replit App Storage for all 321 legacy uploads as well as newer uploads. Git history was not rewritten; older commits still retain historical blobs.

## Remote GitHub Prerequisites and Sync Status

Inspected via read-only `gh api --hostname github.com repos/makerdan/Master-Reel-Counter` and `git ls-remote --exit-code --heads origin refs/heads/main` on 2026-12-15 (updated after owner-authorized enablement of secret scanning and Push Protection and owner-authorized push of `main` to `origin/main` on 2026-12-15):

| Check | Observed Value | Status | Next Action |
|---|---|---|---|
| Repository | `makerdan/Master-Reel-Counter` (`visibility: public`, `default_branch: main`) | `PASS` | Read-only metadata confirmed; visibility unchanged. |
| Dependabot security updates | `enabled` | `PASS` | Active on GitHub. Note: GitHub reported 11 open Dependabot alerts on `main` (5 high, 5 moderate, 1 low) upon push. |
| GitHub secret scanning | `enabled` | `PASS` | Enabled with explicit owner approval on 2026-12-15 and verified via live read-only `gh api`. |
| GitHub Push Protection | `enabled` | `PASS` | Enabled with explicit owner approval on 2026-12-15 and verified via live read-only `gh api`. |
| Secret scanning non-provider patterns / validity checks | `disabled` | `ACTION REQUIRED` | Optional hardening not enabled under the current scope; requires separate owner authorization if desired later. |
| Branch sync (`main` vs `origin/main`) | Local `main` at `b23b6857fe5c0a2d7f73e805074f5221bcf4ca9f` vs `origin/main` at `b23b6857fe5c0a2d7f73e805074f5221bcf4ca9f` (`0` local-only, `0` remote-only) | `PASS` | Audited all 411 outgoing commits (`9930bd45..b23b6857`, 8,466 unique blobs: 0 ZIP archives, 0 `.env`/key files, 0 real credentials; 31 test-fixture hits verified synthetic; 2 historical 652-byte test avatars already untracked before `HEAD`). Pushed with explicit owner approval under Push Protection and verified live via `git ls-remote`. Note: this documentation update commit will create 1 new local commit until the next session sync. |

## Validation Reference

- **Initial setup Failure Gate Unified Task ID:** `d1d62953-49ad-429b-808c-b18a22732a91` (Revision 1, `test-standard`)
- **Legacy uploads/screenshots backup & untracking Failure Gate Unified Task ID:** `74623cec-feab-4ed2-bdfc-4fd83c3161fc` (Revision 1, `test-standard`)
- **Bound tier (initial setup & legacy untracking):** `test-standard` (`typecheck`, `storage-lint`, `port-reference-scan`, `storage-lint-contract`, `unit-tests`, `clerk-release-contract`, `vite-hmr-tests`, `validation-contracts`, `manifest-parity`)
- **Additional contract checks:** `npm run test:workspace-skill` (`scripts/workspace-skill-sync.test.mjs`), `git ls-files`, `git check-ignore`, and App Storage byte-size verification
- **Secret scanning & Push Protection update Failure Gate Unified Task ID:** `40b62d06-d50f-4bf6-91bf-b6f3d2817122` (Revision 1, `test-fast`)
- **Bound tier (remote security settings & doc update):** `test-fast` (`typecheck`, `storage-lint`, `storage-lint-contract`) plus live read-only `gh api --hostname github.com repos/makerdan/Master-Reel-Counter` verification
- **Branch sync under Push Protection Failure Gate Unified Task ID:** `5b1952b3-8e59-4102-9cce-018e1780542f` (Revision 1, `test-fast`)
- **Bound tier (authorized `origin/main` push & doc update):** `test-fast` (`typecheck`, `storage-lint`, `storage-lint-contract`) plus outgoing 411-commit audit, `git push --no-follow-tags origin b23b6857fe5c0a2d7f73e805074f5221bcf4ca9f:refs/heads/main`, live `git ls-remote --exit-code --heads origin refs/heads/main`, and `git rev-list --left-right --count` verification
- **Pre-existing ignored baselines:** None (`docs/validation/failure-baseline.json` has 0 ignored records).
