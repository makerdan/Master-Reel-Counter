# Production photo handoff definition delivery

## Context and scope

Definition-only delivery for assigned task 1082; the archived production task 1081
is unchanged and was not resumed. Local execution plan
`b965c43f-07ba-4c3d-8762-890d80e1489a`, revision 1, plan SHA-256
`dee37556ff5be50524975795ca78372760714bfc8ad06f9e8c4368753434d510`.
Agent-first `gate:guard -- --tier test-fast` returned ADMITTED before package edits.

Current full Failure Gate contract:
`5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
Adopted Regression Guard:
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
Classification: excluded, purely additive independent instruction package; no
existing behavior, contract, admission or workload changes. Separate read-only
verification: not selected. No recurrence test or test-of-a-test is required.

Preflight comparison: approved scope remains current and proportionate. Retain
the bounded procedure; simplify it into one canonical package; defer automation,
gate changes and app repairs because definition authoring does not need them.
The current checkout's gate dependencies and full contract checks are available.
`gate:status` also reports missing local plan files for unrelated historical
identities, explicitly scoped to those records, not this task's admission.
Baseline catalog inspection found valid schemaVersion 1 and no records.

## Delivered requirement map and instruction assessment

Package:
- `.agents/skills/production-photo-handoff/SKILL.md`
- `.agents/skills/production-photo-handoff/references/run-checklist.md`

These assessments inspect instructions only; none is a live production result.

| Label / scenario | Actual instruction coverage | Assessment |
|---|---|---|
| R1 Success | Core invocation/preparation plus checklist sections 1–4 require the exact authorized origin, one JPEG/Session, real Mobile Flow upload/registration, unique saved identity, dimensions/location, queue clearance, both decodes, reload/reopening and cleanup. | Covered by text; production unobserved. |
| R2 Blocked authentication or permission | Core preparation separates write authority, normal authentication, account permissions and guarded route; checklist stops on missing access without provisioning or inferred PASS. | Covered by text. |
| R3 Failure before registration | Manifest captures creation events immediately; bounded uncertain-write reconciliation forbids blind resubmission; cleanup runs even after intermediate failure. | Covered by text. |
| R4 Partial upload / cleanup failure | Object path is retained even without registration; only existing authorized app cleanup is allowed; orphan and residual identifiers remain visible when no route exists. Trash alone is insufficient. | Covered by text. |
| R5 Proven pending-transfer interaction | Checklist section 2 requires real transfer start, both visible field changes, displayed values and pending proof before completion; queue/offline-only evidence is rejected. | Covered by text. |
| R6 Too-fast upload | Only supported bounded run-scoped timing intervention preserving real traffic is allowed; no second photo or fabricated result; missing overlap is INCOMPLETE. | Covered by text. |
| R7 Capture metadata | Original Session, aisle and section at queueing are recorded; later displayed values must differ; saved original values and stable ID/object/name/dimensions are checked initially and after reload/reopening. | Covered by text. |
| R8 Repeated invocation | Each run reads current contracts/workloads and authorization, uses a fresh namespace/context/manifest and never inherits archived identity, permission or results. | Covered by text. |
| R9 Privacy and claim boundary | Core and checklist exclude fixture imports, development cookies, raw protected data, screenshots/traces, broad tests, hardware/OS background claims, app repairs and production execution during installation. | Covered by text. |

## Local validation evidence

The assigned tier is `test-fast`, defined in `docs/validation/manifest.json`:
typecheck, storage-lint, storage-lint-contract. Supported invocation:

```sh
TASK_ID=b965c43f-07ba-4c3d-8762-890d80e1489a \
TASK_PLAN_FILE=.local/tasks/b965c43f-07ba-4c3d-8762-890d80e1489a.md \
npm run gate:run -- --tier test-fast
```

The supported registry/run record for this identity and revision holds the actual
result, tested target fingerprint and step evidence after dispatch. This handoff
is finalized before that dispatch so it does not invalidate the target by editing
documentation during or after validation. This command listing is not itself PASS.
Delivery reports the observed result separately.

No new workloads, test configuration, runtime mirror, shared publication,
application changes, live request, upload or account provisioning were introduced.
No production authentication, write authorization, live behavior, cleanup or
deployed build identity was observed during definition installation. Definition
presence does not establish runtime discovery, deployment or a live passing check.

## Usage

> Run production-photo-handoff for Master Reel Counter.

The required reference contains the copyable per-run result/resource template.
Future execution still requires applicable current authorization, admission,
normal existing-account access and an actually supported guarded observation route.
No additional actionable defect was established by this definition-only work;
automation and live execution remain explicitly outside this assignment.
