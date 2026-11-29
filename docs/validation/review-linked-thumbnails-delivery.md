# Review linked photo thumbnails — delivery handoff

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
