# Startup safety — preservation-only delivery, migration incomplete

## Owner-approved preservation amendment

The owner approved **preservation-only delivery and administrative closeout** in
the active conversation. Local identity
`e55d5093-2bf0-4e6b-8b46-f40852ae96e6` remains the same; supported amendment
revision 2 has seal
`557d6fe93a692da0cc706ba058c9854ea204138f8b5d03f74c1baf99d57b9cb8`.
The original test-heavy binding and 900000 ms budget remain intact. Revision 1,
its plan, seals, diagnostics and unfinished requirements are preserved, not
retroactively reclassified or validated.

The runtime/config/test edits described below are now **inactive archival
content**, not the active merge contribution. Their exact source checkpoint,
base, patch, hashes, original plan/handoff and raw diagnostics are retained in
`startup-safety-preservation/`. All twelve formerly changed active paths match
main, including startup, smoke, shared process ownership, browser settings,
their tests and port metadata; the two task-added runtime helpers are absent
from active source. Unrelated main changes remain independent.

Preservation checks establish patch reconstruction, evidence integrity,
no active contribution and lossless registry history reconciliation. They do
not establish a test-heavy PASS. No fixture, acceptance run, service restart,
indicator change or deployment is part of this delivery.

The supported administrative closeout records `completionMode: owner_direction`
with local technical `INCOMPLETE`. Native completion is only for the approved
preservation-only delivery. It is not cancellation of the native task or
successful completion of the original migration.

**Final technical disposition:** implementation partially staged, archived and
inactive; unit diagnostic **332 passed and 1 failed**; positive lifecycle
acceptance unavailable; runtime activation not established.

## Historical implementation and evidence

The following sections preserve revision 1's scope and results. References to
staged code refer to the archived source, not the active files after revision 2.

## Status and scope

**Original migration: BLOCKED / INCOMPLETE. Not migration completion or runtime activation.**
No CORE_VERIFIED claim. Separate review not selected. No deployment, existing
service restart, pre-existing listener signal, indicator removal or lease deletion.
The application workflow was `not_started`; the unrelated component preview was
running and was left untouched. Existing named resources, priorities, reentry,
gate writer exclusion, tier definitions and the 900000ms heavy budget are unchanged.

Owner direction in the active conversation: **Approve scoped implementation**.
Admission: `e55d5093-2bf0-4e6b-8b46-f40852ae96e6`, sealed revision 1,
plan hash `707ae2da8ea3821946bed7a9cb0d32802d48fde2fd32365e60142fd86c00b26c`.
Original plan: `startup-safety-preservation/original-plan.md`, byte-matched to
the revision 1 seal. The local plan path now holds the supported revision 2
amendment; do not use restore-plan to imply restoration of an old executable seal.
Unified contract: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
Regression Guard: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
Port Authority package remains the independently pinned staged package; no
canonical skill bytes, advanced adapter or serialization runtime was replaced.

Classification: material concurrency/lifecycle, reliability, error-path and
compatibility; normal guard. Baseline catalog was valid with no records.
`gate:new` provisioned the identity; `gate:guard -- --tier test-heavy` returned
ADMITTED before application edits. `gate:status` verified current contract and
dependencies but listed missing local plans for historical records, explicitly
scoped to those records. No old plans or seals were edited.

## Requirement-to-delivery map

The admitted scope freezes applicable C01–C12 outcomes and expected cases before
implementation. This map is outside the seal and distinguishes planned work from
observed evidence. The source below is a **partial staged fork**, not an accepted
cutover of the user's existing managed services.

| Boundary / requirements | Staged source and planned detecting assertion | Observed evidence / remaining gap |
|---|---|---|
| Authority/current inputs C01, unchanged policy C05/C10 | Approved scope, admitted revision, unchanged `docs/validation/manifest.json`; preserve all database/version, scanner, collision, scheduling and HMR checks | Admission passed. No workload amendment or gate maintenance. Full tier not passed. |
| Inventory C02/C03 | `scripts/free-ports.mjs`, `scripts/lib/port-inventory.mjs`; non-signaling complete TCP discovery, positively disabled IPv6 only, protected busy, unknown/invalid/production/disabled/recursive nonzero. `scripts/port-authority-test.mjs` retains scanner fixtures and adapts unrelated/shared/replacement/multi-process liveness assertions | Staged; complete port harness not run. CLI contains no signal path. Unknown/free synthetic cases and direct zero-signal instrumentation still need complete delivered-tier evidence. |
| Startup C04/C06/C08 | `scripts/dev-supervisor.mjs`: bounded inventory child, no cleanup retries, finite readiness and no replacement on initial health/bind failure. `scripts/__tests__/dev-supervisor.test.mjs`: busy failure, valid/invalid ports, real health, crash/restart | Health matrix and busy/invalid cases passed on earlier staged snapshot. Positive crash/restart cannot launch: production-context denial. Explicit bind-race, startup registration and cleanup-error/late-descendant cases remain unfinished. |
| Owned lifecycle C07/C09 | `scripts/lib/owned-process-group.mjs`: exact-incarnation signal recheck, descendant observation, exit rather than inherited-pipe EOF, finite cancellation completion, uncertainty non-success. `browser-validation-lifecycle.test.mjs` existing descendant-cancellation and retained-database contracts remain | Existing lifecycle tests were included in the unit diagnostic, but this is not a complete safety proof. Startup registration gap, immediate launcher exit, independent containment and injected discovery/cleanup failure need explicit completion and owning cases before any activation claim. No uncertain lease was deleted. |
| Health C04/C06 | `scripts/lib/backend-health.mjs`: HTTP 200, JSON media type, bounded 16384-byte body, parsed `ok:true`, no redirect following, finite headers/body cancellation. Supervisor additionally compares owned listener identities before/after probe; no new health fields. Existing server candidate/build fields remain unchanged | Healthy, HTML200, redirect, malformed, wrong media, unhealthy, oversize, wrong status, stalled headers/body, connection failure and pre-cancelled checks passed in the first diagnostic. Listener-ownership comparison was added afterward and lacks positive host evidence. |
| Smoke C04/C07/C08 | `scripts/startup-smoke.sh` retains PostgreSQL identity/version preflight, delegates via `exec` to the same supervised one-shot startup; obsolete bare-PGID cleanup removed. Existing smoke fixture now sets JSON media type | Staged, not run. Final removal of dead shell cleanup occurred after diagnostics. Smoke-specific health/error/cleanup additions remain required; current shell prerequisites retained. |
| Browser C04/C07 | `playwright.config.ts` refuses reuse and remote/mismatched local target; existing `run-browser-tests.mjs` owned database teardown retained. `playwright-config-coverage.test.mjs` adds config assertion | Unit diagnostic included the configuration test. Real wrong-database refusal, cleanup-failure retention and full browser/HMR execution still required. |
| Acceptance/reporting C11/C12 | Two consecutive qualifying authorized heavy host runs at one delivered snapshot, no manual intervention; actual changed callers, not package fixtures | **0 qualifying runs. BLOCKED.** No service was restarted or controls activated. Bundle/package adoption metadata remains staged; this document does not supersede it. |

## Raw diagnostic evidence

All diagnostics used the provisioned TASK_ID, TASK_PLAN_FILE and
`npm run gate:run -- --tier test-heavy`, not direct test invocation.
No full heavy result or positive host acceptance is inferred.

| Run / workload | Tested source filesHash | Raw result / deadline / cleanup | Assessment |
|---|---|---|---|
| `9da2d0b7-661c-404f-b18b-7b75c6f6818d`, unit-tests selected supervisor file | See registry run target | exit 1, signal null; no deadline or interruption; cleanupComplete true; 13 passed, 1 cancelled | Initial fixture teardown waited for an already-exited supervisor; harness repaired afterward. Not pre-existing provenance. |
| `4b1dceb6-082f-46b9-8563-7cfea3248c51`, complete unit-tests diagnostic | `d0855bf050481a712f56cb83ced56d2c2e79aef776f1891320068e41529dea26` | exit 1, signal null; 47273ms; no deadline/interruption; cleanupComplete true; 332 passed, 1 failed | Required startup case failed; not a full-tier PASS. |
| `441383a3-92a5-4089-a77f-7919c2ac3047`, selected crash/restart case with explicit fixture stderr | `54d2a782e77768ad79e081a247f7672ba5c9dd79e741e73459fe4c838749e27c` | exit 1, signal null; 16160ms; no deadline/interruption; cleanupComplete true | Captured CLI `PROHIBITED`, code 2, production indicators prohibit startup inventory. Positive case failed before launch. No passing retry. |

Raw records: `.local/failure-gate-unified/runs/<run-id>.jsonl`; selected tests also
have `<run-id>.tests.json`. Byte-preserved copies are retained in
`startup-safety-preservation/evidence/`. Registry preserves the admitted plan and run summaries.
Unit output is bounded by the existing reporter; its tail alone did not identify
the failure. The supported selected retry captured the fixture's stderr to
establish the actual denial, without changing reporter/gate policy.

## Exact continuation prerequisite

The actual executing host denies positive startup admission because production
indicators are present. This is current observed evidence, not an inference from
historical package reports. Do not unset those indicators, install fake host
attestation, weaken denial or mark the positive case skipped/passed.

Continue positive startup testing only in a genuinely supported, permitted
development execution context, or after discovery and authorization of a real
host equivalent satisfying the applicable outcomes. A generic approval flag is
not such a capability. If execution moves, establish the original executor idle
and use supported destination admission/reconciliation with preserved identity,
plan and records; do not copy/reset a ledger or rebind silently.

These prerequisites and unfinished requirements remain unresolved, not satisfied
by preservation. Any future implementation needs explicit authorization and a
supported admission appropriate to that future scope; do not reuse a closed
identity or apply this patch automatically. Original acceptance would require
finishing the gaps above and two qualifying consecutive heavy host runs at the
delivered snapshot, with raw ownership, health and cleanup evidence and per-caller
outcomes. No such run occurred here.
Existing service restart would still need exact service/port/routing/consequence
disclosure and applicable disruption approval. No additional follow-up proposal
owns or defers these unfinished requirements; they remain documented here as
unfulfilled original migration scope, not as delivered guards or accepted work.
