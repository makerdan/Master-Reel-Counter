# Locked-session write protection

## Context

- Assigned task: 1259; admitted local plan `515b5335-90ff-48aa-bb45-a5925a19eb7f`, revision 1.
- Failure Gate contract: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: material security repair of the existing non-owner session-lock boundary; normal regression declaration, no exceptions or deferred coverage.
- Pre-implementation `gate:guard -- --tier test-standard`: ADMITTED, revision 1.
- Scope and Light comparison: retain the existing route policy and comment transaction boundary; no new framework, feature, migration or authorization flow.
- Separate independent verification: not selected. Platform completion checks remain separate from this delivery map.

## Requirement map

All cases below live in `server/__tests__/session-authorization-cases.ts`,
registered by the canonical `server/__tests__/routes.test.ts` unit entry.
They use production HTTP handlers and a disposable PostgreSQL schema.

| Requirement | Delivered guard | Observable assertions |
| --- | --- | --- |
| Comment create/edit/delete cannot bypass a locked session | Locked editor/viewer mutation matrix | All three HTTP writes return 403; comments, replies and activity remain unchanged. |
| A stale caller snapshot cannot authorize comment writes | Comment storage stale-snapshot case | Each transaction returns `locked`; no callback fires and persisted state remains unchanged. |
| Review cohort, verdict submit/delete/resolve and saved-scan deletion respect locking | Locked editor/viewer mutation matrix | All five writes return 403 with unchanged cohort, decisions and scans; anchored cohort branch also rejects writes. |
| Existing permitted behavior remains | Locked-owner and unlocked-editor positive matrices | Comment create/edit/delete, cohort anchoring, verdict update/resolve/delete and scan deletion succeed with persisted outcomes; locked collaborators retain reads. |

## Validation evidence

Bound tier: `test-standard`, as defined in `docs/validation/manifest.json`.
Invocation:

```sh
TASK_ID=515b5335-90ff-48aa-bb45-a5925a19eb7f \
TASK_PLAN_FILE=.local/tasks/515b5335-90ff-48aa-bb45-a5925a19eb7f.md \
npm run gate:run -- --tier test-standard
```

The authoritative observed result, source fingerprint, step evidence and timestamps
are appended by the runner to this identity's history under
`docs/validation/unified-registry-v2/tasks/51/`. Read that run record for the
outcome; this handoff alone does not assert a passing workload.

No UI changes were made. HTTP tests exercise the protected mutations rather than
relying on a signed-out screenshot as evidence of authorization correctness.

## Observed outcomes

- Full bound-tier run `bdac99fa-2d02-4aeb-9eae-fb239564a4c7`: **FAIL**, not a tier PASS.
  Typechecking, storage lint, port-reference scanning and storage-lint contract
  tests passed. Unit tests reported 418 passed, two failed and one skipped.
  Later tier steps were not reached.
- The two remaining failures are `portable locked installs retain fixed Zod and
  compatible adapters` and `portable locked install resolves only patched Multer
  copies`. Isolated guarded runs `12c4d366-78b6-4b49-9020-0c98d853f8f0` and
  `f0c570ae-6f5a-4012-a1e6-ada3210fce8e` reproduced these failures.
  Their clean installs encounter npm `E403`, `Blocked by Security Policy`,
  downloading the existing pinned `vite-7.3.7.tgz`. Package manifests, lockfiles
  and both failing tests are unchanged by this repair. The policy was not bypassed.
- Focused guarded run `4c5cce25-e06f-4acc-b9ca-a558af4c6051` recorded all ten
  session-authorization cases as executed and passed, including all five new
  cases. Its overall diagnostic outcome remains **INCOMPLETE / EVIDENCE_UNAVAILABLE**:
  the runner rejects imported-module case attribution for a selected entry file.
  These observed case results are not claimed as a diagnostic or full-tier PASS.
- An earlier run caught an overly strict test expectation for viewer error
  messages. That expectation was corrected to preserve existing role-denial
  messages while still asserting 403 and unchanged data.
- The development application restarted and served its signed-out landing page.
  Signed-in UI was not visually verified; production HTTP handlers were tested.

The delivery contains the requested security repair and its regression coverage.
Required aggregate validation remains unsuccessful because of the unrelated
package-download denial. Resolving that prerequisite may require separately
authorized dependency maintenance; no dependency changes or test skips were
introduced here.
