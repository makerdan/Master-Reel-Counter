# Review linked photo thumbnails — delivery handoff

## Rotation coverage delivery — Task 1306

- Scope: browser coverage only; no production, Flagged, Photos Reel, fixture,
  schema, or workload changes. Regression Guard form is self-satisfying,
  material scope false. Independent verification: **not selected**.
- Admission: `10c8ebc2-9204-423c-88d7-de07120d68df`, revision 1, stable claim
  `native-1306-review-linked-photo-rotation`; `gate:guard` returned `ADMITTED`
  before implementation. Plan SHA-256:
  `e80d110af1e73244291b62b73c7fc805c41e1ab11ec02530a3f4c2588c4d6dc9`.
- Unified full contract:
  `93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525`;
  Regression Guard full contract:
  `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Baseline inspected: schema version 1, zero records; no ignored or owned
  baseline. Revision 1 results below are retained as historical evidence.

### Owner-approved test-only amendment — revision 2

The owner answered **Update the upload test** after the full heavy run exposed
the contradictory upload timing assertion. The supported `gate:amend` route
retained task identity and `test-heavy`, sealed revision 2 with plan SHA-256
`821d5d3f178329a1af4a1876e9e0dacae7fc12766cd043f315ed060d60b128e0`,
and `gate:guard --tier test-heavy` returned `ADMITTED` before editing.
Baseline was reinspected: schema version 1, zero records, no ignore or ownership
change. Production, fixture, schema and workload files remain unchanged.

The entire scope is still self-satisfying test work: R1 is the unchanged Review
rotation guard; R2 corrects only the existing upload timing test. No material
product behavior change is included. Separate verification remains not selected.

| Label | Actual amendment delivery | Acceptance |
| --- | --- | --- |
| R2 | `tests/mobile-photo-upload.spec.ts` — **records controlled 429 timing and retained photo identity @mobile-image-orientation** now timestamps attempts with the browser clock, observes the actual persisted deadline after a real mocked 429 with `Retry-After: 120`, advances to one millisecond before that deadline, and checks no retry/registration plus identical queued ID, registration key and blob bytes even after an online event. After expiry it allows real upload/registration and checks the retry timestamp is not early, the queue drains, the original registration key is used and exactly one photo is persisted. | Focused diagnostic passed; also passed in final full heavy run below. Earlier failed runs remain recorded as historical failures, not ignored baselines. |

Detection reasoning: ignoring or shortening the advertised cooldown fails the
future-deadline or pre-expiry attempt checks; lost queued bytes or identity fails
the complete snapshot comparison; a stuck queue fails the post-expiry drain.
Clock advancement replaces a real two-minute wait, not the HTTP request,
durable queue, upload or photo registration. Revision 1's failure is not waived.

Focused diagnostic `62ba3f96-8d1e-44dc-8afe-ddcef55ccaf1` observed
**1 passed, 0 failed/skipped**, mobile Chromium, first attempt; compiler checks
passed. Its diagnostic outcome is **SUCCEEDED**, while the aggregate correctly
remains **INCOMPLETE** because filtered execution cannot satisfy full-tier
acceptance. Cleanup was confirmed and target before/after matched:
HEAD `80dc03e30f1ab3b5aac5d50c88da97540bcd7858`, files hash
`c0ca653836fdaeeff87a471cc125d694687fd18ac1372e2a5cc48c4ddde4c5c0`.
This proves the corrected case executes; it does not relabel the earlier failed
case as a pass. Fresh unfiltered revision 2 heavy validation is next.

| Label | Actual delivery and detecting assertions | Outcome |
| --- | --- | --- |
| R1 | `tests/review-tab.spec.ts` — **R1 zoomed linked preview survives portrait landscape portrait resizing**, using actual authenticated linked evidence from `tests/review-linked-photo-fixtures.ts`. Saves approval, zooms and pans the overview to non-default values, keyboard-opens the second linked photo, confirms actual image enlargement, then changes 390×844 → 844×390 → 390×844 without closing. Each size checks selected URL, entry description, retained preview zoom, full viewport bounds for the dialog and both Close controls, and a real Close hit-target trial. Escape must return focus to the original thumbnail with unchanged entry counter, verdict text, main zoom/pan, and persisted API approval. | Passed in revision 1 full run and revision 2 focused four-case Review diagnostic. Revision 2 full run failed at fixture upload before Review interactions. |

Detection reasoning: resetting selection to the first photo fails the distinct URL;
resetting zoom fails both enlargement/state checks; clipping the dialog or Close
fails geometry and hit-target assertions; lost context or shared transforms fail
the saved entry/verdict/overview comparison. No negative-control production
mutation is performed. Viewport resizing models rotation; this does not claim
physical-device orientation or a cross-engine matrix.

Required acceptance command (unfiltered, all 19 steps, 2,040,000ms budget):

```sh
TASK_ID=10c8ebc2-9204-423c-88d7-de07120d68df \
TASK_PLAN_FILE=.local/tasks/10c8ebc2-9204-423c-88d7-de07120d68df.md \
npm run gate:run -- --tier test-heavy
```

Workload: `docs/validation/manifest.json`, SHA-256
`2e719de508c6cb6ecb2776ba0a18be40f2243ec75132ccd358eca3ab0da13840`;
includes compiler checks and authenticated `browser-tests`. The gate records the
tested HEAD, before/after source target hashes and immutable run evidence.

### Interrupted first attempt

Run `c79b6d01-084e-4304-942c-7a9810269cde` passed the first 18 steps,
then lost its supervisor during `browser-tests` when the workspace restarted.
There is no completed browser result and no full-tier PASS.
The supported `gate:run -- --tier test-heavy --recover` route confirmed the
previous owner was gone across the host restart and recorded **INCOMPLETE** with
cleanup confirmed at `2026-12-01T19:54:07.389Z`. The original target was HEAD
`21bee378b433df2db7c3d1b1702a9fb63cb6442d`, files hash
`ead9fb5a074faf994c7954d8d1bc6a748d49eb34d8039336f3500a16c0cf0aa7`.
The current saved checkout differs, so partial results will not be reused for
acceptance: a fresh unfiltered heavy run is required. No product failure has
been established from the interruption.

### Fresh full run: Review passed, upload-timing check failed

Full bound run `039a2ded-4d60-42eb-b54f-fba337f47714` finished **FAIL**
at `2026-12-01T20:21:36.636Z`. All first 18 steps passed. The browser step
executed 237 cases: **234 passed, 2 skipped, 1 failed, 0 flaky**.
All four Review cases passed on their first attempt, including the new
rotation case (11,952ms). No Review product defect was discovered.

The failing case is `tests/mobile-photo-upload.spec.ts`:
**records controlled 429 timing and retained photo identity
@mobile-image-orientation**, mobile Chromium. At line 370 it expected at least
two upload attempts within 20 seconds but observed one. It injects
`Retry-After: 120`, then also requires elapsed retry time below 120,000ms.
The unchanged queue consumers deliberately persist the advertised 120-second
cooldown through `computeUploadWaitMs`.

Pre-task comparison against `21bee378b433df2db7c3d1b1702a9fb63cb6442d`
shows no changes in the failing test, `uploadBackoff.ts`, `offlineQueue.ts`,
`use-network-status.ts`, `use-upload.ts`, or `MobileCaptureView.tsx`.
That concrete contradictory timing contract supports self-classification as
pre-existing, not a blanket inference from unrelated filenames. No baseline was
added or ignored; the full tier remains **FAIL**, not PASS.

Supported exact-case diagnostic
`88e88c2e-3d04-4a1e-9c33-e0c5f9dd995e` also finished **FAIL**:
one selected mobile Chromium case executed and failed. Compiler checks passed.
Its per-case record is
`.local/failure-gate-unified/runs/88e88c2e-3d04-4a1e-9c33-e0c5f9dd995e.tests.json`;
the immutable gate records preserve the diagnostic result. The retry outcome is
not the evidence for pre-existing provenance.

Full run and diagnostic tested HEAD
`0cc8dad0245ab6a491cb351e26b81ca31d3aea1e`, files hash
`6d39b921beeaec76240c0e3cb83ef034aa5b4f1e0d23dcfefcab7f90f82094ae`;
the full run's before/after targets match and cleanup was confirmed. Detailed
full browser results were inspected in `test-results/failure-gate/playwright.json`.
Local enabled projects were Chromium and mobile Chromium, not WebKit.

**R1 disposition:** delivered and observed passing in the complete browser
workload; task acceptance remains blocked by the separate failing required test.
Requested owner decision: authorize a test-only scope amendment to assert the
existing upload cooldown instead of demanding an early retry, then rerun the
unchanged complete heavy tier. No upload test or production code was changed
without that decision. Independent verification remains not selected.
These result-only handoff additions do not claim a new application validation.

### Revision 2 full run: wider upload-busy cascade

Run `775b3778-89da-49dc-964b-0ef70298e8f1` finished **FAIL** at
`2026-12-01T22:31:30.213Z`. All 18 pre-browser steps passed; the full browser
report recorded **178 passed, 2 skipped, 57 failed, 0 flaky**.
Target before/after matched HEAD
`80dc03e30f1ab3b5aac5d50c88da97540bcd7858`, files hash
`006c1637af40301b8ee8ecab8cd3b7c599781bc92dfbc76448d56b35359a3d73`;
cleanup was confirmed.

This is not the original contradictory timing assertion. Most failures now
received HTTP 503 **Image uploads are busy. Please retry shortly.** during
fixture setup, including all three linked-evidence Review cases. A separate
Clerk form-sign-in case timed out; a two-collaborator upload test timed out
waiting for registration. These are observed failures, not waived baselines.
The first upload-busy fixture failure was at `22:20:55.042Z`, before Review
rotation at `22:25:20.735Z` and the amended cooldown test at `22:29:23.192Z`.
Thus the amended cooldown case cannot have caused those earlier failures.
The underlying reason the shared server kept rejecting uploads is not proven;
neither a product defect nor an external outage is asserted as established.

Fresh-server guarded diagnostics against the identical target:

- `b392916d-9ad0-4b54-97b9-7df8fd564c10`: entire
  `tests/review-tab.spec.ts`, **4 passed, 0 failed/skipped**.
- `64ba692f-9431-4fe2-92cc-d57fa2633945`: amended controlled-429 case,
  **1 passed, 0 failed/skipped**.

Both had diagnostic outcome **SUCCEEDED**, matching before/after target hashes,
compiler checks passed, cleanup confirmed. Their aggregates remain
**INCOMPLETE** by design. Isolated passes establish intermittency/context
dependence, not pre-existing provenance or full-tier acceptance. No production
repair, fixture retry workaround, workload filtering for acceptance, or baseline
ignore was introduced. Task remains incomplete pending owner direction on the
broader validation blockers or a further complete rerun.

### Owner-approved investigation — revision 3

Owner direction: **Investigate validation blockers**, diagnosis only.
`gate:amend` retained the identity and heavy tier, sealed revision 3 with plan
SHA-256 `80f25a5469df641f38df7bd90120716417641769af73bd29f94d097f540c6ea1`,
then `gate:guard` returned **ADMITTED**. No application or additional test
changes were made during this investigation.

R3 investigation evidence:

- Guarded sign-in retry `5bac037e-6c45-4d4d-b2c9-13493cfc4f14`:
  exact previously failing Settings form-sign-in case **1 passed**, Chromium.
- Guarded two-collaborator upload retry
  `7198e998-d76d-4573-8c4c-1e2b723e1e6b`: **1 passed**, Chromium.
- Both diagnostic outcomes **SUCCEEDED**, aggregate **INCOMPLETE**, compiler
  checks passed, cleanup confirmed. Matched before/after target:
  HEAD `28886309715417d360c434ab7bd2d30a801c0a08`, files hash
  `79758b3195e4db5fe6aba1eebff247d4d28baee8a442e9b96b07406cd69da412`.
- Managed validation workflows were idle before diagnosis. There is no
  evidence proving overlapping managed validation caused the failed full run.
- The process-wide admission limit is one image upload. The wrapper in
  `server/lib/imageUpload.ts` rejects other admissions with 503; the direct,
  avatar and logo handlers release admission in `finally`. The wrapper also
  releases on request abort or premature response close. This trace does not
  prove a particular request bypassed cleanup in the failed full run.
- `scripts/lib/unified-gate/execution.mjs` retains an output hash and only the
  last 8,000 characters of step output; the failed run does not retain a
  complete server admission timeline. The default browser trace setting is
  `on-first-retry`, but local retries are zero. Thus no trace of the original
  failure can prove which request held the upload slot or why Clerk failed.

#### Investigation scope and upload constraints

Only the failed local browser workload and directly related authentication,
multipart admission, queue and reporting paths were examined. This is not a
production outage investigation or a whole-app security audit. No production
database/provider writes, key changes, dependency updates, upload architecture
change or new transport protocol was performed.

The actual upload path is authenticated browser multipart POST to Express,
one admitted image at a time, content validation/decoding, bounded object-storage
write with existing local fallback, durable upload intent, then idempotent photo
registration. Durable owner-scoped queued photos retain bytes and registration
identity through retryable 429/503 waits. Content bounds, authorization, serving
policy and cleanup contracts were inspected only where relevant, not fully
reaudited. Limits and recovery remain unchanged. No broader production security
or resumability claim follows from these focused passing tests.

#### Proposed next-work tree, not authorization or new native tasks

- **T-001 — [IMPLEMENTATION] Align the collaborator test with bounded upload time.**
  - **Finding/status:** F-001, verified source-level timeout mismatch; Medium.
  - **Evidence:** `tests/multi-user-photo-concurrency.spec.ts:409` uses
    `waitForResponse` without an explicit timeout and failed after 10,000ms,
    the `playwright.config.ts` action timeout. `server/routes.ts` allows up
    to 5 seconds for URL signing and 10 seconds for PUT before a separately
    bounded 10-second local fallback; image validation also precedes storage.
    The test can time out before legitimate bounded processing completes.
    This establishes the mismatch, not the cause of every later 503.
  - **Acceptance:** Give only the registration response waits a finite budget
    consistent with existing processing, retain both successful uploads,
    metadata/pins and exactly-once assertions, and capture safe failure detail.
  - **Verification:** Guarded existing collaborator case, then unfiltered
    `test-heavy`; no production timing change or blanket test skip.
- **T-002 — [INVESTIGATION] Identify the request behind sustained upload rejection.**
  - **Finding/status:** F-002, unverified root cause; High provisional because
    503s blocked many photo fixtures on one shared test server.
  - **Evidence:** Full-run chronology and 503 signatures above; the original
    admission/cleanup timeline is unavailable. Fresh-server upload and Review
    diagnostics pass. A leaked slot, slow in-flight request, or other shared
    state remains a hypothesis, not a confirmed production defect.
  - **Acceptance:** Preserve bounded, identity-safe failed-request timing and
    cancellation evidence in the test harness, reproduce or refute the
    sustained rejection, and identify any responsible code path before repair.
  - **Verification:** Existing collaborator and upload fixtures under guarded
    diagnostics plus a complete heavy run with retrievable failure evidence.
- **T-003 — [INVESTIGATION] Capture why form sign-in sometimes does not settle.**
  - **Finding/status:** F-003, unverified cause; Medium provisional.
  - **Evidence:** Full run timed out awaiting Clerk session after actual form
    submission, but the exact guarded retry passed. Current evidence cannot
    distinguish a delayed provider challenge, form-helper race, or other cause.
  - **Acceptance:** Capture only allowlisted failure status/challenge/error
    categories; never passwords, token-bearing URLs, cookies or session tokens.
    Preserve genuine form sign-in and authenticated Settings assertions.
  - **Verification:** Existing guarded Settings form-sign-in case and full
    `test-heavy`. Do not replace form submission with SDK-only sign-in.

R1 and R2 remain delivered with passing focused evidence. R3 completed the
authorized read-only investigation but did not prove all root causes or deliver
unapproved fixes. Overall task remains **incomplete**: required full validation
is still **FAIL**. Further implementation needs owner scope approval.

### Owner-approved test-only timing and diagnostics — revision 4

The owner answered **Approve test-only changes** to the concrete proposal to
correct collaborator registration timing, retain bounded sanitized upload and
sign-in failure details, run focused checks, then rerun the complete heavy tier.
Supported amendment retained identity/tier and sealed revision 4, plan SHA-256
`ef4c1d8f41c73d453f7ac509749eb91c1b9ac7024c947853d767271932201610`;
`gate:guard` returned **ADMITTED** before implementation. Baseline remains empty.
The R3 next-work tree above is historical; T-001 and test-only evidence capture
for T-002/T-003 are now authorized, not production repairs.

| Label | Actual delivery | Observed outcome / remaining limits |
| --- | --- | --- |
| R4 timing | `tests/multi-user-photo-concurrency.spec.ts` gives only the two photo-registration response waits explicit 90-second bounds, within a finite 180-second case budget. This accommodates two clients sharing one upload slot, existing storage deadlines and busy-response retry waits. Rejection handlers are attached immediately without swallowing errors when the promises are awaited. All original overlap, successful-upload counts, photo identity/metadata, pin, entry and persisted-state assertions remain intact. | Focused and final full heavy run passed. No global timeout, storage deadline, application retry behavior or correctness expectation changed. |
| R4 diagnostics | `tests/helpers/browser-failure-diagnostics.ts` retains at most 32 recent events per stream, two upload actors, and a two-second-bounded sign-in snapshot. Upload evidence includes only attempt/timing/status/pending/transport fields. Sign-in evidence includes only allowlisted operation names, HTTP status/timing, named test stage, booleans, known challenge states and coarse alert categories. Failure capture runs before context closure and rethrows the original error. | The final full heavy suite passed with no test failures, so the new failure-capture branch was not exercised by that run. Focused normal-path checks passed; safe failure-path capture remains unforced, and the earlier full-run root causes are not retroactively proven. |

Diagnostics are attached and copied to ignored
`generated-artifacts/browser-failure-diagnostics/` with private file mode so a
filtered reporter or subsequent Playwright output cleanup does not erase the
test-owned observation. No raw request/response body, URL, header, credential,
cookie, token, identity or photo content is included in these new records.
Diagnostic persistence failure warns with a static message, not a raw error, and
does not replace the original test failure. Listeners are removed on teardown.

Focused revision 4 evidence:

- Collaborator run `0c93a48a-9fef-43a6-9beb-5e6f2c944092`: **1 passed**.
- Sign-in run `1c2f7e4c-586d-4051-887b-4688b548a8d3`: **2 passed**.
- Both ran the typechecked browser wrapper, diagnostic outcome **SUCCEEDED**,
  aggregate **INCOMPLETE**, cleanup confirmed, matching before/after target:
  HEAD `d335ffd5e8bf3d546d83e1dcc5492239dbfa419f`, files SHA-256
  `78b02beb5b7b9a80affc139ea30e99bd1305e3682b349f03fb8777d7fc8994d9`.

**Final full-tier evidence:** revision 4 bound-tier run
`f4dc2cd5-408d-4c70-9b19-02a38d129d33` passed all 19 heavy-tier steps, with no
timed-out or interrupted steps and cleanup confirmed. The browser step reported
**235 passed, 2 skipped** in 21.6 minutes. The run completed
`2026-12-02T05:11:29.263Z`. Target matched before and after:
HEAD `d335ffd5e8bf3d546d83e1dcc5492239dbfa419f`, files SHA-256
`1a453bd3290c4d11a60cf122aa952e1fc376c34d2dde8794ec5d27c6bcaec1cc`.
The immutable run and 19 step observations are in the
[task's append-only validation history](unified-registry-v2/tasks/10/10c8ebc2-9204-423c-88d7-de07120d68df/manifest.json).
Historical failed runs remain recorded and are not ignored baselines.
The unfiltered command shown earlier is unchanged. No production,
authentication-settings, dependency, baseline-ignore or workload change was
made. Independent verification remains **not selected**.

## Current successor delivery — Task 1305

**Disposition: PASS.** The complete admitted `test-heavy` workload passed on
2026-11-29. The earlier failure below is retained as historical evidence, not
relabelled as success.

- Fresh admission: `ec2e612f-5b2e-495c-b47e-66e21f6bcdb3`, revision 1,
  stable claim `native-1305-review-linked-photo-thumbnails`.
- Plan SHA-256: `b7c052708543074230a5cdc6a6dc3a71ea284cf7ea6fb31fe1579f3cc2312c93`.
- Unified full contract: `93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525`;
  Regression Guard full contract:
  `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- `gate:new` provisioned the new identity; `gate:guard --tier test-heavy`
  returned `ADMITTED` before dispatch. No old identity or sealed plan was reused.
- Baseline catalog: schema version 1, zero records; no ignored or owned baseline.
- Checkout reconciliation found the valid Review implementation, fixture and
  three authenticated Review cases already present. The `0033` declaration
  already matched journal order exactly:
  `0033_add_storage_cleanup_retries`, then
  `0033_reliable_profile_image_cleanup`. Consequently no application, test,
  migration SQL, journal entry, schema, workload or database repair was made.
- Proportionality decision: retain the existing focused linked-photo and viewer
  components; no additional framework or general Review refactor was needed.
- Independent verification: **not selected**. Authenticated browser execution
  is executor validation, not a separate verification claim.

### Current requirement-to-delivery map

| Label | Delivered cases and assertions | Observed result |
| --- | --- | --- |
| R1 | `tests/review-tab.spec.ts` — **R1 R2 exact linked evidence keeps overview and accessible independent previews** with `tests/review-linked-photo-fixtures.ts`: persisted overview pin for a detail-source entry; seven distinct linked photos; exact ordered IDs and image URLs, timestamp/ID tie break, nonmatching exclusions, reload, and overview canvas pixels. | Passed in the full browser step, Chromium, first attempt. |
| R2 | Same desktop case: hidden before reveal, correct enlarged image for every thumbnail, actual rendered zoom, keyboard open/close, focus containment/return, retained main zoom/pan, remote unlink and entry-deletion reset. **R2 R3 narrow themed thumbnails isolate image failures and persist verdicts**: 390px viewport, horizontal scroll, 40px images and at-least-44px controls, both themes, failed thumbnail/preview isolated from other images and actions. The retained implementation also bounds preview zoom to 1–12 and applies an 8-second loading deadline independently to each image. | Both cases passed in the full browser step. HTTP failure was exercised; the separate stall deadline and extreme gesture bounds were assessed in source, not claimed as separately executed browser cases. |
| R3 | Narrow case: Approve and Flag through Review, reload and reread persisted API responses, unchanged approval after preview, progress/counter, no-link overview and no-photo fallbacks. **reviewer position is restored after hard reload**: same counter after reload. Existing assignment, resolved-flag exclusion and timers were not edited. | All three Review cases passed, none skipped or retried. |
| R4 | Full-tier `schema-check` invokes `scripts/validate-schema.mjs` against the live journal and enforces exact duplicate-group membership and order. | Passed: 37 journal-ordered migrations and four explicit same-prefix groups. No migration execution or SQL edit. |

### Full bound run and target

```sh
TASK_ID=ec2e612f-5b2e-495c-b47e-66e21f6bcdb3 \
TASK_PLAN_FILE=.local/tasks/ec2e612f-5b2e-495c-b47e-66e21f6bcdb3.md \
npm run gate:run -- --tier test-heavy
```

- Run `0a47d36e-b2f7-47fe-be78-19095cd14b62`: **PASS**, all 19 steps
  passed, none unreached; cleanup confirmed, no timeout or interruption.
  Started `2026-11-29T03:23:38.927Z`, finished `2026-11-29T03:46:37.904Z`.
- Current registered workload: `docs/validation/manifest.json`, 2,040,000ms
  total budget; workload SHA-256
  `2e719de508c6cb6ecb2776ba0a18be40f2243ec75132ccd358eca3ab0da13840`.
  This preserves the current workload rather than restoring the older audit
  step or older timeout mentioned in the historical report.
- Tested HEAD: `9f7ef00f5f1140a2f06ae927cccb0e9577e93dd7`.
  Before/after files SHA-256 both:
  `9bf10f6111d713c47fc557fa34c44fdd369c55c636eda28ff4cc4248d13b9ba2`.
- Browser report: **227 passed, 2 skipped, 0 unexpected failures, 0 flaky**.
  Those two existing skips are not counted as passes. All three Review cases
  executed successfully. Local projects were Chromium and mobile Chromium;
  the narrow Review case runs in Chromium with a phone-sized viewport.
  No local WebKit or full cross-engine matrix claim is made.
- Immutable run evidence:
  `docs/validation/unified-registry-v2/objects/db/db1263c6849c47b241b7ec35d3a387318dfc54c1be3c70cf87385ab7d69d9472.json`.
  It records all step commands, outcomes, output hashes, target and cleanup.
  Reporter details were inspected in `test-results/failure-gate/playwright.json`;
  that generated report is not a new source deliverable.
- A final signed-out preview loaded normally. It does not show protected
  Review; protected Review was exercised by the authenticated cases above.
  This result-only handoff update does not claim a new application run or
  invalidate unchanged application evidence.

## Historical predecessor delivery — Task 1254

The remaining sections describe the predecessor's scope and results at that
time. Statements that it remained incomplete or needed a journal correction
are historical; the successor's reconciliation and full PASS above supersede
that delivery disposition without altering its recorded failure.

## Governing scope and revision

- Approved scope: Task 1254, existing Master Reel Counter Review only; keep overview crop, reveal-gated very small explicit linked-detail thumbnails and independent zoomable enlargement.
- Unified admission: `22257bd4-7524-48f8-be78-769cf1b9b182`, revision 1; plan hash `3a0ccc45486793c2eb55facc64b79a0bcda202d2e5d59f1ea19ede4faf1efca1`.
- Governing Unified full contract: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Regression Guard full contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`; normal form, material existing Review behavior/evidence correctness and transient image/dialog lifecycle.
- Preflight: supported `gate:new` reconciled stable claim `native-1254-review-linked-photo-thumbnails`, sealed revision 1, then `gate:guard --tier test-heavy` returned `ADMITTED` before implementation.
- Baseline catalog inspected: schema version 1, zero records. No ignored baseline or owned baseline repair.
- No scope/tier amendment. Preserve persisted frontend relationship model, authenticated paths, existing viewer/dialog conventions and review timer; defer new infrastructure. No links, schema, upload queue, Flagged flow or separate artifact changes.
- Independent verification: **not selected**.

## Implementation and test target

Application delivery is limited to Review photo selection/presentation and focused supporting components. Tests use actual Review UI, real authenticated API photo uploads/registrations, persisted parent pins and entries, and the isolated browser database. Timestamp edits are confined to run-owned photos to establish a real ordering tie; successful image metadata is never fabricated. One unavailable image is simulated at its HTTP boundary only.

## Requirement map

| Label | Required outcome and recurrence | Actual cases and detecting assertions | Execution disposition |
| --- | --- | --- | --- |
| R1 | All and only explicit current-session parent/pin detail shots, unique and newest-time/descending-ID order; detail-source entry uses committed overview pin | `tests/review-tab.spec.ts`, **R1 R2 exact linked evidence keeps overview and accessible independent previews**; `tests/review-linked-photo-fixtures.ts` seeds seven unique linked images, equal timestamps, same-label wrong-parent, other-pin, unlinked, non-detail and differently cased label. Checks actual persisted committed pin, complete ordered button IDs and image URLs, accessible photo labels, exclusions and reload. Solid-color pixel read from actual main canvas detects old detail substitution. | Awaiting bound run below |
| R2 | Evidence stays behind reveal, overview remains, accessible dialog has independent zoom and close/focus; entry/removal clears previews; per-image failures stay isolated; tiny mobile scroll strip | Both new Review cases: clock checks no canvas/strip/dialog before reveal; actual overview canvas pixels; each correct preview image loads; rendered image width changes with zoom; Enter/Escape/Close and focus containment/return; actual main zoom and pan retained; unlink selected photo and delete current entry through APIs, assert close and next entry has no stale strip. Narrow viewport checks 40px images, >=44px controls, horizontal overflow within viewport, both themes, failed thumbnail/preview unavailable and remaining image/actions usable. | Awaiting bound run below |
| R3 | Preserve no-link/no-photo fallback, review progress, approved/flagged persistence and position restoration | **R2 R3 narrow themed thumbnails isolate image failures and persist verdicts**: UI Approve/Flag, request persisted responses after reload, approval retained after preview, progress and counter assertions, next no-link overview and no-photo entry with no empty strip. Existing **reviewer position is restored after hard reload** retained unchanged. | Awaiting bound run below |

## Validation contract and observed results

Bound tier is exactly `test-heavy`, current `docs/validation/manifest.json`, all registered steps retained, finite 1,020,000ms budget. Browser step invokes `scripts/run-browser-tests.mjs`; default discovery includes the actual Review suite. Supported context:

```sh
TASK_ID=22257bd4-7524-48f8-be78-769cf1b9b182 \
TASK_PLAN_FILE=.local/tasks/22257bd4-7524-48f8-be78-769cf1b9b182.md \
npm run gate:run -- --tier test-heavy
```

Focused diagnostic `c75ac2d7-23cd-49c2-9054-a2b9d9ada5fc` executed all three Review cases: **3 passed, 0 failed/skipped/cancelled**, browser diagnostic `SUCCEEDED`. Compiler checks also passed at the browser entrypoint. Gate aggregate is correctly `INCOMPLETE` because filtered diagnostics cannot establish full-tier PASS. Tested application target files hash: `219b68175b35e2341af2898d900584283e17683d029b491a77b3b8f12527c9c3`, base HEAD `307c48171accc279dc108539788b8f087c285289`.

Earlier focused runs exposed test-harness issues, now corrected rather than ignored: initial mobile entry/reloads start in Mobile Flow and must re-enter Full Mode; an entering dialog's scale animation must settle before comparing rendered zoom dimensions; re-entering Review may use its existing first-unreviewed fallback, so verdict checks explicitly revisit the saved entry. The original reviewer-position case remains unchanged and passes. Those failures are retained in run history, not classified as pre-existing or waived.

The signed-out app preview loaded normally and the development workflow reported ready. Authenticated Review UI was verified by the real browser cases above, not by the signed-out screenshot. Linked-photo display and image selection, independent main/preview zoom, removal reset, mobile scroll bounds, both themes, HTTP image failure isolation, UI verdict persistence and desktop position restoration were exercised. Local WebKit remains CI-only; no local full browser-matrix claim.

Full bound run `3af18cee-f5c2-4b22-a059-a39df079a5e1` returned **FAIL** at `schema-check`:

```text
[schema-check] FAIL: duplicate migration prefix 0033 requires an explicit samePrefixOrder matching journal order
```

`startup-smoke`, `startup-smoke-boundaries`, and `security-audit` passed. The remaining 16 steps, including the full browser workload, were **not reached**, not passed. Cleanup was confirmed and the tested files hash remained unchanged: `0a274a276a9b54987cc4884093dabe4c3d7051880d6a62de5ed9304b5778f9f5`. The application source is identical to the successful focused diagnostic; only this handoff and project memory were completed before the full dispatch.

Cause is outside approved Review scope: `migrations/meta/_journal.json` already lists `0033_add_storage_cleanup_retries` followed by `0033_reliable_profile_image_cleanup` at indices 35 and 36, but `samePrefixOrder` lists only 0001, 0007 and 0023 groups. The journal, migration SQL and checker are unchanged from pre-task HEAD. The checker reads the journal directly, so frontend changes cannot cause this exact missing declaration. This supports self-classification as pre-existing; it does **not** waive the failed tier, amend a baseline or establish PASS. The supported diagnostic step selector permits `kind: test` only; `schema-check` is `kind: lint`, so no guarded step-only retry is available for it. No unguarded schema workload was used to bypass that limit.

**Overall task remains incomplete, awaiting authorization for the smallest out-of-scope correction:** add the two existing 0033 tags to `samePrefixOrder` in their existing journal order, without changing SQL, ordering entries, executing migrations or editing the baseline/workload. Then rerun the unchanged admitted full heavy tier. No such correction has been made or authorized yet.

The supported gate retains immutable revision/plan/workload/target evidence separately from this handoff. Document-only result updates after validation do not claim a new application check.

## Recurrence-detection reasoning

The old single-value label-only map cannot pass the complete seven-photo identity set, parent isolation or overview pixel assertion. Replacing thumbnails with CSS-sized but inaccessible targets fails the measured control bounds. Incorrect dialog image reuse fails the per-photo URL assertions; shared main/preview state fails main zoom/pan retention. Lost saved verdicts/position fail persisted API and reload counter assertions. No negative-control mutation is applied to live resources.

R1–R3 focused assertions are delivered and observed passing. Their map's full-tier disposition remains blocked by the unrelated journal declaration; no failed or unexecuted required checks are marked passed.
