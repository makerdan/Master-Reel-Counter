---
name: git-workflow
description: Run lightweight Git checks at the start and end of every implementation task in a Git checkout, including fixes, features, refactors, tests and configuration edits. Also use for Git setup, health reviews, session sync, branching, squash merges, commit identity, tracked file cleanup, Push Protection, Dependabot and production release tags.
---

# Git workflow

Keep useful checkpoints, deliver one reviewable change per branch, and identify exactly what reached GitHub and production. This is an Agent procedure, not an installed hook or scheduler.

## Authority and proportionality — applies to every mode

Reference: **ARCHITECTURE (Unified Light), revision 2026-10-26**, especially §§1–5 (scope and preflight), 6–9 (local blockers, ownership and evidence), 10–12 (simplification and adoption) and 13–14 (stopping). Apply the following compatible guidance directly. If the project selected a copy, consult that revision for project obligations. This reference neither adopts Light project-wide nor requires another file to run this skill.

- During existing preflight compare the selected plan with current code, capabilities, authorization and binding requirements. Reuse completed work. Reconcile stale text through the supported route; present the smallest uncovered material amendment before changing scope or protections. Preserve history, accepted obligations and existing admission, regression and validation contracts. Never silently weaken them.
- Read only relevant custom contracts and required references from the selected canonical `.agents/skills/` source, never a mirror. Use platform skills where applicable, including `pr-delivery` for repository changes and `filesystem-and-git-cleanup` for cleanup. Missing optional guidance does not block unrelated work. If a required capability or authoritative contract is missing, identify the affected action and smallest remedy; do not improvise a substitute or mark it passed.
- Determine authority before acting. Review, planning, installing this definition and editing the skill are not authorization to change repositories. An implementation request covers its established delivery route, not unrelated cleanup, settings, merges, releases or deployment. Apply existing permission once within its scope. An explicit local-only instruction rules out publication. Where authority is missing, ask only for the uncovered decision. Preserve platform approval boundaries, including Replit working-copy approval. Never publish a private copy to bypass them.
- Safety and applicable policy constrain every mode. No force pushes, history rewrites, hard resets, automatic stashes, broad staging, bypassed checks, silent branch replacement or deletion of someone else's work. A required check failure blocks the affected delivery; an unknown result is not a pass. Continue independent authorized work.
- Reuse existing tools, managed storage, runners, suites and evidence for unchanged inputs. No new hooks, daemons, scheduled scans, locks, receipts, databases, duplicate CI, extra validation tiers or independent reviewer by default. Coordinate only actual conflicts. Do not run portfolio audits or scan all history during routine work.

## Select the smallest applicable mode

| Mode | Trigger and scope |
|---|---|
| Initial setup | Explicitly requested setup or remediation, limited to named targets and authorized settings. |
| Pre-task | Before the first implementation edit per checkout, including setup edits. |
| Post-task | After final edits and validation, before sharing; repeat affected checks only if inputs change. |
| Session sync | At each completed implementation task and normal working-session handoff. Reuse an equivalent verified delivery. |
| Release | Authorized production publication or rollback, not every commit or preview. |
| Health review | Read-only by default. Inspect only requested areas and repositories. No edits, fetches changing refs, workflow triggers or settings changes. |

Use the applicable sections together. Discussion and read-only work do not trigger a push. No worktree means no local loop: do not initialize one. If a checkout was expected but is inaccessible, say so rather than reporting it clean.

## Pre-task: establish ownership and baseline

1. From the checkout root run `git --no-optional-locks status --porcelain=v2 --branch --untracked-files=normal`. Use `-z` for programmatic parsing; handle renames, conflicts and unusual paths. Retain the branch, starting SHA, upstream, staged, unstaged and untracked entries in task context only. Cached `branch.ab` is not live evidence. Distinguish unborn branches, detached HEAD, missing upstream and command failures.
2. Identify the intended repository, branch, base and existing PR or managed task. Inspect unmerged entries and Git operation state (merge, rebase, cherry-pick, revert or sequencer). Pause conflicting edits or uncertain targets; never abort another operation. Keep detached work local until a destination is established. Prefer short-lived branches such as `fix/catalog-save` from the intended integration target; respect managed branches and stack parents.
3. Record existing hunks where work overlaps. Preserve staged and unstaged changes separately. Prefer one owner per mutable checkout; use existing isolation when concurrent edits conflict. A local lock cannot coordinate separate clones. Do not switch branches or discard edits to clean up a baseline.
4. On first relevant use, inspect existing ignore coverage, runtime locations, tracked-file conventions and dependency manifests/configuration. Use available project guidance and current evidence, not a new installation flag. Missing configuration is a setup candidate, not permission to install. Recheck affected conventions when manifests, paths, ignore rules, workflows or settings change. Reserve unrelated remote inventory for setup or review.

## Post-task: isolate the intended change

- Repeat status and compare to the baseline. Include untracked contents under affected directories and staged, unstaged, renamed and deleted paths. If HEAD advanced, verify ancestry and inspect the intervening commits, not just `git diff --name-status <start> HEAD`. For an unborn branch inspect the initial tree. Investigate unexpected movement before attributing it to the task.
- Review the actual scoped changes. Run `git diff --check` and `git diff --cached --check` on affected tracked paths where applicable. These detect whitespace problems, not secrets. Keep raw output private. Run required project checks through their existing route. Reassess changed inputs only.
- Before each Agent-controlled commit check the intended files against the file rules below. Use quoted literal paths, not `git add .` or `git commit -a`. An ordinary commit includes **all** staged work. If unrelated paths are staged, use supported isolation or `git --literal-pathspecs commit --only --dry-run -- "$path"` for fully task-owned tracked paths, listing all intended paths. The matching `--only` commit takes working-tree contents, not just staged hunks. Never use it for mixed ownership, partial staging or cached-only removals. If isolation is uncertain, stop that commit and preserve the index.
- Immediately before committing recheck branch, HEAD, index contents and task-owned hunks against the reviewed state. Coordinate if another writer is active. Use the configured verified author and required attribution, not a guessed identity or global rewrite. Prefer an outcome such as `Preserve notes when saving catalog edits`. Verify the resulting commit contains only intended changes and pre-existing staged work is intact. Unexpected inclusion blocks sharing.

## Session sync: final GitHub delivery

Make pushing to GitHub the last code-delivery step of each completed implementation task and normal session, followed by confirmation and required PR handling. This is not an occasional backup. Share only reviewed, authorized, ready work. No empty commits or duplicate pushes. On interruption or cancellation stop writes, preserve local state and report unfinished work when possible; do not resume or publish automatically. Abrupt termination cannot guarantee a handoff. On resumption refresh the baseline and reconcile outstanding work.

### Establish the live destination

1. Confirm the exact repository, push destination (including any separate push URL), intended task branch, base and live PR state. Do not display URL credentials. Reject ambiguous, mirror or multiple push destinations. Do not push to a closed/merged PR branch, detached HEAD or an unintended default branch. Use the approved PR route, never bypass protected branches.
2. Compare the intended local commit with the exact remote branch via provider or `git ls-remote --exit-code --heads <remote> refs/heads/<branch>` when the read and push targets match. Distinguish no matching branch (exit 2) from access/transport failure. Never infer drift from activity dates. With complete ancestry use `git rev-list --left-right --count HEAD...<remote-sha>`: left is local-only, right remote-only. `0 0` means matching commits, not a clean workspace. Behind-only: fast-forward only when authorized, clean and correctly targeted. Diverged: inspect unique changes, prior squash merges and merge base; no automatic repair. Missing objects or shallow history: use supported comparison or scoped retrieval if authorized, otherwise unknown.

### Check what will actually be shared

- Pin the reviewed candidate SHA. For an existing branch inspect every commit in `<live-tip>..<candidate>`; for a new branch use a verified base already present at the destination and inspect all candidate-only ancestry, including merged side branches. Also review the complete PR change against its actual base. Never substitute the task-start SHA for a publication boundary. For a new empty repository require explicit initial publication scope and sufficient evidence for all incoming history; otherwise pause. No unbounded historical survey.
- Enumerate outgoing commits with `git rev-list <boundary>..<candidate>`. For each, use `git diff-tree --root -m -r --no-commit-id --no-renames --name-status -z <commit>` to inspect paths against each parent. Check non-deleted new versions at that commit, not current disk contents. Distinguish unchanged inherited objects from introduced content. Check commit ownership, messages, prohibited files, archives and sensitive content using existing safe tooling without printing values. Include temporary additions deleted later. An endpoint diff, clean status or squash merge does not protect the pushed branch history. If evidence is incomplete, unexpected work is included or prohibited material appears, hold publication. Recommend a clean isolated branch with only approved changes when appropriate; preserve originals and do not rewrite history.
- Immediately before push recheck ownership, branch, pinned SHA, destination, live ref and PR state. If changed, pause and reassess affected evidence. Use the existing approved delivery mechanism with one explicit ref only. For a direct authorized Git branch push, use `git push --no-follow-tags <remote> <reviewed-sha>:refs/heads/<branch>` after validating inputs. Do not use broad push flags. On rejection or timeout read the live result before retrying; never overwrite concurrent work.
- Confirm the remote head equals the intended SHA. Reuse one matching PR and its checks. Prefer squash merge for checkpoint-heavy branches where allowed. Only merge or enable branch deletion under applicable authorization. Before retiring a branch check unique work, dependent PRs and later commits. Start subsequent work from the refreshed integration target after squash merge. A Replit checkpoint, Replit merge, GitHub push, PR merge and deployment are different events.

## Build-aware delivery without duplicate validation

Use this section during the existing pre-task, post-task and delivery steps, not as another validation tier. Own routine build status here. Do not run a full parity audit or installer on each task.

1. **Before delivery:** identify affected build targets and the project's required commands, timing, services and acceptance rules. Run required checks at their prescribed stage. Prefer targeted local checks when scope is discretionary; use existing GitHub Actions for eligible heavy work only where the contract allows it. Do not add a full local build just because CI builds. Reuse valid evidence for unchanged source, shared dependencies, lockfiles, generated inputs, runtime, configuration and target where permitted. An existing mandatory local check cannot silently move to CI.
2. **After an authorized push:** reuse the delivery tool's current result or make one read-only status check. Match the live PR head, event, run attempt and actual tested revision (head, synthetic merge or queue candidate). Confirm the production build command ran for the intended targets and expected output checks passed where applicable. Separate build, tests, required checks and merge eligibility. A push, passing tests, cached dependencies or a green workflow with a skipped build do not prove compilation. Never infer deployment.
3. **Return asynchronously by default:** report a queued/running build as PENDING. If no result appears, distinguish missing required checks from inaccessible evidence (UNKNOWN), absent coverage and documented non-applicability. Skipped, cancelled, stale, missing and allowed-to-fail results do not establish PASS. Example: “Local tests passed; branch pushed; production build pending. Merge readiness not established.” Do not promise future monitoring or automatic repair after handoff.
4. **Wait only for a required result:** when policy or the requested outcome depends on it (including required merge checks, release readiness or accepting a CI change), continue independent work first. Use supported notifications or bounded rechecks per the delivery contract. If still unresolved, report the blocked decision and stop. No permanent watchers, blind retries or automatic merge/deploy.
5. **On an observed failure:** inspect the failing step and redacted evidence for that revision, compare with the baseline and relevant changes, and distinguish task regression from pre-existing, infrastructure, configuration or uncertain causes. Correct only demonstrated in-scope defects under existing implementation authority. Run affected checks, repeat the normal safe delivery path and check the new revision. Stop when evidence or authority runs out, a blocker is external, or the same failure recurs without new information. No manual rerun or workflow mutation without explicit authorization.

For a substantive coverage question use `ci-validation-parity`; for authorized workflow changes use `install-github-actions`. Missing build coverage is a gap to report, not authority to install. Share existing evidence rather than repeating inventory.

## Initial setup and file policy

Apply file exclusions to task changes and outgoing commits even when setup is absent. During authorized setup compare current configuration first, merge only missing rules, preserve unrelated entries and verify that repeating setup produces no further changes. Never overwrite an existing configuration wholesale.

Store user uploads in object storage such as Replit App Storage. Keep database and source backups in recoverable storage outside Git. Never commit ZIP archives, including via LFS. Generate required archives at build time or obtain them externally. Check name case independently of filesystem defaults. For new or changed binary blobs, where practical use an existing bounded format detector or ZIP signature check on the actual staged/committed version without extracting it. Inspect LFS targets when needed; pointers do not prove format. Distinguish real ZIP archives from necessary ZIP-based source formats; resolve uncertain exceptions before inclusion, never silently exempt a renamed archive.

Discover runtime directories from application, workspace, test and deployment configuration. Add anchored rules at every actual root, including nested applications. Do not hide unrelated source with broad directory matches. Move intentional fixtures, documentation images or baselines out of mixed runtime directories before excluding them. Example root `.gitignore` fragment; replace the nested example with actual paths:

```gitignore
/uploads/
/screenshots/
/backups/
/test-results/
/apps/client/uploads/
*.[zZ][iI][pP]
.[eE][nN][vV]
.[eE][nN][vV].*
*.[eE][nN][vV]
*.[eE][nN][vV].*
```

Include custom environment and backup names discovered in the project. Keep actual environment files ignored; document placeholder names outside env files. Store sensitive values in Replit Secrets, never Git. During authorized GitHub setup enable secret scanning and Push Protection where supported, including eligible free public repositories. Check organization policy and verify effective settings. Do not change visibility, bypass a block or assume every secret will be caught. If exposure occurred, stop further sharing, recommend immediate revocation or rotation and report only the affected category.

### Remove existing tracked matches safely

1. Compare the policy directly with tracked paths (`git ls-files -z`) and the proposed publication tree (`git ls-tree -r -z --name-only <candidate>`). `git ls-files -ci --exclude-standard -z` is supplementary: global rules can add unrelated matches and nested negations can hide violations. Test representative paths with `git check-ignore -v --no-index -- <path>`; confirm actual exclusion with quiet mode and check for overrides. Recheck affected tracked paths before each publication, including force-added files. Report unrelated legacy violations separately; never silently include newly prohibited contents or declare unresolved cleanup complete.
2. Before untracking, identify active and older deployment consumers, fresh checkouts, rollback and recovery requirements. Preserve irreplaceable files outside Git, verify access and recovery, update references and confirm a fresh deployment can operate without tracked copies. If compatibility is unresolved, defer the affected removals. Explain that other checkouts may lose files on pull. Obtain any uncovered file-specific permission.
3. Use exact repository-relative file paths, quoted and NUL-safe for lists. Dry-run `git --literal-pathspecs rm -n --cached -- "$path"`; require exactly the approved file. Then use `git --literal-pathspecs rm --cached -- "$path"` without force or recursion. Verify local preservation, staged scope, effective ignore behavior and absence from the index and subsequent commit. Commit with the ignore changes using an isolated index free of unrelated work. Old commits still contain removed files; never purge history as routine cleanup.

## Dependabot and CI

During authorized setup discover supported ecosystems, manifests, workspace roots, lockfiles and existing `.github/dependabot.yml` or `.yaml`. Update one existing configuration; resolve competing files first. Preserve registries, exclusions, security settings, branch targets and constraints. Combine compatible directories using supported grouping without overlapping update blocks. Aim for one reviewable weekly routine PR where supported, not a promise of exactly one across ecosystems. Example for npm:

```yaml
version: 2
updates:
  - package-ecosystem: npm
    directory: "/"
    schedule:
      interval: weekly
    groups:
      weekly-compatible:
        applies-to: version-updates
        update-types: [minor, patch]
        patterns: ["*"]
      weekly-majors:
        applies-to: version-updates
        update-types: [major]
        patterns: ["*"]
```

Keep major upgrades separately reviewable by default; combine into one wildcard version group only if project policy accepts mixed breaking changes. First matching group wins. Keep security updates independent and prompt. Check configuration validity, actual updater results and existing PRs separately. Do not bulk-close PRs. Multiple blocks, major upgrades and existing PRs may yield more than one PR.

Distinguish updater jobs, scheduled audits and PR validation. Inspect relevant trigger, branch, SHA, required rules and conclusions. Registration does not prove execution or passing checks. For detailed CI coverage use the canonical `ci-validation-parity` contract when applicable. No duplicate workflows or weakened checks.

## Production release and rollback

- Match each authorized production release to an exact, already reviewed revision and artifact. Check naming policy, local and remote collisions, tag-triggered deployment and signing requirements. Use an existing convention or `release-YYYY-MM-DD.1`. Validate the ref name. If the same lightweight tag already points to the intended commit, reuse it; never retarget an existing tag. Respect mandatory signed-tag policies and report the exception.
- For ordinary publication create a lightweight tag on the confirmed deployed SHA, not whichever commit is currently checked out. For tag-triggered releases, use the approved trigger sequence once and confirm the resulting deployment separately. Check authority, destination and outgoing history as for branches. Require the commit already on the intended remote or review its publication separately. Use `git tag --no-sign <tag> <release-sha>` without a message. Check `git cat-file -t refs/tags/<tag>` returns `commit` and verify its SHA. Push only `git push --no-follow-tags <remote> refs/tags/<tag>:refs/tags/<tag>`. Verify the exact remote ref. If a push fails, distinguish local-only from published tags.
- Use existing deployment records and required health checks to distinguish published, pending, successful, failed and rolled-back releases. A tag alone is not known-good. A failed rollout must not become the rollback target. Compare with `git log --oneline <known-good>..<deployed>` and `git diff --stat <known-good>..<deployed>`; inspect scoped diffs as needed.
- For an authorized rollback, check migration, data, artifact and configuration compatibility. Redeploy the verified known-good artifact or revision through the normal route, never reset the branch. Confirm actual production health and record the rollback through existing mechanisms. Tags do not restore data, uploaded files or infrastructure.

## Health review and handoff

Review only requested targets, reporting coverage and concrete evidence. Check configuration drift against actual runtime paths, manifests, branch rules and release practice. Distinguish current tracked size from historical storage and observation from inference. Recommend the smallest correction; do not automatically implement audit findings.

Use one concise handoff. Separate implementation, required validation, GitHub delivery, PR, merge and production when relevant. Use **PASS** only for observed success, **FAILED** for a demonstrated failure, **BLOCKED** for a missing prerequisite, **ACTION REQUIRED** for an uncovered decision, **UNKNOWN** for insufficient evidence, and **NOT APPLICABLE** only when genuinely outside scope. Say when checks were waived, pending or not run. Never equate a local change with delivery or a saved skill with activation. Example: “Implementation complete; tests passed. GitHub delivery blocked: another commit appeared on the task branch. Local work preserved.” Stop once the requested outcome is supported.
