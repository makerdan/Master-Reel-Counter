# Explicit root choice restoration — delivery handoff

## Context

- Assigned pure-test scope: preserve an explicit same-location root choice when
  restoring a trashed parent, with an untouched restoration control.
- Local plan: `.local/tasks/a5450515-5da1-41ee-97aa-d73ced0fdecc.md`, revision 1.
- Unified contract: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Regression Guard contract:
  `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: self-satisfying, non-material, pure test additions. No production
  code or restoration policy changes are authorized or delivered.
- Pre-implementation admission: `gate:new` provisioned the stable claim
  `folder-restoration-explicit-root-choice`; `gate:guard --tier test-heavy`
  returned ADMITTED for revision 1. Baseline catalog inspected: no records.
- Target: `tests/folder-expand.spec.ts`, case
  `explicit root choice before parent restore preserves the subtree and session`.
  The run records bind the tested source fingerprint; generated reports are local.
- Bound tier: `test-heavy`, defined in `docs/validation/manifest.json`, including
  authenticated browser tests against a disposable database. Missing prerequisites
  block execution; no reduced workload substitutes for the full tier.
- Separate read-only verification: not selected.

## Requirement map

| Label | Expected outcome | Delivered assertions | Evidence / gaps |
| --- | --- | --- | --- |
| R1 | Explicit root choice survives parent restoration | Both children first become parentless with parent snapshots; PATCH already-root C with null clears only C's snapshot, verified from response and a fresh list. Restore P; C remains active at root with null snapshot. | Delivered; passed in the full bound run below. |
| R2 | Untouched equivalent child restores normally | Control has its own grandchild and session, receives no PATCH, retains its snapshot before restore, then reattaches to P with null snapshot; its descendants and session links remain intact. | Delivered; passed in the full bound run below. |
| R3 | Descendants and original session remain reachable | Fresh API reads retain both grandchildren's parent IDs and original sessions' IDs/folder IDs. Reload dashboard; expand P/control and C normally, see descendants and both session cards, open C's original session and check exact route and name. | Delivered; passed in the full bound run below. |

## Detecting power

If explicit same-location parent choices stop clearing the snapshot, the immediate
PATCH and fresh-list assertions fail. If restore reattaches children irrespective
of cleared snapshots, C's post-restore parent assertion fails. If restoration stops
reattaching all children, the untouched control fails. Missing records cannot pass
as null because assertions match the full record rather than optional fields.
The browser checks independently cover ordinary access after reload.

## Validation

Required invocation:

```sh
env -u REPLIT_DEV_DOMAIN TASK_ID=a5450515-5da1-41ee-97aa-d73ced0fdecc \
  TASK_PLAN_FILE=.local/tasks/a5450515-5da1-41ee-97aa-d73ced0fdecc.md \
  npm run gate:run -- --tier test-heavy
```

### Observed result: PASS

- Full bound run: `95f6eb69-99a2-4157-a283-d576b1f90cf5`, plan revision 1.
- Started `2026-10-27T21:02:14.533Z`; finished `2026-10-27T21:15:40.883Z`.
- Tested HEAD: `7289b31e19c0837d97689ba48d649f7b3021fa2e` with the
  uncommitted test/spec/handoff additions described here.
- Starting and ending source fingerprint:
  `6cb576c34885c2003653d71d1248ec81ade544bbf55a2e27b3d7495a6a77c696`.
- All 19 registered steps passed; no steps were omitted or unreached.
- Browser report: 102 passed, 2 skipped, 0 unexpected failures, 0 flaky tests.
  The new Chromium case passed in 3761 ms; all four folder-expand cases passed.
  The existing skips do not include this task's case; no filters, skip flags or
  tier changes were added for this task. No retries were needed.
- Local evidence: `.local/failure-gate-unified/runs/95f6eb69-99a2-4157-a283-d576b1f90cf5.jsonl`
  and `test-results/failure-gate/playwright.json` (generated, not source deliverables).
- Public unauthenticated landing-page screenshot loaded successfully. Protected
  dashboard/session rendering was verified by the authenticated browser workload,
  not the unauthenticated screenshot.
- Only this handoff's result fields were updated after the run; no tested
  application, test, configuration or dependency bytes changed afterward.

## Scope and remaining gaps

No production defects were observed or repaired. All assigned assertions were
delivered. Separate proposed test-only follow-ups cover non-root promotion and
metadata-only updates; neither is needed to satisfy the explicit-root requirement.
