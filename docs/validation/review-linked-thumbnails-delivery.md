# Review linked photo thumbnails — delivery handoff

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
