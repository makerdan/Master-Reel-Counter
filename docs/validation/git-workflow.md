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

## Deferred Legacy Tracked-File Inventory (Read-Only)

Observed via `git ls-files` against baseline `b78e609d33e1b16adfd5d83a5808b1229d14ecd4`:

| Category | Tracked Count | Current Tracked Size | Status | Notes |
|---|---:|---|---|---|
| `uploads/` | 321 | ~1.3 GB | `ACTION REQUIRED` | Deferred. Do not run `git rm --cached` without explicit file-specific owner permission and consumer/recovery verification (fresh checkouts, older deployments, App Storage backup confirmation). |
| `screenshots/` | 5 | ~108 KB | `ACTION REQUIRED` | Deferred (`screenshots/clerk-sign-in-preview-fixed.jpg`, `screenshots/clerk-sign-in-preview.jpg`, `screenshots/task-646-preview-sign-in-final.jpg`, `screenshots/task-646-preview-sign-in-schema-current.jpg`, `screenshots/task-646-preview-sign-in.jpg`). Confirm whether any docs/evidence reference them before untracking or moving. |
| `backups/` | 0 | 0 | `PASS` | No tracked files. |
| `*.zip` (case-insensitive) | 0 | 0 | `PASS` | No tracked ZIP archives (`attached_assets/*.zip` are untracked local uploads). |
| `.env` / `*.env*` (case-insensitive) | 0 | 0 | `PASS` | No tracked environment files. |

## Remote GitHub Prerequisites and Sync Status (Read-Only)

Inspected via read-only `gh api --hostname github.com repos/makerdan/Master-Reel-Counter` and `git ls-remote --exit-code --heads origin refs/heads/main` on 2026-12-15:

| Check | Observed Value | Status | Next Action |
|---|---|---|---|
| Repository | `makerdan/Master-Reel-Counter` (`visibility: public`, `default_branch: main`) | `PASS` | Read-only metadata confirmed. |
| Dependabot security updates | `enabled` | `PASS` | Active on GitHub. |
| GitHub secret scanning | `disabled` | `ACTION REQUIRED` | Eligible on public repository; requires explicit owner authorization to enable in repository settings. |
| GitHub Push Protection | `disabled` | `ACTION REQUIRED` | Eligible on public repository; requires explicit owner authorization to enable in repository settings. |
| Secret scanning non-provider patterns / validity checks | `disabled` | `ACTION REQUIRED` | Optional hardening alongside secret scanning if authorized by owner. |
| Branch sync (`main` vs `origin/main`) | Local `main` at `b78e609d33e1b16adfd5d83a5808b1229d14ecd4` vs `origin/main` at `9930bd45c382afd188c0845c60e63487a166133d` (`+403` local-only, `0` remote-only) | `BLOCKED` | Pushing unrelated local commits is out of scope for this task; deliver via normal task merge and authorized session sync. |

## Validation Reference

- **Failure Gate Unified Task ID:** `d1d62953-49ad-429b-808c-b18a22732a91` (Revision 1)
- **Bound tier:** `test-standard` (`unit-tests` including `scripts/__tests__/github-actions-workflow.test.mjs`, plus `validation-contracts` and all registered `test-standard` steps)
- **Additional contract check:** `npm run test:workspace-skill` (`scripts/workspace-skill-sync.test.mjs`)
- **Pre-existing ignored baselines:** None (`docs/validation/failure-baseline.json` has 0 ignored records).
