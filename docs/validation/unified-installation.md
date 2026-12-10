# Current partitioned registry storage

The active `docs/validation/unified-registry.json` is now a small v2 descriptor.
The exact prior v1 bytes remain in
`docs/validation/unified-registry.json.v1.json`; task histories, permanent
identity/tombstone records, and claim indexes are partitioned under
`docs/validation/unified-registry-v2/`. Two-hex-prefix buckets distribute task,
identity, claim, and object files. New-format events reference immutable,
SHA-256-addressed plan/specification/run-evidence objects. Historical v1 event
digests and logical contents remain unchanged; no historical plans or evidence
were normalized or pruned.

Task operations load only their task history and any directly-addressed claim
index. Global integrity, status, and staged/committed/two-parent merge checks
walk shards incrementally. Merge protection preserves the immutable migration
descriptor/source, all existing task histories and objects, and permits only
compatible additions of independent task identities.

`npm run gate:migrate-storage` is an owner-directed maintenance command, not
ordinary task admission. It builds and verifies staging from the active v1
fingerprint before changing the active descriptor. An interrupted or mismatched
migration leaves v1 authoritative and blocks writes; do not manually remove
staging data or replace the archived v1 bytes. Run `npm run gate:merge-guard`
for a global preservation check. These maintenance checks do not produce an
ordinary task-tier PASS. The storage layout retains all history without a total
disk-usage cap or retention pruning.

For requirement mapping and observed migration/check results, see
[Bounded registry storage maintenance](unified-registry-storage-update.md).

# Current reporting extension

For automatic derived local history, safe step-level comparisons, retention,
read-only `gate:history` examples and limitations, see
[Local validation summaries](run-summaries.md). This extension does not change
the historical installation evidence below or claim new installation acceptance.

# Historical installation report

This describes the previous single-file installation, not the current admission
policy. Historical commands remain compatible where documented, but current
contract, draft lifecycle, readiness and recovery are in
`docs/validation/modular-migration.md` and `AGENTS.md`. Do not use this historical
report to claim current runtime readiness or require pre-publication admission.

# Failure Gate Unified installation

## Authorization and source

Installed under the owner's 16-point attachment in the active conversation,
using the canonical ZIP's exact `SKILL.md`, not a runtime mirror. The ZIP's
separate CloudPainter planning prompt was not this project's installation scope.

- Current/only source: `.agents/skills/failure-gate-unified/SKILL.md`
- Bytes: **21724**
- SHA-256 pin: **3cc2ed109bed775e188dd4b3db0e17834fd07ef013b03e682de5079d0ae7e937**
- Pin map: `docs/validation/unified-pin.json`
- Immutable historical bytes: `docs/validation/unified-revisions/`

Every gate operation checks the current canonical bytes against the current pin.
Every task is additionally checked against its recorded historical revision.
An owner-authorized update replaces the canonical file and current pin together,
adds the new immutable snapshot/map entry, and retains old revisions. Existing
tasks are not migrated or rebound. Apply a newer revision to a task only with
the supported amendment route.

## Retired, adapted and installed

The earlier retirement removed the legacy gate definitions, coordinator,
workspace/receipt admission, old enforcement scripts and hooks, and their
instruction text. The historical inventory, original task IDs/records, reports,
plans and byte-preservation manifest remain at
`docs/validation/archive/legacy-failure-gate/`. They were not rewritten here.
Legacy tasks remain under their original contracts or owner-directed closure.

Adapted:

- `docs/validation/manifest.json`: approved, unchanged executable tier registry.
- `scripts/run-tier.mjs`: retained independent CI/diagnostic behavior; task
  context now delegates to Unified before loading override/example workloads.
- Existing baseline loader/maintenance: the existing catalog already has the
  valid `schemaVersion: 1, records: []` format. It remains empty and unchanged.
  No failure entries or inferred signatures were invented.
- `scripts/lib/owned-process-group.mjs`: reuses its owned-tree cleanup and adds
  opt-in bounded output capture and safe missing-command handling.
- Retirement checks: still prove historical bytes, application workloads and
  protected CI/release files are preserved; now recognize installed Unified.

Installed: canonical source/pin/snapshot, portable append-only JSON task registry,
transactional provisioner, exact renderer and required stubs, guards, supported
amendment/cancellation/restoration, bounded runner, independent step supervisor,
classification logging, maintenance warnings, merge guard and local Git hooks,
instructions and isolated setup tests.

**No live task IDs were minted.** The live registry has zero task records and
zero tombstones. All provisioning/run identities used during checks belong only
to disposable fixture repositories. No application source/test, CI workflow,
package dependency/lockfile, database hook, provider, browser, paid operation,
or live host restart was changed or run.

## Approved tiers

The runner reads `docs/validation/manifest.json` directly and seals the selected
definition's content hash into each plan. Do not substitute the older
`.agents/skills/validation-tiers/tiers.json` example. A material workload change
requires coverage reassessment and amendment, even if the tier alias is unchanged.

| Tier | Expected workload time (no queue) | Existing budget | Coverage |
|---|---|---|---|
| `test-fast` | ~25 seconds; measured ~23s | 3 minutes | TypeScript and storage-lint contracts |
| `test-standard` | ~2m40s; measured ~157s | 5 minutes | Fast + API/unit, ports, Clerk release contracts, live HMR, manifest parity |
| `test-standard-plus` | ~3½–4 minutes; updated workload estimate | 7 minutes | Standard + serial-lock lifecycle and port authority |
| `test-heavy` | About 35 minutes observed before the prior timeout; no complete PASS yet | 45 minutes | Plus + startup/empty-DB contract, schema, workspace skills, HMR recovery, reentrancy/collision and browser checks |

The canonical heavy budget is 2,700,000 ms for the entire workload after resource
acquisition, not 45 minutes per browser test. Both independent CI and task-bound
runners derive it from the manifest. The enclosing GitHub `validate` job permits
60 minutes for setup, validation and reporting. Other tier budgets, browser
projects, retries and individual test timeouts are unchanged. Dependency auditing
is separate in `.github/workflows/dependency-audit.yml`. The 45-minute increase
and its evidence are recorded in
`docs/validation/heavy-budget-45-minute-update.md`.

A timeout-policy change alters a heavy task's workload fingerprint. Preserve
existing records and sealed plans. If its guard reports `tier workload changed`,
reassess coverage and use `gate:amend -- --id <existing-id> --spec <candidate.json>
--reason <reason>` with the same task identity and authorized scope, then guard
the resulting revision before execution. Never edit seals or mass-rebind tasks.
See `docs/validation/heavy-budget-maintenance.md` for scaled maintenance evidence;
these checks do not establish a full browser-suite PASS or remote CI activation.

### Exact registered commands

Fast:

```sh
npm run typecheck
npm run lint:storage
npm run test:storage-lint-contract
```

Standard adds:

```sh
npm run check:port-references
npm run test:unit
npm run test:managed-clerk-release-contract
npm run test:vite-hmr
node scripts/validate-validation-manifest.mjs
```

Standard-Plus adds:

```sh
npx tsx server/__tests__/ci-serial-lock.test.ts
node scripts/port-authority-test.mjs
```

Heavy retains all those workloads and adds:

```sh
bash scripts/startup-smoke.sh
node --test scripts/__tests__/github-actions-empty-database.test.mjs
npm audit --audit-level=high
node scripts/validate-schema.mjs
npm run test:workspace-skill
npm run test:vite-hmr-recovery
npm run test:validation-reentrancy
node scripts/ci-collision-test.mjs
node scripts/run-browser-tests.mjs
```

The manifest is authoritative for order and step names. Heavy's
`release-schema-contract` is the same Clerk command called
`clerk-release-contract` in lower tiers; it is not a duplicate invocation.
Previously observed SIGTERM-test, startup-smoke and audit failures were not
repaired or re-run during this gate installation.

## Provisioning and plan policy

Use `npm run gate:new -- --spec /path/to/spec.json` for the next ordinary task,
not during gate maintenance. A complete input contains:

- `title`, `scope`, one `tier`, `why`, and `coverage` naming an actual tier step;
- `approval.reference`, `approval.direction`, `approval.applicability`: local
  attribution notes for the Agent's ordinary task approval and its scope;
- `ignoredBaselines` and `ownedBaselines`: disjoint arrays of exact catalog IDs;
- `assertions`: nonempty `{requirement, check}` declarations for planned guards.

Ordinary task approval authorizes the Agent's work. The Agent is responsible for
tracking whether it covers the scope, honoring cancellation or supersession, and
handling material scope changes. The local approval fields are notes sealed with
the plan; the gate checks their local consistency, not their truth or native host
task state. They are not a second approval authority. A task start alone does not
authorize materially changed scope.

The provisioner reserves a random UUID and permanent tombstone before generating
files. It renders `.local/tasks/<uuid>.md` and `<uuid>.stubs.json`, completes the
declarations, binds one tier, records the current pin/workload hash/approval
evidence, seals and guards before reporting the task as usable. The local plan
and stubs are ignored, not bulk-committed; their sealed contents live in the
portable registry. A partial generation leaves a reserved, ineligible identity.
`gate:new -- --spec ... --resume <reserved-uuid>` can finish only that same work.
No ID is reused after cancellation, closure, deletion or a failed allocation.

## Preflight, amendments and execution

```sh
export TASK_ID=<provisioned-uuid>
export TASK_PLAN_FILE=.local/tasks/$TASK_ID.md
npm run gate:guard -- --tier <bound-tier>
npm run gate:run -- --tier <bound-tier>
```

The local guard checks the sealed plan and assigned tier; the runner checks them
again before workload dispatch under the writer lock. Plan content, required
stubs, local identity/context, local eligibility, pin and workload must agree.
A wrong tier blocks before any workload. No `--allow-no-plan`, `--execute`,
manifest override or smoke flag bypasses local task-context checks.

The Agent follows ordinary task approval and tracks host-side scope changes,
cancellation and supersession. The local gate does not independently verify
native approval, lifecycle, current revision or task association, and it cannot
intercept platform actions, Start or arbitrary Agent/editor/shell writes. No
native-host lifecycle or admission adapter is required to run it.

- `gate:amend -- --id <uuid> --spec <complete-spec.json> --reason <rationale>`
  records a new sealed revision, including old/new binding through immutable
  history. Record the local approval attribution/applicability notes for that
  revision; the Agent must obtain renewed task approval if the change exceeds
  existing authorization. It cannot change a running,
  cancelled or administratively closed task.
- `gate:restore-plan -- --id <uuid>` restores the exact sealed plan/stubs in a
  fresh task environment, without creating an ID, changing approval or rebinding.
- `gate:run -- --tier <bound-tier> --step <registered-test-step>` is a supervised
  whole-step diagnostic. It preserves the parent task's binding but ends
  `INCOMPLETE`, never the required full-tier PASS.
  Add `--file` and optionally `--case` or `--pattern` for the supported
  [guarded per-test retry](#guarded-per-test-retries) described below.
- `gate:run -- --tier <bound-tier> --recover` records an interrupted run as
  `INCOMPLETE`, only after the sole writer is free and its independent cleanup
  deadline has elapsed. It runs no tests and cannot certify old work.
- `gate:cancel -- --id <uuid> --reason <reason>` retains the identity/history.
  Add `--direction <actual-owner-direction> --reference <attribution>` for
  `completionMode: owner_direction`: administrative closure with `INCOMPLETE`,
  **not PASS**. This does not provide a migration route for legacy IDs.

Writer/run exclusion uses a local SQLite transaction only as an OS-released
mutex; the tracked JSON registry, not this disposable file, holds authority.
There are no host/device/inode/boot fingerprints, signed workspace receipts or
single-workspace admission. Fresh-process and independent-copy fixture checks
verify portability without rebooting a host.

The runner and independent per-step watchdog enforce the existing total budget,
terminate owned process trees on timeout/interruption, and bound cleanup by an
additional three seconds. Duplicate supported task runs and concurrent amendments
are blocked. Supervised steps carry `UNIFIED_TASK_ID`, `UNIFIED_TASK_PLAN_FILE`
and revision context; their primary `TASK_*` dispatch fields are cleared to
avoid treating internal fixture/child workloads as new top-level tasks. These
context fields confer no admission authority.

Evidence retains task/revision/pin/plan/workload hashes, content-based target
identity, exit/signal/timeout/cleanup results, skipped steps, bounded
pattern-redacted diagnostic excerpts and output hashes. Source or plan changes,
timeouts, unobserved/truncated results and filtered checks cannot produce PASS.
Diagnostic redaction is pattern-based, not a guarantee against arbitrary secret
formats: do not make application tests print credentials. No secret environment
values are read to construct redaction patterns.

## Guarded per-test retries

These are **diagnostic evidence only**, not automatic retries or a replacement for
required validation. First use the existing admission/preflight for the caller's
sealed plan. Supply its provisioned `TASK_ID`, exact `TASK_PLAN_FILE`, and **its
bound tier**; the step must already be a registered `kind: test` in that tier.
Do not provision/rebind a task, change tiers, or use an unguarded harness to obtain
isolation. Owner-directed gate maintenance itself remains outside live admission.

Exact implemented syntax (run from the repository root):

```sh
TASK_ID=<provisioned-uuid> TASK_PLAN_FILE=.local/tasks/<provisioned-uuid>.md \
  npm run gate:run -- --tier <bound-tier> --step <registered-test-step> \
  --file <literal-project-relative-test-file> [--case '<exact native name>' | --pattern '<native regex>']
```

`--id` can repeat the same ID but cannot conflict with `TASK_ID`. There is no
arbitrary runner-argument passthrough. No `--flag=value` syntax, duplicate flags,
unknown options, positional arguments, or `--recover` combined with selectors
is accepted. `--case` and `--pattern` require `--file` and are mutually exclusive.
Omitting all selectors retains the prior whole-step diagnostic; omitting `--step`
and all selectors retains the entire bound-tier workload, unchanged.

Working examples using files/steps in the current manifest (substitute the
caller's actual ID/plan; only use its bound tier):

```sh
# Node: this file is a member of test:unit; retain its tsx loader.
TASK_ID=<uuid> TASK_PLAN_FILE=.local/tasks/<uuid>.md npm run gate:run -- \
  --tier test-standard --step unit-tests \
  --file scripts/__tests__/playwright-config-coverage.test.mjs \
  --case 'a package script config cannot bypass compiler coverage'

# Node pattern, including all matches in that one file.
TASK_ID=<uuid> TASK_PLAN_FILE=.local/tasks/<uuid>.md npm run gate:run -- \
  --tier test-standard --step unit-tests \
  --file scripts/__tests__/playwright-config-coverage.test.mjs --pattern 'compiler coverage'

# Browser: keeps the enabled default project matrix and project grep policy.
TASK_ID=<uuid> TASK_PLAN_FILE=.local/tasks/<uuid>.md npm run gate:run -- \
  --tier test-heavy --step browser-tests \
  --file tests/clerk-sign-in-navigation.spec.ts \
  --pattern 'signed-out Settings entry returns to protected Settings after form sign-in$'

# Browser exact native title: project, file, describe titles, case (and tags if any).
TASK_ID=<uuid> TASK_PLAN_FILE=.local/tasks/<uuid>.md npm run gate:run -- \
  --tier test-heavy --step browser-tests \
  --file tests/clerk-sign-in-navigation.spec.ts \
  --case 'chromium clerk-sign-in-navigation.spec.ts signed-out Settings entry returns to protected Settings after form sign-in'
```

Files are literal, canonical project-relative paths, resolved from the project
root (not from the plan or the current shell directory). Absolute paths, dot
segments, symlinks, globs, missing files, and files outside the registered workload
are rejected before dispatch. Exactly one constituent workload must contain a
Node file; a duplicate across compound commands is ambiguous and rejected.
Browser files must be default-workload `tests/**/*.spec.ts`, excluding
`tests/release/**`; custom configs, project flags, line selectors and other
browser wrappers are not supported by this adapter.

`--case` escapes regex metacharacters and anchors the whole **native matching
name**; `--pattern` is a JavaScript regex string, not `/pattern/flags` notation,
and uses native search semantics. Names/patterns are nonempty, bounded to 256
characters and passed as argument-array values, not shell fragments. For Node,
matching is precisely `--test-name-pattern`: on the supported Node 20 runtime
this matches an individual name component (a nested leaf name, not the reported
space-joined suite/leaf identity). Same-named components in different suites can
all match; this interface does not promise a unique hierarchical case ID.
Use a suitable native pattern or retry the file if the runner cannot distinguish
those cases; do not claim unique isolation. Ancestor traversal, discovery and
hooks remain runner-controlled. Browser matching is Playwright `--grep` against
the full native search title, including project/file/describe titles and tags;
exact matching tolerates Playwright's empty root-title prefix. Project grep and
grep-invert rules still apply and can select zero tests. Patterns may intentionally
select multiple cases; this is never equivalent to full-tier validation.

Supported Node adapters understand registered plain `node [loader/value pairs]
--test <literal files...>` commands and `npm run <script>` aliases, including
explicit ` && ` chains. The uniquely selected constituent retains its own
`--import`, `--require`/`-r`, or `--loader` pairs. The existing
`VITE_HMR_RECOVERY=0|1` alias environment is supported. Other shell syntax,
globbed operands, custom flags, arbitrary environment assignments and opaque
custom harnesses are unsupported, not permission to append arguments generically.
Compound chains run only the selected constituent, not their siblings. Test module
imports, suite registration, loaders and hooks can still run inside the selected
file; this does not suppress ordinary module side effects.

Browser retries use `scripts/run-typechecked-playwright.mjs --isolated-database`
as a supervised internal step: successful `npm run typecheck` precedes the existing
`run-browser-tests.mjs` database preparation, isolation checks, project policy and
cleanup. The adapter cannot override the project matrix, config, database target
or compiler checks. The normal unfiltered heavy workload and its hash are unchanged.

The exported `run(root, context, options)` applies the same selector checks:

```js
await run(root, { id, tier, planFile }, {
  stepName: "unit-tests",
  selector: {
    file: "scripts/__tests__/playwright-config-coverage.test.mjs",
    case: "a package script config cannot bypass compiler coverage",
  },
});
// Replace case with pattern for native regex matching; unknown keys are errors.
```

All retries retain sealed revision/binding guards, writer exclusion, stale-context
rejection, finite tier budget, independent step supervision, signals, cleanup and
recovery. Invalid context/unsafe selectors are rejected before dispatch. Valid
requests for unsupported isolation persist `diagnostic.outcome: UNSUPPORTED`,
the selector, registered step/command, unsupported runner capability/reason and
`dispatched: false`; no fallback workload runs.

Results retain task/revision/pin/tier/workload/target, normalized selector,
registered command, actual internal command and supervision observation.
`executionEvidencePath` points to structured reporter evidence; the final record
also embeds its observed file/case outcomes and counts. Node counts exclude
suite containers. Browser identities include project and attempt; existing CI
retry policy is retained, and failed attempts are not erased by later passes.
Counts distinguish observed, selected, executed, passed, failed, skipped,
cancelled, todo and filtered tests. Playwright may omit filtered-out tests entirely;
these counts are observed evidence, not a catalog of all possible cases.

`SUCCEEDED` requires completed reporter evidence, observed execution, no failed
outcomes, zero exit and clean supervision/cleanup. `NO_MATCH`, `NO_EXECUTION`,
`EVIDENCE_UNAVAILABLE`, `FAILED`, `INTERRUPTED` and `UNSUPPORTED` are unsuccessful
diagnoses. Exit zero alone is insufficient. Skipped, cancelled, filtered and
hook-only attempts are not execution proof. A passed runner case establishes
body execution; for failed attempts the reporters conservatively count only
execution they can establish (Node test-code failure; browser steps outside
hooks). If the runner cannot establish body execution, the result remains
unsuccessful instead of inventing evidence. Missing, oversized, malformed,
foreign-file or incomplete reporter evidence also cannot succeed.

Even `diagnostic.outcome: SUCCEEDED` leaves the run `state: INCOMPLETE` and CLI
exit status **1**, never bound-tier PASS (invalid admission/options exit **2**).
Use the diagnostic field, not the CLI exit code alone, for isolated outcome.
Earlier full-tier failures remain in history. A passing retry establishes
intermittency only, **not pre-existing provenance**. The original full bound-tier
completion requirement remains in force.

## Classification and baselines

Use `gate:classify -- --tier <bound-tier> --observation <json>` with
`{"failure":{"suite":"...","test":"...","signature":"..."}}` and, if needed,
`evidence: {kind: "untouched-diff" | "documented-pattern", note: "observed evidence"}`.
The route retains task context, exact identities and the classification in the
registry. Active ignored matches are not owned repairs; owned matches remain
owned. Unmatched failures are potential regressions absent contextual evidence.
A passing retry alone is rejected as provenance. Self-classification emits the
skill's exact `[SELF-CLASSIFIED PRE-EXISTING] ... — evidence: ...` log.

Classification is not a test pass. This installation does not silently waive a
failed aggregate process on agent-supplied identity alone: the raw failing run
remains failed, and skipped/unknown checks are disclosed. No ignored baseline
was added to make any existing application tier green.

`gate:baseline-warnings` uses the retained catalog maintenance logic. Expired
or stale ignored entries warn rather than blocking task execution; they are
not automatically safe to ignore. Missing/malformed catalog data blocks.

## Merge preservation and enforcement coverage

`npm run gate:merge-guard` compares the candidate to the last committed registry;
`-- --staged` checks the actual proposed Git index. During a merge it also checks
`MERGE_HEAD`. No known ID, tombstone or committed history event may disappear.
Changes append only supported `amend`, `cancel` or `run` events after the initial
reservation. Independent task IDs can be unioned across branches; divergent
histories for the same ID block rather than silently choosing a branch.

Tracked `.githooks/pre-commit` and `.githooks/pre-merge-commit` run the staged
guard. This installation sets local `core.hooksPath=.githooks` only after verifying
there is no existing active hook path or non-sample hook to displace. On a fresh
clone, enable those hooks with the same Git configuration after checking existing
hooks. Every gate mutation/dispatch also runs the preservation check.

These are local enforcement paths, **not** interception of Replit Start, platform
actions, arbitrary Agent/editor/shell writes, remote branch protection or
`--no-verify` commits. The Agent is responsible for host-side approval,
cancellation and scope tracking. Independent application CI retains its existing
scripts and is not task-completion evidence. No CI workflow was edited; adding
remote merge enforcement requires separate owner approval.

## Initial installation setup results (historical)

The following records the original installation checks, not current workspace
readiness. Keep it as historical installation evidence.

Checks are run directly with explicit outer and test-file time bounds, using
disposable repositories, dummy Node commands and local fixture mutexes only:

```sh
timeout --signal=TERM --kill-after=3s 80s node --test --test-timeout=40000 \
  scripts/__tests__/unified-gate.test.mjs \
  scripts/__tests__/legacy-gate-retirement.test.mjs \
  scripts/__tests__/github-actions-workflow.test.mjs
node scripts/validate-validation-manifest.mjs
npm run gate:status
npm run gate:merge-guard
git diff --check
```

The initial extended fixture run hit an overly short 12-second whole-file test
limit after its passing cases; that interrupted attempt was not a PASS. The
final bounded command above supersedes it. These are **setup checks, not a tier PASS**.

Final observed results:

- **39/39 setup checks passed**, no skipped/cancelled cases, in **15.4 seconds**:
  21 Unified fixtures, 3 legacy-preservation checks and 15 CI contract checks.
- Manifest validation: **PASS**, four tiers/package-script parity intact.
- `gate:status`: **READY**, matching canonical pin, **0 tasks**, **0 baselines**,
  **0 warnings**, local hooks configured at `.githooks`.
- `gate:merge-guard`: **READY**. The fixture also verified a real Git hook rejects
  a staged registry deletion, and both merge parents preserve their identities.
- Uploaded and installed skill SHA-256 values match exactly.
- Protected-path diff is empty for application source/tests, CI workflows,
  package lock, baseline catalog and legacy archive. Historical byte checks pass.
- `git diff --check`: clean.

No application tier was run or declared PASS. Gate installation is ready for
the next ordinary plan to use normal provisioning and admission.
