# Calibrated Green Sticker Scanning — delivery handoff

## Context

- Current validation status: **PASS — complete revision-3 `test-heavy` run**. Delivery has a remaining functional gap: independent correction of multiple stickers is incomplete, as documented in the completion finding below. Existing passing assertions do not cover that interaction.
- Task reference: #1366; admitted local task `46288df7-df2a-4858-9401-fd0c2fb24609`, initially revision 1, revision 2 for the owner-approved focused PDF-capacity extension, and revision 3 for the completion repairs below.
- Governing contracts: Failure Gate Unified `adf23227add37a8fe513f7907baacfbe63cc9c5cf1eb1bed1b6aaa27401657b5`; Regression Guard `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Scope: the assigned 3-by-5-inch sticker detection, centered approximate 30-inch reading regions, editable geometry, protected AI reading, catalog suggestions, and single-photo/session-wide workflow. Inventory commits and catalog creation remain user-controlled and outside the automatic scan.
- Classification: normal Regression Guard coverage for geometry/crop fidelity, persisted draft integrity, authorization, review-only results, session enumeration, asynchronous lifecycle isolation, and PDF cancellation/capacity completion ordering.
- Preflight: the incomplete local reservation was preserved and replaced after the owner approved that action. The replacement plan was sealed and guarded for `test-heavy` before application edits.
- Implementation areas: `shared/greenStickerGeometry.ts`, `shared/schema.ts`, regenerated migration `0040_green_sticker_scan_regions.sql`, `server/lib/cropPhoto.ts`, `server/lib/labelScanResources.ts`, `server/storage.ts`, `server/routes.ts`, `client/src/pages/session/greenStickerScan.ts`, `client/src/pages/session/GreenStickerOverlay.tsx`, `client/src/pages/session/GreenStickerDrawLayer.tsx`, `client/src/pages/session/PhotoMode.tsx`, and `client/src/pages/session/LabelScannerTab.tsx`.
- Release-schema compatibility: `scripts/release-schema-preflight.mjs` retains the immutable prior PDF, detail-photo, guest and sticker-only pairs and adds only exact paths into the combined guest/sticker candidate. `scripts/__tests__/release-schema-preflight.test.mjs` reconstructs both branch paths in an owned PostgreSQL database. No production schema was read or changed.
- Assigned validation: `test-heavy` from `docs/validation/manifest.json`; supported invocation is the admitted `npm run gate:run -- --id 46288df7-df2a-4858-9401-fd0c2fb24609 --tier test-heavy` with its matching `TASK_ID` and `TASK_PLAN_FILE`.
- Separate read-only verification: not selected.

## Requirement map

| Label | Recurrence / expected outcome | Actual delivery and detecting assertion | Validation evidence | Gaps / disposition |
|---|---|---|---|---|
| R1 | Landscape/portrait 5-by-3-inch stickers produce a centered square 30-inch reading region; clipping never shifts its center or shrinks the source field of view before resizing. | `server/__tests__/green-sticker-geometry.test.ts`, imported by `routes.test.ts`: scale/center, clipped-edge and three-color source-pixel assertions. `server/lib/labelScanResources.ts` extracts in the EXIF-oriented source frame before resizing. | Final revision-3 `test-heavy`: PASS. | Scale uses the geometric mean of the known sticker-edge estimates. Perspective, depth and unreadable source areas remain limitations. |
| R2 | Repeated/concurrent preparation preserves one draft, unrelated drafts, approved fields and newer geometry/results. | `server/__tests__/green-sticker-route-cases.ts`: persisted corrected-region/catalog preservation, concurrent HTTP same-identity writes, stale-result fencing and deletion cascade. Release-schema contracts reconstruct the reviewed prior/current candidates in PostgreSQL. | Final revision-3 `test-heavy`: PASS. | Existing committed-pin/deletion safeguards remain; preparation creates no inventory/catalog records. |
| R3 | Malformed/foreign references, uncertain calibration and unauthorized/locked work fail before image/provider side effects. | `green-sticker-route-cases.ts`: malformed 400, uncertain 422, foreign-session 400, zero forbidden image/provider calls. Existing `routes.test.ts` authorization/resource/legacy-scan and provider-policy cases remain in normal discovery. | Final revision-3 `test-heavy`: PASS. | Provider behavior uses local stubs, not paid inference. |
| R4 | OCR remains associated with the original pin/revision, review-only, explicit for ambiguous/unmatched/unreadable/stale results, and non-destructive on failure. | `green-sticker-route-cases.ts`: hostile/multiline/unreadable text, unchanged catalog/inventory, retained good OCR, slot recovery and delayed revision fencing. `tests/green-sticker-scan.spec.ts`: existing built-in/personal/shared candidates, ambiguous prefix, hostile unmatched text, unreadable/stale warnings and zero catalog/inventory mutation. | Final revision-3 `test-heavy`: PASS; all 11 sticker browser cases passed. | Real-world recognition quality is not claimed from stubbed provider results. |
| R5 | All Photos enumerates the full stable authorized-session snapshot and reports sequential partial outcomes. | `tests/green-sticker-scan.spec.ts`: both cursor pages/all 101 photos, warmed-cache refresh, failed/zero-sticker photos, overflow disclosure and continued processing. Production keyset pagination filters by authorized session. | Final revision-3 `test-heavy`: PASS. | Browser-owned execution stops when the page closes; no durable background service. |
| R6 | Corrections, mouse/touch drawing, zoom/rotation, reload, retries/cancellation and delayed scope changes preserve alignment, edits and ownership. | `tests/green-sticker-scan.spec.ts`: rotated/zoomed mouse correction, touch drawing plus reading after another detector miss, reload/stale OCR, finite busy retries without duplicates, button/session cancellation, delayed photo and account changes. Pointer mapping uses inverse screen transforms; R4's route case fences persistence. | Final revision-3 `test-heavy`: PASS for existing assertions; all 11 sticker browser cases passed. | Multi-sticker independent correction remains broken and untested: overlapping full-image editing surfaces capture earlier stickers' gestures. Other listed single-region/lifecycle cases passed. No physical-device/Safari acceptance is claimed. |

## Earlier validation history

The following sections preserve prior outcomes, not the current delivery status.

R7 extends the requirement map under revision 2:

| Label | Recurrence / expected outcome | Actual delivery and detecting assertion | Validation evidence | Gaps / disposition |
|---|---|---|---|---|
| R7 | Session deletion must await persisted PDF cancellation; queued slots become immediately reusable, and persistence failure must not yield success. | `server/routes.ts` returns the original handled invalidation promise and awaits it on trash/permanent deletion, after immediate worker abort/socket eviction. `server/__tests__/pdf-capacity-cases.ts` holds persistence behind a barrier, observes HTTP finish, admits two replacement jobs, and asserts sanitized 500 on persistence failure for both deletion paths. Existing capacity/worker/byte guards remain. | Final revision-2 `test-heavy`: PASS. Earlier focused diagnostic passed all 13 PDF cases natively but was not used as tier completion. | Running reservations still require worker acknowledgement; no rendering, limit, provider or unrelated caller semantics changed. |

The first admitted `test-heavy` attempt, run `5f829460-e054-4663-a48f-1af459a5018e` on target fingerprint `fdc8306dbbdb127f72df5eb995f4003faaad96153145da755348bb8c8610f089`, **failed** at `release-schema-contract`. Startup smoke, startup boundaries, schema export, and migration-contract steps passed. The isolated release-schema test still expected the pre-sticker schema fingerprint after migration `0035` added `pins.sticker_geometry` and `scan_results.geometry_revision`. The fix preserves old reviewed pairs and adds a separately pinned, migration-reconstructed transition from the exact prior PDF-job candidate to the green-sticker candidate; source and target mutations remain rejected. This was a feature compatibility failure, not an ignored baseline failure.

The second attempt, run `347e9f18-461c-4055-8cec-7d6b842b64a0` on target fingerprint `9c0ac80f32d56f938cd09b5bc28b682cf60080308b7af61394a4ea43cc0f1adc`, passed `release-schema-contract` and `workspace-skill-contract` after the earlier startup, schema, and migration checks passed. It then **failed** at `typecheck`: optional result revision and identity types did not line up, the drawing layer dimensions were not narrowed, and two unused locals were reported. Those type errors are corrected in the current source.

The third admitted `test-heavy` attempt, run `6c214ad9-28bd-41c1-944a-d937bcfcff91` on target fingerprint `5736e754e9e5033c7792baad12d46e80de8ac14f473b5f44c7bfbfec36595077`, passed startup, schema, migration, release-schema, workspace-contract, typecheck, storage-lint, and unit checks. Browser validation reported 260 passed, 2 skipped, and 2 failed. The single-photo interception threw while assuming the draft-pin response was an array, so that test failed before preserving the response status/body; the touch-draw case showed an overlay locally but observed no persisted region. The tests now report the full response, use a realistic 800×600 source image, and exercise new-pin upsert and touch geometry with a centered 100×60 sticker. The SVG overlay and draw-layer pointer conversions also account for CSS rotation. These were task failures, not baseline exemptions.

The fourth admitted attempt, run `953ca62e-1d4d-4e9c-8311-8f8b8d07c724`, failed at `typecheck` because the improved browser response diagnostic left an untyped `row` parameter. The missing parameter annotation has been corrected. The run did not reach browser validation and is not passing evidence.

Run `189f902c-9d13-49c4-bc1f-6d9b345d2b17` was deliberately interrupted through the owned gate process after spotting a test assertion that expected `Completed: 1` rather than the actual `1 completed` summary. Gate cleanup was confirmed. The assertion now matches the interface and waits for the scan to finish before checking reader counts. This run is **INCOMPLETE**, not passing evidence.

The next admitted `test-heavy` run is pending. Record its actual outcome, tested target, all required-step results, and any remaining failure classification here. None of the prior attempts is a passing result.

Run `b665bede-7944-4c72-ae49-fcf9b61200a8` passed the startup, schema, migration, release-schema, workspace, type and lint steps, then reported one unit failure (487 passed, 2 skipped). Its bounded excerpt did not retain the failing case. Supported route-file diagnostics subsequently executed 308 cases without a recorded failure, but imported-case attribution prevented accepted diagnostic evidence. No baseline exemption or full-tier PASS is inferred.

The first focused browser diagnostic executed seven sticker cases: four passed, three failed. It exposed a 401 caused by forwarding the observed draft request through `route.fetch()`, an incorrect expected collaborator status (201 versus 200), and an unresolved touch persistence failure. Observation now uses passive response listeners; identity-switch testing uses its own freshly authenticated context, and the collaborator assertion expects the existing 200 contract. Touch-save failures now preserve the actual HTTP error.

Execution also closed a scope gap in automatic preparation: explicit sticker-preparation writes preserve existing corrected geometry and catalog fields, stable detection identity matches even after a correction moves far from the original detection, and scanner callbacks retain unrelated/local edits. Production HTTP coverage now checks stale detection retries after a saved correction and approved catalog edits. These changes still require the admitted tier; diagnostic results do not satisfy delivery.

The next focused browser diagnostic passed five cases and failed two: single-photo OCR reached review but the open Scan Panel intercepted the test's rotation click; manual touch drawing created a local box without dispatching a save. The former now closes/reopens the actual panel for image edits and stale-result assertions. For the latter, explicit sticker add/edit/remove actions clear the initial hydration-only autosave suppression before changing state. The pointer test now asserts a 200-source-pixel movement after rotation/zoom and retries the original detection after that distant correction; cancellation coverage additionally navigates to another session. Validation of these revisions remains pending.

Diagnostic `e03ea93a-7c21-4323-9886-0022672b5f14` passed six of eight browser cases, including touch persistence and independent account switching. The distant mouse correction did not dispatch a changed-region write; the test now uses an actionable hover to scroll/hit-test the rotated sticker before dragging, rather than sending coordinates that may lie outside the viewport. The new full-document session-navigation case observed another detector request after leaving; scan cancellation now also runs on `beforeunload`/`pagehide`, not only React cleanup. Completed summaries clear on every session/account transition. Detector overflow is now identified by photo and count, including an overflow-only response, and malformed detection collections fail explicitly. The mixed-outcome browser case checks that overflow is not mislabeled as no-sticker completion. These revisions remain unvalidated until the next admitted run.

The following focused run passed seven of eight cases: page-exit cancellation and photo-specific overflow warnings passed; the mouse case still failed its changed-write assertion. The assertion now separately checks the rendered geometry revision, records actual revision/status arrays rather than a boolean, and checks the persisted revision. No successful mouse persistence is claimed yet. Integration also now invalidates per-photo prefetch state for every saved photo, merges only authoritative prepared rows, and retains per-photo source dimensions; a new stored-photo browser case warms an empty adjacent-photo cache, scans both photos, navigates, and requires the saved geometry plus manual-add control. This is required navigation/persistence coverage, not a separate verification pass.

The nine-case diagnostic recorded a changed rendered mouse revision but only the two original preparation-write revisions, narrowing the problem to saving rather than pointer conversion. Preparation had also asked its parent to fully reload the current pins, even though its authoritative rows were already merged; that refresh could re-enable hydration suppression during the next correction. The redundant own-photo reload was removed while retaining global query invalidation and per-photo cache invalidation. The new prefetch case also used a nonexistent navigation test ID; it now uses the existing bottom Next Photo control. Both corrections require execution evidence.

## Historical delivery state: INCOMPLETE

Diagnostic `b0feff43-aff3-4f69-8c84-ed1c84f764bb`, target `7306e27cc92fbab289006224fe50b87d90eefe0b0c48e4fcd5f26c20a5b52b49` at HEAD `9123a9aa6d7afa9d946bf08eca24f84f62723711`, executed nine focused browser cases: **eight passed, one failed**, with cleanup confirmed. The failed single-photo case observed a new rendered geometry revision but its changed-write assertion still saw only the two original preparation revisions. Removing the redundant current-photo reload did not resolve that failure. The passing cases include prefetched-photo geometry navigation, delayed photo replies, independent account switching, pagination, mixed failures/overflow, touch persistence, button cancellation, and session-navigation cancellation.

No baseline exemption, complete mouse-save coverage, or full-tier PASS is claimed. Repeated full-suite runs are paused; the next concrete diagnostic is an observed trace of the existing autosave effect, suppression state, timer lifecycle, and outgoing request after the rotated mouse gesture. The previously unidentified unit failure also remains without a passing final full-tier result. This task is not ready for completion or deployment.

The owner approved the focused trace. Diagnostic `c8a46a40-2cc3-4873-92cd-586cb0bf3af0` observed the changed revision in the autosave effect, timer scheduling, and dispatch with suppression false; five draft-save responses had status 200, while the test's response-body-dependent write list contained only its two preparation writes. Thus the earlier inference that no changed mutation reached the API was unsupported. The test now records outgoing request bodies synchronously and separately polls the actual stored pin revision. Temporary application/test trace instrumentation was removed before further validation. This does not yet establish the remaining mouse workflow as passing.

Diagnostic `c7a1e2c3-b636-4332-839b-42aea57a35cd` on target `d533d413f44dfa16ffeddebe6523d0169432fa368af0dcd8708550bdfdaa8265`, HEAD `462f3928357a1da82dd8ae87564fdac4037d610d`, executed **all nine sticker browser cases successfully** (zero failed/skipped). This includes the rotated mouse edit's actual stored revision, precise source-coordinate displacement, stale OCR, reload, corrected-region reread, and duplicate-free repeat scanning. The eight other scenario assertions remain successful. The diagnostic correctly remains INCOMPLETE for task completion because it is filtered; no intermittent exception is claimed. Application trace instrumentation is absent. The next required operation is the complete admitted `test-heavy` workload.

Bound run `692a6461-69d6-429e-9c96-d688c9200031` was intentionally stopped through its owned supervisor before the long browser stage, to close R4 assertion gaps found during the requirement-to-delivery check. Its state is **INCOMPLETE**, cleanup confirmed, not PASS or a failure exemption. The added browser scenario exercises built-in, personal and shared catalog suggestions, an ambiguous prefix, unmatched multiline hostile text rendered as text, unreadable OCR, and zero catalog/inventory mutations. Production HTTP/PostgreSQL region cases now include normal, multiline hostile and unreadable provider output, unchanged catalog/inventory records, result ownership, pin-deletion cascade, and preservation of good OCR plus resource-slot recovery after a stubbed provider error. These additional assertions are not yet reported as passed.

Diagnostic `8e7eae5f-fab9-424c-ab53-97b64dd43f91` stopped at typecheck because the new test used a nonexistent provider-error code; the fixture now uses the existing `upstream` code. Diagnostic `4ca8c1f0-52e7-473b-9dcb-accb61a799d0` then executed and passed the new OCR-variant browser case on target `5af56ace90acfed94941ad1021b52fcc8957e1b4744098304e6616551109854a` (one selected/executed/passed, zero failed/skipped). Its filtered state remains **INCOMPLETE** for completion. The final full workload must cover this new case together with all nine previously passing sticker cases and the expanded server assertions.

Bound run `d5f9ba36-25fc-4558-b243-5e44dad7ecbd` failed at `unit-tests` (489 passed, one failed, two skipped), before browser validation. Its 8 KB retained tail omitted the failing assertion; no PostgreSQL cleanup warning in that tail is assumed to be the cause. Supported per-file diagnostics for all 17 registered unit files exited zero. The imported-case evidence adapters for `ai-provider-safety.test.ts` and `routes.test.ts` remained unavailable because of attribution, not a recorded case failure; the latter recorded 310 passed bodies and one skipped case. Combined unit-step diagnostic `882e554c-26ce-4fb4-947c-62b8fbe80708`, using command-local Node `spec` reporting solely to retain a failure summary, executed all 492 tests: **490 passed, two skipped, zero failed**. It remains **INCOMPLETE** for delivery and does not establish pre-existing provenance or an ignored intermittent exception. The next full bound run retains the registered workload, checks and limits, with command-local `NODE_OPTIONS=--test-reporter=spec` solely for failure-summary output. It does not amend the tier, suppress assertions, or grant any failure exemption.

A requirement check also found and closed a manual-box path gap: empty detector output returned before loading saved regions. Scans now include existing uncommitted calibrated boxes even without fresh detections, preserve source-dimension checks and completed-region skip behavior, and never include committed pins. The touch browser case now explicitly reads the same saved manual pin after another detector miss and asserts no duplicate. The 101-photo fixture supplies the saved-pin/result reads this behavior now requires. These latest browser assertions await the next supported diagnostic and full bound run.

Diagnostic `a1bf7cbe-7a0a-4fd6-a840-c68e62484a30` executed all ten sticker browser cases: nine passed, including manual-box rereading and 101-photo pagination; the partial-batch fixture failed because its synthetic photo IDs did not serve saved-pin/result reads. The fixture now serves those reads without changing the expected overflow/failure/skipped counts. Supported diagnostic `c691faa4-e628-4ae7-b56b-89efd7c14589` executed and passed that corrected partial-batch case (one passed, zero failed/skipped). Both are diagnostic-only evidence; the complete admitted workload remains required.

Run `d0cac28f-fd5c-4df9-abf3-db35ace81e04` **failed** at startup-smoke boundaries: the command-local global Spec reporter omitted the structured `testTimeoutFailure` field expected by nested timeout-safety fixtures. The reporter override is therefore removed for complete runs; the safety assertions, tier, commands and limits remain unchanged. The unit-only Spec diagnostic is not completion evidence, and the earlier full-run unit failure remains unexplained. The next full run uses the original configuration with no reporter override or failure exemption.

## Historical delivery state after unit failure — INCOMPLETE

Unmodified-configuration bound run `6889a752-2153-4e1a-af04-cafbee78007d`, HEAD `462f3928357a1da82dd8ae87564fdac4037d610d`, target `a27f605f6bef3c73b9bc5503f1ef1938ccbddf2ca0f55165fb98b5926d7b4d01`, **FAILED at unit-tests**: 489 passed, one failed, two skipped out of 492. All ten preceding startup/schema/migration/workspace/type/lint steps passed. Later steps, including the full browser suite, were not reached; cleanup was confirmed. The bounded tail again omitted the failing assertion. No pre-existing attribution, intermittent exception, ignored baseline or final PASS is claimed.

The autosave trace issue, OCR review assertions and manual-box reading path have concrete diagnostic evidence described above, but that evidence does not complete the assigned tier. Further blind full-tier retries are paused. Proposed next action: one bounded test-owned recorder around Node's normal TAP reporter during the supported combined-unit diagnostic, retaining the failed event/stack while leaving tests, limits and pass/fail rules unchanged. Temporary capture code must be removed before final canonical validation. Owner direction is pending; the task has not been marked complete.

## Approved failure capture — PDF-capacity blocker identified

The owner approved the bounded capture. Supported combined-unit diagnostic
`496a2226-70db-40ac-acd9-f8cac5a9fb17`, HEAD
`bb708170c082cf41975b0d640744f9ba19eed4fc`, target
`59293b8bdb87dce64eb3bf556c8e0e00bbc93ce9c932a47342e05ac51c0f757c`,
failed with 489 passed, one failed and two skipped. The temporary recorder
delegated every event to Node's built-in TAP reporter and wrote only bounded,
redacted failure details. It was removed immediately after capture.

The captured assertion is:

- File: `server/__tests__/pdf-capacity-cases.ts:380`.
- Case: `PDF capacity production routes reject before allocation and release held success/failure and invalidation`.
- Operation: after successfully deleting the other account's session, start an
  export for the third account to verify that global PDF capacity was released.
- Actual: HTTP **503**; expected: HTTP **200**.
- Failure: `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 503 !== 200`.

Supported exact-case retry `37f0d832-053b-4b30-96dd-93ed6a9ffdc0` exited zero:
one body executed and passed, 250 other cases filtered/skipped. The imported-file
attribution adapter still cannot accept that as ordinary filtered completion
evidence. The native case outcome is retained, but neither it nor an isolated
pass establishes pre-existing provenance or clears the combined-run failure.

The PDF-capacity test, `pdfJobRepository.ts`, `pdfExportCapacity.ts` and the
session-deletion handler are unchanged by the sticker implementation
(`ac1d7204^` through the captured HEAD). Shared routes/schema have changed
elsewhere, so this is contextual evidence, not proof of independence.

**At that diagnostic point, delivery remained INCOMPLETE.** No failure exemption was granted.
The original task excludes export changes. A narrowly scoped diagnosis and
repair of this PDF-capacity release/test-isolation failure therefore requires
owner scope direction and a supported plan amendment before affected edits.
The proposed extension preserves all PDF limits, security boundaries and the
existing `test-heavy` workload, with regression coverage at the responsible
layer. No PDF code has been changed.

## Owner-approved revision 2 — focused PDF repair

The owner subsequently selected **Include focused PDF repair (recommended)**.
The supported amendment retained local identity, full scanner requirements,
contract pins and `test-heavy`; `gate:guard` admitted revision 2 before affected
edits. Existing scanner work was retained, with no retrospective authorization
claim or baseline exemption.

The failure path started persistent cancellation without waiting for it, then
returned deletion success. The focused repair returns that original promise,
keeps a rejection handler for unrelated fire-and-forget callers, and awaits it
for soft/permanent session deletion. Worker cancellation and socket eviction
still happen immediately. Cancellation errors reach the existing sanitized
500 responses rather than claiming complete success.

Four route cases cover both deletion paths with (a) a held persistence promise,
server-response completion observation and immediate two-slot recovery, and
(b) rejected persistence with no success/private-error exposure. The real
repository and isolated PostgreSQL fixture perform cancellation and subsequent
admission. Permanent-deletion fixtures stub only the photo-file list, avoiding
unrelated real-object cleanup. Existing running-worker acknowledgement and
capacity/byte assertions remain intact.

Diagnostic history: `14ad95cd-406c-44c5-a548-ad30eacd1d37` executed the new trash
barrier case against the old handler and failed. Intermediate
`84aba253-4ee3-4a81-8db5-66655f02c3a8` passed 11 PDF cases but failed both finish
observer cases: attaching the observer after Express allowed middleware to
temporarily strip the request URL prefix. The observer was prepended before
Express without changing the production repair.
`e3f8ce9d-0953-4940-b96b-979149b824b8` then passed all 13 selected PDF cases
(native exit zero, 242 other cases filtered). The earlier negative run is not
relied on as an unchanged-fixture proof. The current assertion's detecting
reason is explicit: with the original fire-and-forget handler, the real HTTP
finish event can occur during the held persistence promise, violating the
`responseFinished === false` assertion; after awaited cancellation, the same
observer must see completion and both queued replacement admissions must pass.

**Revision-2 delivery remains INCOMPLETE pending the complete admitted tier.**
Temporary capture code is removed. No schema/production operation, live inference,
deployment, independent verifier or validation-workload change is part of this
extension.

Revision-2 full run `27d23e8a-ab24-4668-a4c8-20efa616b3a5` passed its first six
steps but failed `typecheck`: the new mock callback needed explicit parameter
types (`TS7006`). Those annotations are now supplied; native focused-case success
was not misrepresented as compiler coverage. The host also added
`exposeLocalhost = true` to the existing test-port 5001 mapping during execution,
so the run correctly recorded INCOMPLETE for source drift as well. This generated
metadata is left settled during the next workload, with its non-application
disposition recorded separately after execution. No workload or check was skipped.

Complete revision-2 run `77443cf2-2559-4156-a40a-3e6de8c7f7e3` executed every
required workload step successfully: 494 unit cases passed, two declared unit
skips; 268 browser cases passed, two declared browser skips. All schema,
migration, type, storage, runtime and collision checks also passed. Duration:
1,819,715ms. No ignored baseline, intermittent-failure exception or paid inference
was used. Cleanup was confirmed.

The recorder nevertheless correctly retained **INCOMPLETE**, because the
pre-existing test-port 5001's temporary `exposeLocalhost = true` flag was removed
during execution. HEAD stayed `603c0ca649cb0ba77e507f2576d1fa0c94b8ea12`;
the target changed from
`76d084d547c0cbfd8d79a4b9f5e4e845f0cefc9116358b13012aea7d51aa2756`
to `26bb5c600f6c06306b4879537224f818d5b8191fd495cdabe1d7a7d5e3a6bdbf`.
No application file was edited during the run. The original `.replit` bytes are
now restored by host lifecycle cleanup (no `.replit` diff remains). This is
workload success, not a recorded tier PASS. Resume is ineligible because the
fingerprint changed; no fingerprint is rewritten or configuration excluded.
The next complete run starts from the clean, original port metadata rather than
the temporary flag that was present at the preceding dispatch.

## Pre-rebase bound-tier result — PASS

- Admitted identity `46288df7-df2a-4858-9401-fd0c2fb24609`, revision **2**,
  unchanged `test-heavy` workload and governing contract pins from Context.
- Complete run **`09f97e17-2805-4f9d-aac4-2c6cdf4aa897`**, finished
  `2026-12-04T22:12:17.553Z`; duration **1,825,555ms**.
- All **19 required steps passed**, including schema/migration/release contracts,
  TypeScript, storage/port rules, backend/provider tests, HMR/recovery,
  serial/resource/collision controls and the full browser suite.
- Unit tests: **494 passed, 2 declared skips, 0 failed** (496 total).
  Browser tests: **268 passed, 2 declared skips, 0 failed** (270 total).
  All **10** normally discovered `green-sticker-scan.spec.ts` cases passed in
  Chromium, including touch-event correction, OCR variants, complete enumeration
  and lifecycle isolation. The suite also ran its normal mobile-Chromium cases;
  this does not claim physical-device or local WebKit/Safari acceptance.
- Both recorded targets are identical: HEAD
  `603c0ca649cb0ba77e507f2576d1fa0c94b8ea12`, files fingerprint
  `ab11584da284406e53b53f3c5348a11080b0caac4878f087e2da551ef5f8cb58`.
  Cleanup is confirmed. Original `.replit` bytes remain unchanged.
- Evidence: the supported run record and preserved registry history. Full-run
  browser reporting is `test-results/failure-gate/playwright.json` locally;
  filtered diagnostic sidecars are not substituted for the complete workload.
- No ignored baseline, intermittent exception, narrowed workload, paid provider
  probe, production mutation, deployment or independent verifier was used.
- Post-run changes are limited to this final handoff and durable explanatory
  memory; no application/test/dependency/runtime-configuration edit follows PASS.

R1–R7 are delivered. Physical measurements remain approximate and sensitive to
perspective/depth; clipped pixels were not read. Recognition quality is not
guaranteed, catalog/inventory commitment remains user-confirmed, and browser-close
continuation remains out of scope.

## Main-project synchronization and current validation

Completion initiated a supported rebase onto main and stopped on the route
imports/migration journal, then on release-schema compatibility. Both source
features are retained: guest adapters/allowlists from main and calibrated sticker
validation, without duplicated realtime/proxy imports. The incoming generated
journal was accepted, then regenerated with Drizzle's custom-migration command
after rebase completion, producing `0040_green_sticker_scan_regions.sql` and its
snapshot. The original branch-local `0035` SQL was replaced by that registered,
monotonically ordered migration. `IF NOT EXISTS` preserves columns/data already
created by a development checkout; schema preflight still rejects wrong types.
No historical main migration or reviewed fingerprint was rewritten.

The rebased admission passed `gate:guard` at revision 2 before these integration
edits; the same full tier remains bound. Supported diagnostic
`dbfe3553-b71c-465e-9327-18c335c1899d` reconstructed the combined candidate using
the real migration SQL and canonicalizer:
`2ddf9f7790abdaed252bb4195d77cfecb995c57698da8413f11e037deaa19385`.
It was a diagnostic, not tier completion. New exact guest-to-combined and
sticker-only-to-combined pairs preserve every older immutable pair. The migration
case reconstructs both paths, reapplies the renamed migration without changing
the schema, and rejects altered source/target shapes and stale single-pair
overrides. The pre-rebase requirement-map outcomes above are historical until
the fresh complete rebased run finishes. The final result below supersedes that
pending status; all R1–R7 map outcomes now refer to that complete rebased run.

Fresh complete run `001909c3-8fc5-4df7-915a-e1636603b321` failed in
`unit-tests` after its first ten steps passed, including the combined schema
reconstruction and all negative controls. Native unit totals were 526 cases:
508 passed, 16 failed, 2 declared skips. Supported diagnostic
`7b253412-67cf-42cd-a527-29f0a597f890` captured the failures with a bounded,
transparent TAP delegate (20 events / 96 KiB maximum). All were in
`server/__tests__/photo-delete.test.ts`; ORM INSERTs referenced newly merged
photo/upload-intent columns absent from the development database. Its
current-authority tests also clone those development tables.

A development-only information-schema query confirmed that the incoming
intentional-unassigned/guest columns and guest table were absent. Reviewed main
migrations `0035_intentional_detail_photo_unassigned.sql` and
`0036_session_guest_credentials.sql` were applied transactionally to development,
followed by the idempotent registered sticker migration. No production mutation,
test-assertion weakening, workload amendment or baseline exemption was used.
The temporary TAP delegate was removed. A fresh complete run is required;
neither failed attempt is counted as completion.

## Pre-repair post-rebase bound-tier result — PASS, revision 2

- Local identity `46288df7-df2a-4858-9401-fd0c2fb24609`, sealed revision **2**,
  unchanged **test-heavy** tier.
- Run **`5b1c5229-bb4c-4a7c-a40c-a5c520d79532`**, 2026-12-04
  **22:44:26.562Z–23:16:09.428Z**, **1,902,866 ms**.
- All **19 required steps passed**, including startup, schema/migration/release
  contracts, TypeScript, storage/port contracts, units, HMR/recovery, locking,
  manifest/nested-tier parity and real browsers.
- Units: **524 passed, 2 declared skips, 0 failed** (526 cases).
- Browsers: **290 passed, 2 declared skips, 0 failed/flaky** (292 cases).
  Every one of the **10** normally discovered green-sticker browser cases passed
  in Chromium. These cover OCR/catalog variants, saved/corrected geometry, touch,
  photo/account navigation, full pagination, partial failure and cancellation.
- Exact target before **and** after:
  HEAD `78ff68fe2df548d2206aa67c3b4637bbf1ee6ef8`,
  files hash `3db1c209f8b8e2ced03be206723ebdf79cfb6f9ed0fa5d90977df2bf11b3e0ae`.
  Cleanup was confirmed; no input drift or failure exemption.
- The owned PostgreSQL release case passed both combined-schema reconstruction
  paths, idempotent migration reapplication, historical-pair preservation and
  source/target/explicit-override negative controls.
- Native evidence is mirrored in the tracked sharded task registry; the local
  step record is `.local/failure-gate-unified/runs/5b1c5229-bb4c-4a7c-a40c-a5c520d79532.jsonl`.
  This was the complete bound workload, not a diagnostic, filtered retry or
  reused checkpoint.

The application preview was restored after validation and its public landing
page rendered normally. Expected anonymous 401s/development-key notices remain;
the protected scanner was exercised by the signed-in browser suite above.
Subsequent edits were limited to this delivery record and memory indexing, not
application code. No paid provider request, production mutation or deployment
was performed. Approximate physical scale/perspective and browser-close batch
limitations remain as stated above, without deferred R1–R7 implementation.

## Revision 3 completion repairs — validated

Native completion identified two material regressions not caught by the preceding
run: loaded persisted draft deletion followed by completed autosave could not be
undone, and ordinary marker dragging could move a calibrated pin away from its
unchanged sticker geometry. The same identity was amended/sealed/guarded at
revision 3 before repair, retaining the full tier and prior scope.

| Requirement | Implementation and detecting guard | Outcome |
| --- | --- | --- |
| R8 — persisted draft Undo/Redo | `use-undo.ts` sends only changed pins and an explicit `restoreDeletedClientIds` allowlist derived from what that action removed, never every missing snapshot row. The protected API retains photo/edit/lock checks, rejects foreign surviving IDs, and creates only editable draft metadata with a fresh server ID. Normal identified autosaves stay update-only. Storage preserves committed/newer same-client rows and explicitly fails competing-label conflicts. `green-sticker-route-cases.ts` tests deletion, stale/unrelated saves, restoration, Redo, overlapping retries, committed/newer/foreign cases and conflict errors; the new browser case waits for completed autosave before Undo, reloads, then Redoes both ordinary and calibrated drafts. | Final revision-3 full tier: PASS. |
| R9 — marker/geometry integrity | `PhotoMode.tsx` blocks ordinary marker drag for calibrated drafts and directs users to Edit Sticker Boxes. Pointer capture prevents its release from creating an unintended pin on the photo while leaving marker buttons usable. The first scanner browser case attempts a real mouse drag, verifies unchanged position and exactly one marker, changes the reel count, scans, edits the box, reloads and checks persisted geometry/count with successful save responses. Ordinary pin gestures remain unchanged. | Final revision-3 full tier: PASS. |

The repair does not treat a client-held snapshot as protected-image ownership
proof: it accepts no blob keys, entry references or scan-result references.
Authorized editors already have draft-metadata creation permission within the
resolved photo. Restored drafts get new server IDs and must re-read removed OCR.
The normal stale-save path cannot opt into restoration accidentally.

Deliberate deletion, field/count edits and completed ordinary-pin drags also
clear the existing hydration autosave-suppression flag. This prevents fast user
edits immediately after loading from being skipped, without changing navigation
or database-hydration reset behavior.

### Revision-3 focused evidence before the complete tier

- Browser diagnostic `ab72b878-4db9-418c-a1af-260697a29b80`: both selected
  cases **passed**, including completed draft deletion → Undo → reload → Redo
  for both pin types and blocked-marker drag → count save → scan → corrected
  geometry/reload. The diagnostic's aggregate state is **INCOMPLETE** by design;
  it is not full-tier evidence.
- Backend diagnostic `d118ae2d-e143-45b8-98db-4f2dd4a49815`: the normally
  imported `explicit draft Undo restores deleted metadata without stale
  resurrection or committed overwrite` case **passed**. Its aggregate state
  remains **INCOMPLETE**, not a full-tier PASS.
- Earlier focused failures included a nullable-label negative-control fixture
  that did not actually conflict, a missing explicit test type annotation,
  a gesture attempted behind the open review panel, skipped early autosaves,
  and release of a blocked drag creating an unintended ordinary pin. The label
  fixture now uses a non-null conflicting label; the browser guard asserts one
  marker and independently reads saved count/geometry. No failure was exempted.
- The complete revision-3 `test-heavy` workload remains required.

### Initial revision-3 full run and unit diagnosis

- Full run `94a50bc3-a188-438e-863a-da6a2c4b7369` **FAIL**: the first ten
  checks passed, then units reported 526 passed, one failed and two skipped.
  The bounded excerpt omitted the failing case; eight later checks were not
  reached. Its source target did not drift. This is not a passing tier or an
  eligible otherwise-complete intermittent-failure exception.
- Routes diagnostic `35ac12aa-c924-4e8a-852a-ffe1a05d34b3` passed all
  336 executed cases, with one declared skip. The other 16 registered unit
  entry files each passed through sequential guarded file diagnostics. No
  source repair or baseline exemption was inferred from those isolated passes.
- Concurrent unit-step diagnostic
  `59bf0747-65b5-4dc8-9246-c40542e9ee32` then passed **527 cases, two
  declared skips, zero failures**. A temporary bounded stdout mirror retained
  the native TAP output without changing the reporter, test predicates or
  registered command. The original case remains unattributed, not classified
  as pre-existing. Diagnostic evidence does not complete the tier.
- A fresh complete tier is required; retain native output during that run
  rather than relying on the bounded excerpt if the failure returns.

## Final revision-3 bound-tier result — PASS

- Complete run **`04f52dce-bb69-44ae-9470-b14916d7c1bc`**, admitted identity
  `46288df7-df2a-4858-9401-fd0c2fb24609`, sealed revision **3**, unchanged
  **test-heavy** workload and governing contract pins recorded above.
- Observed **2026-12-05 01:29:23.942Z–02:01:47.649Z**,
  **1,943,707 ms**, within the registered 2,040,000-ms bound.
- All **19 required checks passed**. No diagnostic/filtered results were
  substituted, no checks were omitted, and no failure exemption was used.
- Units: **527 passed, two declared skips, zero failures** (529 cases).
- Browsers: **301 passed, two declared skips, zero failures/flaky results**
  (303 cases). All **11** normally discovered sticker browser cases passed in
  Chromium, including the new persisted draft Undo/Redo and marker-save guards.
  The browser report starts at `2026-12-05T01:34:41.237Z`, matching this run.
  Local projects remain Chromium/mobile Chromium; CI-only WebKit acceptance is
  not claimed.
- Tested target before **and** after:
  HEAD `26ee677072fa3930002deed4a1d2583a9bc64cbc`,
  files hash `e8855cc45c7c60d4d62fcdcc967faec75e7d5ca7cfaf2ae2df5b4c53ffc2200d`.
  Cleanup was confirmed and no target drift occurred.
- Full native step evidence:
  `.local/failure-gate-unified/runs/04f52dce-bb69-44ae-9470-b14916d7c1bc.jsonl`,
  mirrored into the tracked sharded registry. A temporary bounded native-TAP
  stdout mirror retained detail without replacing the reporter or changing test
  predicates/registered commands; it was not used to skip or reinterpret errors.
- The final run re-executed the existing R1–R9 tests, including the retained owner-approved
  PDF repair and both exact schema-transition paths. Earlier failure evidence
  remains above; the unattributed earlier unit failure was not declared
  pre-existing or excused by an isolated pass.

Only this delivery record was updated after the tested snapshot; application
code and test assertions were unchanged. Physical calibration remains approximate,
provider quality was tested with stubs rather than paid inference, and batches do
not continue after closing the browser. No production mutation or deployment was
performed.

The managed development application was restarted after validation and served
the public landing page correctly in a fresh screenshot. Its protected scanner
was verified by the authenticated browser suite, not by bypassing sign-in.
Only expected anonymous 401/development-key notices and the existing PostCSS
warning were observed at preview startup.

## Remaining completion finding — independent multi-sticker correction

The completion assessment identified a functional gap not exercised by the
passing single-region browser correction case. `PhotoMode.tsx` renders an
editing `GreenStickerOverlay` for every calibrated draft. Each editing overlay
has a full-image transparent redraw surface. The last surface intercepts drags
over earlier stickers and redraws the last sticker instead; removal controls
also overlap.

This delivery addressed persisted draft Undo/Redo, fast-edit autosave and blocked
marker gestures. It **did not address** independent editing of multiple sticker
boxes. The required correction is a shared interaction layer or explicit active
region selection, with only the selected region owning the full-image redraw
surface and other regions remaining selectable. A regression must seed two
separated stickers, move/resize the first without changing the second, edit the
second, then reload and verify both persisted geometries independently.

The native task was recorded as implemented after its final completion
assessment. That bookkeeping and the passing tier do not establish that this
remaining R6 interaction works. No application change or additional validation
was performed after this finding.
