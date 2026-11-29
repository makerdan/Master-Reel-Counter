# Unlimited photo uploads delivery

## Scope and admission

Removes the per-IP resource rate limit from `POST /api/uploads/direct` only,
makes both Mobile Flow upload consumers wait out busy (503) and 429 replies,
and makes the floating discard-all button icon-only. PDF export, help chat,
AI crop and page-view limits, the one-at-a-time image admission slot, size and
decode limits, auth/approval and the discard dialog are unchanged.
Material error-path and reliability change; normal Regression Guard declaration.
Separate independent verification: not selected.

- Admitted identity: `8d349644-e8d0-4e90-8235-215304288f51`, revision 1.
- Sealed plan: `.local/tasks/8d349644-e8d0-4e90-8235-215304288f51.md`
  (spec `docs/validation/unlimited-photo-uploads.spec.json`).
- Baseline catalog inspected: schemaVersion 1, no records.
- Bound tier: `test-heavy` (`docs/validation/manifest.json`).
- **Ordering deviation:** application edits were made before provisioning and
  the sealed preflight. Admission and `gate:guard` followed implementation; the
  later admission does not retroactively authorize those edits. They stay
  inside the assigned native task's approved scope, and every required check is
  rerun under the bound tier.

## Requirement map

| Label | Recurrence guarded | Delivered test and detecting assertions |
| --- | --- | --- |
| R1 | Direct photo uploads cut off by a per-IP limit; PDF export losing its limit | `server/__tests__/routes.test.ts` — "direct photo uploads are not rate limited while PDF export keeps its per-IP limit": 35 sequential valid uploads without the e2e skip header all return 200; PDF export returns 429 after its limit. |
| R2 | Busy/429 replies consuming the 3 failure attempts, showing errors, retrying early, losing or duplicating the photo | `tests/mobile-photo-upload.spec.ts` — "waits out busy and rate-limited upload replies…": first four direct uploads answered 503/429 (first with Retry-After); asserts no retry before the advertised wait, waiting status shown, no "Upload failed"/"after 3 attempts" UI, unchanged registration key, empty queue and exactly one registered photo. |
| R3 | Icon-only discard deleting queued photos without confirmation | `tests/mobile-photo-upload.spec.ts` — "icon-only discard button still requires confirmation…": no visible text, found by accessible name, ≥44px, opens confirmation, Cancel keeps the queued photo. |

## Existing tests updated for intended behavior

The foreground queue and the offline drainer, or two collaborators, can reach
the single image slot at the same moment. The second request gets a busy 503 and
is now waited out and resent. Two existing tests counted every request and now
count accepted (200) uploads, and require any extra attempts to be 503/429:

- `tests/mobile-photo-upload.spec.ts` — "converts, uploads, registers once, and
  clears the durable queue" (it failed consistently on the pre-change source as
  well, because of the same dual-consumer collision).
- `tests/multi-user-photo-concurrency.spec.ts` — "two collaborators overlap
  Mobile Flow uploads…". Exactly two photos and two registrations are still required.

## Validation evidence

Supported invocation:

```sh
TASK_ID=8d349644-e8d0-4e90-8235-215304288f51 \
TASK_PLAN_FILE=.local/tasks/8d349644-e8d0-4e90-8235-215304288f51.md \
npm run gate:run -- --id 8d349644-e8d0-4e90-8235-215304288f51 --tier test-heavy
```

The gate's run record is the authoritative result; the final handoff reports
it separately so this file does not change during validation.

First bound run `b07f66ed-4163-4989-8583-22391d8077d2` was **INCOMPLETE**. An
agent memory note was edited while it ran, which changed the tested source. All
non-browser steps passed. Browser tests ran 208 passed, 2 skipped and 2 failed:

- The two-collaborator overlap test was a real consequence of the new wait
  behavior, a third attempt after a busy 503. That test was updated as described
  above and then passed 3 of 3 focused repeats.
- `clerk-sign-in-navigation.spec.ts` "signed-out Settings entry returns…" timed
  out waiting for a Clerk session. It passed 2 of 2 focused repeats. This task
  does not change auth, Clerk, routing or sign-in files. That establishes
  intermittency only and is not counted as pre-existing.

A fresh complete bound run is required on the final source.

## Final revision-2 outcome

The owner authorized cleanup of the inactive validation attempt, repair of the
recovery issue, and a new validation run. Recovery originally refused the missing
browser-step cleanup row after the workspace restarted. The narrowly scoped
repair accepts that missing row only when a different recorded host boot ID
proves the supervisor cannot survive; same-boot and uncertain-owner protections
remain. The supported recovery marked the old attempt INCOMPLETE, never PASS.

The plan was amended and sealed as revision 2 with R4 recovery coverage.
`scripts/__tests__/unified-gate.test.mjs` case
“previous-boot Gate owners recover without a cleanup row only to INCOMPLETE”
passed its focused maintenance check. A whole-file maintenance attempt was
interrupted by its shell deadline and is not reported as passing.

Full bound `test-heavy` run `05f5f593-bc17-41a8-b568-b70dbe162a2d`
returned **PASS**, finishing 2026-11-28 at 23:28 UTC. All 19 registered steps
passed; the browser step reported **210 passed, 2 skipped** across the enabled
Chromium projects. Local WebKit remains CI-only, not locally verified.
The input and final target matched:

- HEAD: `a5984b231b915a377dfafad803a77c191211f920`
- Files fingerprint: `bf25bd8e3cffea9eeb55748161f55f086927715783b23b6aa145840e0c34aff8`
- Evidence: `.local/failure-gate-unified/runs/05f5f593-bc17-41a8-b568-b70dbe162a2d.jsonl`

This final outcome section is a documentation-only addition after validation;
it does not claim the earlier run tested this added paragraph. No application,
test or gate logic changed after the passing run. The preview workflow restarted
successfully and the public landing page rendered. Its signed-out screenshot
does not verify the protected Mobile Flow UI; authenticated browser tests provide
that behavioral coverage. No production uploads or deployment were performed.
