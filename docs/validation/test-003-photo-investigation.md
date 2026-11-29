# Test 003 photo investigation

## Disposition

**Investigation closed at the owner's request — recovery remains blocked.**
The owner requested task completion after receiving the access blocker and
failed validation results. This handoff is not an execution plan, successful
validation, or proof of recovery. Completion is requested for the documented
investigation only; the original photo has not been identified or recovered.
No application behavior changes or production writes were performed.

Source inspected: `49be987c1c0aed34023a40900afc9ed97ad30fa1`.
Read-only discovery preceded execution admission. The original dispatched
description was `UNADMITTED_NATIVE_DRAFT`. Following the owner-authorized Main
update, the unchanged investigation/recovery scope was admitted on November 28,
2026 as local identity `843c258d-7d93-43f5-b4c7-ab7d35eacc33`, revision 1,
bound only to `test-heavy`. The supported guard returned `ADMITTED`.
Plan hash: `a609eabe29edd12e52f0ba0047d29126ff789a79a046439fe257906e2d3b053c`.
The earlier read-only observations are not retrospectively described as
admitted workload execution.

## Actual observations

- The owner confirmed the original device is an iPhone 15 Pro using Safari.
  The original screen still showed a pending image and retry text.
- The owner placed the incident around November 27, 2026, 1:20 p.m.
  America/Chicago (19:20 UTC), and confirmed no Mac is available for
  owner-assisted inspection of that Safari tab.
- The supplied screenshot shows `image.jpg` retrying on attempt 3 and a pending
  count of one. The visible capture controls do not establish the queued
  image's stored aisle, section, or notes.
- Supported deployment inspection reported a public autoscale deployment at
  `https://master-reel-counter-ai.replit.app` with a successful current build.
  This does not establish that the inspected workspace source equals the
  deployed application.
- A read-only production query found one session named Test 003, session ID 4.
  A scoped aggregate query found 30 saved photos and 30 non-null registration
  keys. No individual queued item was matched to those records.

### Production-log investigation

The read-only production investigation reported these observations for
November 27, 2026 (UTC). These are route-level candidates, not attribution to
the owner's pending image:

| Window | Observation |
| --- | --- |
| 19:15:01–19:22:56 | 24 successful direct-upload responses and 24 successful `POST /api/sessions/4/photos` responses |
| 19:23:28–19:26:26 | 32 direct-upload responses with status 429 |
| 19:46:27–19:48:25 | 25 direct-upload responses with status 500 |
| 19:46:27–19:48:26 | 29 `Unexpected end of form` error entries |
| 19:42:43–19:48:11 | 38 storage-existence timeout entries; object paths deliberately omitted |
| Through 19:49:46 | 19 additional direct-upload responses with status 429 |
| 19:46:20–19:46:22 | Brief session-4 GET authorization failures followed by successful GET responses |

The investigation found no registration-specific failure establishing this
item's cause and no build in the incident window. Route counts cannot establish
which account, device, or image produced a response. The later errors must not
be treated as the original 1:20 p.m. failure.

The two production database reads were:

```sql
SELECT id, name FROM counting_sessions WHERE name = $1 LIMIT 5
-- parameter: Test 003

SELECT count(*)::int AS saved_photos,
       count(*) FILTER (WHERE registration_key IS NOT NULL)::int
         AS photos_with_registration_identity
FROM photos WHERE session_id = $1
-- parameter: 4
```

## Requirement-to-evidence map

| Requirement | Actual evidence | Remaining gap |
| --- | --- | --- |
| R1 — Preserve original queue bytes | No queue mutation, retry, discard, storage clearing, object deletion, or production write was initiated. Owner reported the item still pending. | Blob existence, byte length, integrity, ownership, and retained upload path have not been read. Preservation was not independently verified. |
| R2 — Identify the failing stage | Workspace source separates direct multipart upload from photo registration; production logs contain candidate upload failures. | No queue ID, registration key, retained object path, item-specific request/status, or original-tab inspection is available. Cause remains unknown. |
| R3 — Exactly one persistent, decodable recovered photo | Existing session contains 30 registered photos. | The incident photo was not identified or recovered. Decoding, original stored metadata, uniqueness, reopening, and post-registration queue removal are all unverified. |

## Exact access blocker and safe continuation

This workspace cannot inspect the original iPhone Safari tab's IndexedDB.
The owner has no Mac available for the identified remote-inspection route.
A fresh browser, development preview, or database aggregate cannot supply
the missing original-tab state. No alternate supported original-device
inspection capability was established.

Do not discard the item, clear browser data, reinstall the app, reselect the
image as a new upload, or manually edit queue/database records. No retry is
recommended until the existing item's identity can be checked for a saved result.

When owner-assisted access to the original tab becomes available:

1. Complete supported admission and guarding of the approved scope, retaining
   its intended `test-heavy` tier.
2. Read only the relevant session/owner-scoped item. Preserve its blob and
   inspect its registration key, retained upload-path state, byte length,
   stored location/notes, and claim state without changing them.
3. Check that registration identity against session 4's saved photos before
   deciding whether any write is necessary. A match must be verified, not
   inferred from the filename or visible capture controls.
4. Correlate an item-specific request/status if the cause is still unknown.
   Never request cookies, credentials, full browser-storage exports, or a HAR
   containing authentication material.
5. Only when safe, use the existing workflow for this single item, preserving
   its registration identity and retained upload path. Stop if a code change
   or unsupported operation is required.
6. Verify one saved image decodes, retains the item's stored metadata,
   survives reopening, and leaves the queue only after confirmed registration.

If no supported original-tab access can be obtained, retain this blocker.
Do not convert the observed 429s or multipart errors into a speculative repair.

## Validation and guard disposition

- Bound validation: `test-heavy`, using the supported admitted
  `npm run gate:run -- --tier test-heavy` route. **FAIL**, not PASS.
- Full run `d450633c-374b-477b-959f-5758d80edb5f` tested merge
  `3dc9e28f324e81dd451d0a8d8d36409f98c3b6dc`, incorporating Main through
  `ce2093259055ed82236a883872299dbaef2ebfd7` and preserving this report.
  The first ten steps passed: startup smoke, startup boundaries, schema check,
  migration contract, release schema contract, workspace skill contract,
  typecheck, storage lint, port-reference scan, and storage-lint contract.
  `unit-tests` then reported 431 passed, 5 failed and 1 skipped.
  The later eight steps, including `browser-tests`, were not reached.
- The supported isolated diagnostic for
  `scripts/__tests__/dependency-tooling-security.test.mjs`, run
  `23bbf067-e8c2-41b9-973b-0c05a046bc28`, also failed. Its structured
  evidence identifies these five failing cases:
  - `storage XML parser bounds unterminated stop-node tags and preserves valid XML`
  - `tooling consumers and every installed lockfile copy exclude affected versions`
  - `root/ lockfile and installed copies exclude all active assigned vulnerabilities`
  - `artifacts/mockup-sandbox/ lockfile and installed copies exclude all active assigned vulnerabilities`
  - `sandbox Vite, CSS and Babel consumers resolve patched dependencies`
- Direct read-only version inspection found installed Vite 7.3.7 in both the
  root and sandbox, while both merged lockfiles specify 7.3.8. This proves
  installation drift, but does not by itself explain every failing assertion.
  No dependencies, tests, baselines or application behavior were changed to
  suppress failures. The baseline catalog remained empty; no failures were
  waived or classified as pre-existing. These failures require resolution
  before a full-tier PASS can be claimed.
- Run records are retrievable under `.local/failure-gate-unified/runs/` using
  the exact run IDs above. The isolated diagnostic is not a substitute for
  the full bound tier or evidence of production recovery.
- The existing development workflow was restarted after the merge and reached
  ready state on port 5000. A public landing-page screenshot loaded; protected
  signed-in Mobile Flow and the original iPhone queue were not visually verified.
- Existing `tests/mobile-photo-upload.spec.ts` cases cover durable registration
  identity and retained upload-path recovery in isolated browser fixtures.
  Their source is not proof of an executed check or of production recovery.
- The task's self-satisfying investigation/verification declaration remains
  applicable only while no application behavior is changed.
- Local validation cannot establish the state of the original Safari queue.
  The blocked operational recovery is separate from any future local result.
- No product defect was verified, so no targeted code repair or new recurrence
  test is claimed. A later evidence-backed repair needs its own approved scope
  and concrete affected-layer detecting assertion.
- Separate independent verification was not selected.

## Related investigation delivered on Main

The merged `docs/validation/incomplete-photo-upload-investigation.md` establishes
that an HTTP-complete multipart body missing its closing boundary can produce
`Unexpected end of form` and a generic 500 before the upload handler. It reports
safe isolated cleanup but does not attribute that condition to this original
photo or establish its successful recovery. Preserve that distinction; do not
retry this image merely because a related investigation has merged.

## Architecture and operations decision

Retain the existing owner-scoped durable queue, registration identity, saved
upload-path reuse, and confirmed-registration cleanup safeguards. Defer recovery
pending item-level evidence. No chunking redesign, telemetry system, new
infrastructure, deployment, authentication change, schema change, or cleanup
operation is justified by the evidence obtained here.
