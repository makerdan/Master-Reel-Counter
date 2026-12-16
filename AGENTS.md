# Project instructions

## Architecture (Unified Light)

The owner selected `docs/validation/architecture/architecture-unified-light-2026-10-26.md` as proportionality guidance on 2026-10-26. Source attachment SHA-256: `0a45eda60d479fcd0e787805e311fbff16d8cb083eb94bc7ce377057a7bc8d3b`; the project copy changes only its generic adoption-status sentence. This guidance is explanatory, not a gate; Unified Master is context, not another authority. Canonical `.agents` contracts and approved task scope remain controlling.

When a task is selected, briefly compare its plan with the relevant current implementation, canonical contracts, and Light as part of existing preflight. Proceed unchanged when compatible. Reconcile stale wording through supported mechanisms, preserving seals and bindings; before affected work, present the smallest material amendment not already authorized. Review tasks as selected, not the backlog. Do not rewrite completed work or interrupt active tasks for a general review.

For concrete complexity relevant to the selected work, recommend retain, simplify, retire, or defer with a specific reason. Recommendations do not authorize operational cleanup, weakening protections, or changing task history. Preserve necessary safeguards and historical evidence. Do not add a framework, synchronization service, reviewer task, scanner, activation gate, validation workload, or task batch to enforce Light.

## App Support Ops

Use the complete canonical `.agents/skills/app-support-ops/` package, including
`reference/integration-contract.md`; its selected identity and snapshot are in
`docs/validation/app-support-ops-pin.json`. Preserve this project's existing
Combined integration: identity-scoped Help/onboarding and chat history, native AI
and persisted feedback, server-side owner analytics, and privacy boundaries.
Definition installation is not authorization for feature or workload changes.
Bare runtime work routes to canonical Port Authority and its applicable contract;
its blocked capabilities do not block independent Help/Analytics. No implicit
Combined scope, mandatory Remix, new provider, default reviewer or new telemetry.
Historical bundle reports/prompts retain their old identity, not current authority.
See `docs/validation/app-support-ops-migration.md` for actual evidence and gaps.

Port Authority's canonical `standing-quiescent-recovery` package is pinned at
`.agents/skills/port-authority/` and recorded in
`docs/validation/port-authority-adoption.json`, with its runtime modules active
in `scripts/` (`free-ports.mjs`, `validation-lock.mjs`, `recover-lock.mjs`,
`runtime-environment.mjs`, `host-capabilities.mjs`; legacy `serial-lock.mjs` is
retired). Per-control readiness: read-only port inventory and managed startup/
smoke lifecycles (`CORE_VERIFIED`), non-reclaim version-2 serialization via
`validation-lock.mjs --advanced` (`ADVANCED_VERIFIED`), standing quiescent
recovery via `scripts/recover-lock.mjs` (`INSTALLED`), and live reclaim of
pre-existing listeners (`NOT_ENABLED`; `scripts/host-capabilities.mjs` remains
deliberately unavailable). See `docs/validation/port-authority-migration.md`,
`docs/port-authority.md`, and `docs/validation/standing-recovery-maintenance.md`
for caller mappings and evidence. Do not strip production indicators, enable
live reclaim without genuine host attestation and authorization, signal
pre-existing processes, restart unrelated services, or delete uncertain leases.

The current Failure Gate authority is `.agents/skills/failure-gate-unified/SKILL.md`
and all normative references in that package (four governed files in total).
Read the applicable references;
verify the full-contract pin, not only the core hash, before gate operations.

Publish complete `UNADMITTED_NATIVE_DRAFT` proposals without ledger writes.
Read-only preparation uses `npm run gate:draft -- --spec <spec.json>`.
Before implementation, execution admission uses `npm run gate:new -- --spec <spec.json>`:
one provisioned UUID, one bound tier, complete declarations, and a sealed plan.
Never manufacture an ID or implement an unprovisioned task. Legacy tasks keep
their original IDs and records and are not rebound to Unified.

Before implementation, run the admitted plan's Agent-first preflight using
`TASK_ID` and `TASK_PLAN_FILE` with `npm run gate:guard -- --tier <bound-tier>`.
Native Start and ordinary editor writes are not intercepted by this local gate.
Ordinary approval, cancellation and scope are the Agent's responsibility.
Local notes are not independent native approval evidence. Never add custom
native-host admission, receipts, callbacks or indirect native authorization checks.
Use a stable local `claim` to reconcile interrupted/uncertain admission; it is
not a native task ID. Historical specs retain their original declaration syntax.

Regression Guard now uses structured `regression` input for new specifications:
`form`, `material`, `rationale`, plus the form's fields documented in
`docs/validation/regression-guard-migration.md`. The canonical core and BOTH
references are pinned in `docs/validation/regression-guard-pin.json`.
Do not supply a caller-selected contract to bypass current rules. The provisioner
records the selected contract inside the existing seal; historical plans retain
their recorded policy. Code checks structure, while the Agent must assess actual
scope, every material boundary, scenario and assertion adequacy before publication,
implementation and delivery. Deferral is explicitly unsupported here.
Emit the skill's classification announcement and retain a revision-bound delivery
handoff outside sealed plans. No independent verifier is required.

If admission or a plan guard fails, follow the canonical skill's
"Installing, updating and repairing the gate" section. Do not work around it.
Gate work requires authentic owner direction and is checked as setup/maintenance,
not a tier PASS. Run `npm run gate:merge-guard` before merges and publication.

See `docs/validation/unified-installation.md` for supported commands and boundaries.
See `docs/validation/unified-host-portable-update.md` for current scoped readiness
and rollback; `modular-migration.md` retains its historical installation evidence.
The prospective bounded-recovery update and its actual maintenance evidence are
in `docs/validation/unified-bounded-recovery-update.md`. Diagnose the failing
executor's policy, selected full contract, runner and dependency outputs first;
compare destination evidence separately. Inaccessible workers do not establish
main's state or prevent source-only maintenance preserving their old contracts.
Task-executor idleness is not whole-workspace shutdown: unrelated development
services may remain running unless they conflict with task resources or safety.
Bound missing-state searches to accessible relevant evidence; do not repeat one
without new evidence or initialize authority from a partial snapshot. Future
operation after acknowledged loss needs separate authorization, not a ledger reset.
Report maintenance delivery, checks, acceptance, activation and native task status
separately. Deferred acceptance is not PASS or permission to activate. Preserve
existing capability states and explicit obligations; do not disable unrelated
accepted capabilities or invent a generic readiness flag.
Check the actual executing checkout's full contract, runner, policy and dependency
outputs; `gate:status` reports local availability, not admission or host acceptance.
Fresh process, isolated task-worker, workspace restart and restore are distinct
observations. Unavailable non-disruptive workspace-restart capability alone does
not universally deny admission. Keep dependent safety prerequisites and explicit
owner-selected restart obligations until specifically amended. Do not fake
acceptance or bypass contract integrity, sealed plans, binding or bounded execution.
Historical single-file records retain their original handlers.

Main edits do not synchronize running task copies. Inspect their actual files and
dependencies before execution; no supported refresh is assumed. Execution handoff
requires owner authorization, one confirmed-idle prior executor, unchanged approved
scope and destination admission/reconciliation of accessible reservations and locks.
BLOCKED status alone is not proof of quiescence. No automatic relocation, ledger
copy/reset, duplicate task or silent rebinding. Missing transfer capabilities and
inaccessible state block only dependent work, not unrelated maintenance.
Local delivery, bound validation and native task status are separate. Reconcile a
label only through supported native interfaces with authority; never rerun stale
implementation or invent an API solely to change the label.

## Follow-up task guidance

Before preparing or displaying follow-up suggestions, read
`.agents/skills/follow-up-tasks/SKILL.md` and its applicable normative reference.
Use this canonical project customization alongside current platform instructions.
Do not edit `.local` runtime copies, claim to disable their loading, or override
higher-priority rules or actual tool schemas. If a relevant conflict remains,
report it before publication rather than using a fallback creation route.
Determine Unified and Regression Guard adoption separately; prepare complete
proposals without unnecessary ledger writes, then perform applicable execution
admission before implementation. Preserve the dedicated follow-up route, parent/
category linkage, batch and one-shot limits, standalone offer requirement and
uncertain-outcome safeguards. No installation test may publish dummy tasks or
consume the real follow-up opportunity.

Current package identity and snapshot: `docs/validation/follow-up-tasks-pin.json`.
Do not overlap existing/downstream tasks, repeat uncertain publication writes or
fall back to general task creation. No independent reviewer is selected.

## CI Validation Parity

Use the canonical `.agents/skills/ci-validation-parity/SKILL.md` for read-only
local-versus-remote validation and production-build parity analysis. Reuse the
existing coverage map in `docs/validation/ci-validation-parity.md` (alongside
`docs/validation/github-actions.md`) and refresh only affected rows when
workflows, `docs/validation/manifest.json`, validation scripts, or production
build targets change. Do not trigger or modify remote workflows from parity
analysis; route authorized CI edits to `install-github-actions`.

## Git Workflow

Use the canonical `.agents/skills/git-workflow/SKILL.md` as the standard Git
procedure for pre-task baseline checks, post-task change isolation, session sync,
file exclusion policy, Dependabot updates, release tagging, and read-only health
reviews. Apply it alongside Failure Gate Unified, Regression Guard, and CI
Validation Parity without adding new Git hooks, daemons, scheduled scans,
validation tiers, or duplicate CI workflows. Never silently untrack pre-existing
legacy files, rewrite Git history, force-push, or mutate remote GitHub settings
without explicit authorization. See `docs/validation/git-workflow.md` for setup
evidence, deferred legacy tracked-file inventory, and remote prerequisite status.

