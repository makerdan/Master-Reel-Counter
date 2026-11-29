# Mobile Flow digit-clipping investigation

## Scope and admission

Investigation only in Master Reel Counter; no application correction or permanent
test change is authorized. The supplied image
`attached_assets/0_IMG_0182_1795809217862.jpeg` shows right-side clipping of
two-digit Aisle/Section values, read as `04` / `08`. It does not establish the
original CSS viewport, iOS version, action sequence, font state or orientation cause.

Local admission: `68f7d7b1-7b27-4a26-a814-6c643c512528`, revision 1,
plan hash `d3ddf31c048c1bb718afb7300e82fce987bb66fa7d8588e6c06dac49772bb03a`.
Unified contract `93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525`.
The supported provisioner reserved/sealed the identity using a stable retry claim;
`gate:guard --tier test-heavy` returned ADMITTED. The baseline catalog was readable,
schema version 1, with no records. Ordinary assignment authorizes this investigation;
local admission is not a second approval or a workload PASS.

Regression classification: excluded, non-material internal investigation.
The adopted Guard identity is retained in the sealed specification. No recurrence
guard is delivered here; the eventual fix must supply a normal declaration.
Separate verification: not selected.

## Source boundaries

- `MobileCaptureView.tsx`: three equal grid columns, gaps, `p-4` card content,
  `w-full` input wrappers; both inputs have 55px bold centered text, 4.5rem
  height and zero vertical padding, but no horizontal-padding override.
- `components/ui/input.tsx`: supplies `px-3`, i.e. 12px per side at a 16px root,
  plus the input's borders.
- `session.tsx`: adds another `px-4` around the capture card.
- `index.css`: `.mobile-flow-large-input` already forces 55px and disables text
  autosizing locally. It does not assert that the glyphs fit the available width.
- `MobileCaptureView.tsx` sets the root to 16px on mount; `App.tsx` separately
  applies the user's text-size setting. Coexisting writers alone are not proof
  that this symptom was caused by a root-font change.
- `client/index.html` already supplies a device-width viewport. No viewport,
  font-size, accessibility or root-font lifecycle changes are made.

Retain the existing browser infrastructure and bounded tier. No new workflow,
browser service, validation contract or global style is needed for diagnosis.

## Findings and reproducer

**F-001a — verified, Medium: narrow effective viewport clips two-digit input
text.** **F-001 — original physical-iPhone orientation trigger remains unverified,
provisional Medium.** Do not conflate these findings.

The successful supervised diagnostic used the existing isolated database and
approved disposable browser identity. At 393×852 CSS pixels, enter Aisle `04`
and Section `08`, then blur. Both digits fit. Change the effective viewport to
320×852 without changing values, fonts or root size: both right-hand digits clip.
Entering the same values on a fresh 320px portrait page also clips. Thus rotation
is not necessary for the reproduced defect.

The matrix covered portrait widths 393, 390, 375, 360, 359 and 320, each with two
landscape/portrait cycles while blurred, Aisle-focused and Section-focused;
increment/decrement of each value; empty camera-chooser cancellation; and
portrait reload followed by explicitly refilling the values. Unsaved input
values do not survive reload, so reload/refill is not a claim of persistence.
Camera-return coverage was chooser cancellation followed by synthetic `pageshow`
(persisted), bubbling `visibilitychange` and window `focus`, **not** physical iOS
camera suspension/restoration. No photo was selected, processed or uploaded.

| Portrait CSS width | Input border-box width | Usable width | `04` text advance | `08` text advance |
|---|---:|---:|---:|---:|
| 393 | 103.66 | 77.66 | 73 | 70 |
| 390 | 102.66 | 76.66 | 73 | 70 |
| 375 | 97.66 | 71.66 | 73 | 70 |
| 360 | 92.66 | 66.66 | 73 | 70 |
| 359 | 92.33–92.34 | 66.33–66.34 | 73 | 70 |
| 320 | 79.33–79.34 | 53.33–53.34 | 73 | 70 |

All 123 measurement snapshots retained 55px, weight 700, computed
`Inter, sans-serif`, line-height 82.5px, 72px input height, root 16px,
visual-viewport scale 1 and zero viewport offsets. `document.fonts.ready`
settled; the Inter font check returned true. Layout and visual viewport widths
matched the requested CSS widths; there was no horizontal page overflow.
All input scrollLeft readings were zero, including focused/caret-end samples.
At 320px the original inputs had clientWidth 77 and scrollWidth 97/94:
internal text overflow exists despite zero retained scroll.

Landscape at 852px gave the text more room; returning to the same portrait
width restored the same geometry and clipping, not an enlarged font. Step
controls returned `04`/`08` unchanged. The 393px sequence did not reproduce a
new failure. These are **Linux mobile Chromium viewport transitions** using the
existing mobile project (Pixel 5 device profile, DPR 2.75), not a physical
iPhone simulation or Safari result.

### Hypotheses separated

- **Insufficient content width: confirmed for F-001a.** Nested container padding,
  the three-column grid and inherited 24px horizontal input padding leave less
  width than the text requires. The input boxes themselves remain on screen.
- **Actual text enlargement: not observed.** Font metrics remained unchanged
  throughout the reproduced failure. Source CSS declares local autosizing off;
  Chromium's measured prefixed computed property was `100%`, not `none`.
  Neither that property nor the source declaration proves Safari behavior.
- **Retained input scrolling/caret: not the cause of this reproduction.**
  Clipping occurs blurred with scrollLeft 0; focused rotation did not create a
  persistent offset. Physical Safari internal-editor state is still untested.
- **Root-font changes: not observed in this sequence.** Both root writers exist,
  but the measured root stayed 16px. No unrelated lifecycle cleanup is justified.
- **Visual-viewport scaling: not observed.** Scale stayed 1, offsets zero.
  Device Page Zoom, Display Zoom, keyboard and physical Safari restoration remain
  unmeasured; none is reported as the owner's cause.

### Smallest supported correction (proposal only)

Override horizontal padding **only on the two large Mobile Flow inputs**, leaving
55px bold type, 4.5rem height, the grid, global Input defaults and accessibility
unchanged. A disposable-DOM zero-horizontal-padding probe at 320px increased
usable widths to 77.33/77.34px without changing the 79.33/79.34px border boxes;
`04`/`08` became fully visible, scrollWidth became clientWidth (77), and values,
font and viewport were unchanged. Restoring the original 12px-per-side padding
immediately restored the clipping. Before/probe/restored screenshots are retained.

This supports an input-local padding correction for F-001a; it does **not**
establish a fix for an orientation-specific Safari defect. Verify the supported
two-digit range and loaded/fallback font bounds in the implementation task rather
than assuming every arbitrary aisle string fits. No correction is implemented here.

## Regression assertion specification

**Yes, the existing orientation test can pass while this defect occurs.**
`tests/mobile-layout.spec.ts` measures only values, computed font sizes, heights
and two surrounding control font sizes; its equality checks omit available
width, actual glyph fit and internal scroll. It even uses `A-12` / `7`, not two
two-digit values. All of its measured properties can remain equal while the
right-hand digit is clipped.

Extend that existing case in the subsequent fix, not with a new workflow:

1. Enter `04`/`08`; wait for fonts; exercise the matrix above with each input
   focused and blurred. Assert underlying values and approved 55px size remain.
2. Measure border-box minus borders/padding as content width. Use a canvas with
   the exact computed family, weight, font size and spacing to measure text
   advance and ink bounds. Require the full two-digit advance/ink to fit the
   content width (0.5px rounding allowance).
3. After blur, require zero retained scrollLeft and scrollWidth no greater than
   clientWidth plus 1px. Zero scrollLeft alone is insufficient: it was zero
   in the observed failure.
4. Compare tightly cropped input glyph pixels against an unclipped same-browser,
   same-font reference, or an equivalent calibrated visible-ink assertion.
   Native input text has no ordinary DOM Range for its internal editor, so
   `toBeVisible()` on the input and wrapper rectangles are not glyph assertions.
5. A disposable original-padding negative control at 320px must fail the same
   fit/visibility assertion; the scoped correction must pass, with no value loss.

The expected original-padding numerical failure is explicit:
`73 > 53.33 + 0.5` and `70 > 53.34 + 0.5`.
Screenshots visually corroborate the missing right-side strokes.

## Evidence, validation and limits

Evidence bundle: `generated-artifacts/mobile-rotation/evidence.html` is a
self-contained report with selected before/after screenshots and all 124 raw
records (one WebKit availability record plus 123 layout snapshots).
`measurements.json`, `diagnostic-fixture.ts.txt` and `evidence-sha256.json`
retain the raw measurements, exact disposable fixture and file hashes.
Generated evidence is deliberately outside Git and presented separately in the
chat Library; the disposable spec is removed from test discovery before final
validation. No permanent application or existing-test diff is delivered.

Supervised route, using the admitted identity and plan above:

```sh
env -u REPLIT_DEV_DOMAIN TASK_ID=68f7d7b1-7b27-4a26-a814-6c643c512528 \
  TASK_PLAN_FILE=.local/tasks/68f7d7b1-7b27-4a26-a814-6c643c512528.md \
  npm run gate:run -- --tier test-heavy --step browser-tests \
  --file tests/mobile-rotation-diagnostic.spec.ts \
  --pattern 'measure Mobile Flow clipping'
```

- Initial diagnostic `b165863f-ac75-4feb-87c0-3b48011e707a`: one browser case
  executed/passed, but top-level evidence INCOMPLETE because this handoff was
  added while it ran. Not used as a certified result.
- Final diagnostic `e0376aca-70d4-403c-b43a-20a424ec9132`: one selected/executed/
  passed case, zero failed/skipped/cancelled, 55.827s, cleanup confirmed,
  `diagnostic.outcome: SUCCEEDED`. Parent state INCOMPLETE/exit 1 is expected for
  a filtered diagnostic, **not** a full-tier PASS. Target files hash
  `bd35e5218380a051f7401d3ec316ab7a6dfcd39f2aba4a6d7de1aecdf1b07bd7`.
- Local WebKit was actually probed with `webkit.launch()`: launch failed
  (`Target page, context or browser has been closed`). The host-resolved launch
  command pointed to Chromium with `--inspector-pipe`, not a working WebKit
  runtime. No local WebKit or Safari pass is claimed and no browser installation,
  compatibility shim or CI trigger was attempted.
- No physical iPhone/browser-device connection is exposed in this execution
  environment. The precise iPhone Safari trigger, iOS version, effective width
  and portrait-reload outcome remain unknown. Bounded next action: a separately
  available iPhone 15 Pro Safari/device-testing session running the same safe
  matrix with its actual versions and viewport measurements, without requiring
  the owner to reproduce the incident or supply historical evidence.
- Public preview screenshot loaded the signed-out landing page; protected UI
  evidence comes from the authenticated isolated browser fixture, not that capture.

Required final workload is the admitted `npm run gate:run -- --tier test-heavy`,
without selectors, skips or tier changes. Its exact outcome remains in the
append-only gate history associated with this identity. The handoff is finalized
before that dispatch to avoid invalidating its target fingerprint; the final
chat reports the observed outcome separately.

### Full-tier attempt and unrelated blocker

The first full attempt `9997ce3d-b81d-4817-87c6-2ec05d8715eb` ran for 27.780s.
Startup smoke, startup-boundary tests and the audit threshold passed. `schema-check`
failed with:

```text
duplicate migration prefix 0033 requires an explicit samePrefixOrder matching journal order
```

Later steps, including browser-tests, were not reached. Its overall state was
INCOMPLETE because the host also changed port-exposure and asset metadata during
the run; it is not a full-tier PASS. No source edits were made during that run.

The schema failure is source-proven pre-existing, not dismissed merely because
this task is documentation-only: `git diff --exit-code HEAD --
scripts/validate-schema.mjs shared/migration-schema.ts migrations` returned zero;
the pre-task HEAD contains both `0033_add_storage_cleanup_retries.sql` and
`0033_reliable_profile_image_cleanup.sql`, and its journal already lacks the
required explicit ordering for that pair. The validator's deterministic
filesystem/journal branch rejects those unchanged inputs before schema export.
The supported isolated diagnostic route admits only `kind: test` steps;
`schema-check` is `kind: lint`, so it cannot be retried alone through that route.
No unguarded retry, migration repair, catalog ignore, tier change or gate change
was performed. A settled-target full rerun is recorded separately in gate history.
The diagnosis remains delivered; aggregate validation is not claimed green.

## Requirement-to-delivery map

| Label | Planned outcome | Actual delivery | Disposition |
|---|---|---|---|
| R1 | Reproduce trigger or identify specific device gap | Narrow-width reproduction, reversible padding probe, before/after images, 123 metric snapshots; original physical Safari trigger explicitly unverified | Diagnosis delivered with bounded device evidence gap |
| R2 | Targeted fix and detecting assertion | Input-local padding recommendation and original-padding-failing glyph-fit/scroll/visual assertion specified above | Proposed only; no application fix or permanent regression test delivered |

## Input-padding correction delivery

The investigation-only restrictions above describe the historical diagnosis.
The subsequent assigned correction authorizes only the input-local padding fix
and browser guard specified there. No physical Safari orientation fix is claimed.

### Admission and delivered target

- Local identity: `6a91f4eb-4dfb-4111-9d61-514ce582fbd3`, sealed revision 1,
  plan hash `43be909225e9bc48c10f6d8b0e792d74108c191494e2bfe5bca4502ed356a4f2`.
- Unified contract: `93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525`;
  Regression Guard: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
  Normal/material: repairs existing visible clipping. Catalog inspected: empty.
  Pre-implementation `gate:guard --tier test-heavy`: ADMITTED.
- Existing infrastructure retained, consistent with Unified Light. No workflow,
  provider, viewport, global Input, root-font or accessibility changes.
- Delivered application diff: only `px-0` on the two large MobileCaptureView
  inputs. Text remains 55px bold, height 72px, with the existing three-column grid.
- Guard: `tests/mobile-layout.spec.ts` two-digit matrix plus focused helper
  `tests/helpers/mobile-input-visibility.ts`. Loaded-font advance/ink width is
  checked against content width; blurred inputs must have zero horizontal scroll
  and no internal overflow. Native-input glyph screenshots are compared with
  wider same-browser native-input clones (ink area and span, calibrated against
  the old-padding negative control). Disposable paint styling suppresses borders,
  shadows, caret and selection, without changing font or geometry.
- Matrix: `04`/`08` at 320, 359, 360, 375, 393 CSS px; two landscape/portrait
  cycles blurred, Aisle-focused and Section-focused; both step pairs, and empty
  camera chooser cancellation with synthetic foreground events. No real images.
  This is Chromium emulation, not physical Safari/keyboard/camera restoration.
- Separate read-only verification: not selected.

### Current requirement map

| Label | Expected outcome and planned guard | Actual delivery | Evidence / disposition |
|---|---|---|---|
| R1 | Correct narrow-width clipping without changing sizing/layout | Two input-local horizontal-padding overrides; matrix asserts 55px, weight 700, 72px, three columns and stable surrounding font sizes | All five browser cases passed diagnostic below; full required tier pending |
| R2 | Prevent clipped two-digit values after transitions | Matrix asserts values, geometry, scroll and complete painted glyphs; original 12px-per-side DOM control must fail both fit and pixel assertions, then restored inputs must pass | Both original-padding controls rejected, corrected inputs passed; full required tier pending |
| R3 | Preserve the existing 0033 migration order explicitly | `migrations/meta/_journal.json` lists the pair in existing entry order; `scripts/__tests__/migration-contract.test.mjs` validates the real set, then rejects omitted and reversed ordering in disposable journal copies | Owner-approved revision 2 delivery; required full-tier rerun pending |
| R4 | Reconcile stale fingerprints without weakening checks | Existing exact-snapshot case in `scripts/workspace-skill-sync.test.mjs` retains all assertions; only package-scripts/manifest expected hashes reflect the proven historical migration-test change | Owner-approved revision 3 delivery; full-tier rerun pending |

### Validation route and evidence interpretation

Use `TASK_ID=6a91f4eb-4dfb-4111-9d61-514ce582fbd3` and
`TASK_PLAN_FILE=.local/tasks/6a91f4eb-4dfb-4111-9d61-514ce582fbd3.md` with:

```sh
npm run gate:run -- --tier test-heavy --step browser-tests \
  --file tests/mobile-layout.spec.ts --pattern 'Mobile Flow two-digit glyphs'
npm run gate:run -- --tier test-heavy
```

This handoff is prepared before dispatch so documentation does not change the
tested target mid-run. Exact run identifiers, source fingerprints, selected cases,
results and cleanup live in the append-only history associated with this sealed
identity. A successful selected diagnostic is not the required full-tier PASS.
The final delivery message reports actual outcomes and remaining gaps separately.

Observed selected diagnostic: `9e47b0d2-8ce9-4fa8-8552-7e43adcb9d07`,
`diagnostic.outcome: SUCCEEDED`; five selected/executed/passed cases, zero
failed/skipped/cancelled, cleanup confirmed. Target files hash
`61429da45914bb1513f252efbd98a3771897cef010e8a6d80c3aa9b6857b70c2`
was unchanged during execution. It also ran the existing full typecheck wrapper.
Parent INCOMPLETE/exit 1 is expected for a selected diagnostic, not a product
failure or full-tier success. Subsequent edits before full dispatch update this
handoff only, not the tested application/helper/matrix.

The development workflow restarted cleanly. Public preview screenshot at 393px
showed the signed-out landing page; the protected inputs were verified by the
authenticated isolated browser matrix, not the public screenshot. No Safari
or physical-device result is inferred.

### Required full-tier result: FAIL, completion withheld

Bound run `928af772-ab95-4811-8ccd-96766caee529` finished in 27.506s,
cleanup confirmed, unchanged target files hash
`345955145accff397040a85b2548a476b1433bd16a6dff2c3d40e847bf8216b8`.
Startup smoke, startup-boundary tests and the audit threshold passed.
`schema-check` failed with the same historical error:

```text
duplicate migration prefix 0033 requires an explicit samePrefixOrder matching journal order
```

Later steps were not reached. No full-tier PASS or completed acceptance is claimed.
R1 and R2 have passing selected-browser evidence; aggregate acceptance remains
blocked on the required tier. The application and browser guard did not change
after the passing diagnostic; this subsequent handoff update records the outcome.

Provenance: `git diff --exit-code HEAD -- scripts/validate-schema.mjs
shared/migration-schema.ts migrations` returned zero. Pre-task HEAD contains both
`0033_add_storage_cleanup_retries` and `0033_reliable_profile_image_cleanup`,
while its `samePrefixOrder` omits that pair. The unchanged validator rejects
these exact journal/filesystem inputs before schema export. The earlier
investigation's full-tier attempt above documents the identical failure.
This is source-based pre-existing classification, not a passing-retry inference.
`schema-check` is a lint step, so the supported isolated test-retry route does not
admit it; no unguarded retry was attempted.

No unrelated migration or runner repair was made. The smallest next action is
owner authorization to record the existing 0033 pair's journal order explicitly,
amend the sealed task scope through the supported route, and rerun `test-heavy`.
That metadata change would not run migrations or write production data.

### Approved metadata repair and revision 2 handoff

The owner answered **“Repair metadata and rerun (recommended)”**. The supported
amendment retained the same local identity and `test-heavy` binding, producing
revision 2 with plan hash
`a7871da602040c861c3849de50a63878246c3ac7acda96c5c3d9e82496b88a6c`.
`gate:guard --tier test-heavy` returned ADMITTED before the metadata/test edits.
The earlier diagnostic and failure remain revision 1 evidence, not revision 2
acceptance. The already-delivered Mobile Flow application/helper/matrix were
preserved unchanged; amendment does not retrospectively certify a run.

The additional scope is only the existing pair's explicit `samePrefixOrder`
declaration and a migration-contract recurrence guard. No SQL, schema model,
runner, workload or database was changed. The guard requires the existing two
entries' order, validates the actual repository migration set, and uses disposable
journal files to prove that omission and reversal both reject with the original
ordering error. R3 joins R1/R2 in the amended normal-form declaration; Regression
Guard and Unified contract identities above remain unchanged. The full required
tier now covers `schema-check`, `migration-contract`, compilation and all browser
cases with no selector, skip, workload change or tier switch.

This amendment handoff is finalized before the revision 2 full-tier dispatch.
The append-only history records its actual outcome and tested target; the final
chat reports that observation rather than treating this planned rerun as PASS.
Separate verification remains not selected.

### Revision 2 full-tier result and next existing blocker

Run `de9984ea-997a-4651-a4c4-005e8f8305b7` returned FAIL in 35.989s;
cleanup confirmed and target files hash
`9e4f89a2ddcbb1c374638345e24deef7db2494996c46ef88d4ccec0d72e33666`
was unchanged. `schema-check`, `migration-contract` (including R3's acceptance
and both negative controls) and `release-schema-contract` now passed.
`workspace-skill-contract` failed its case **“all unrelated scripts, validation
order/budgets and private-state ignore bytes are preserved”**. Later steps
were not reached, so completion remains withheld.

Its package-scripts expectation is the old hash
`e6e6ae4d60296699603b21931824012c4984a9c737cb9730ee1c0cc78d66eecb`;
actual scripts hash is
`ed4c4c4f4be51b6f61426cdb0615e342eec02aee51f57daf40ca333a7dd53ce5`.
Static comparison also finds its manifest expectation stale:
`dd9f0837858a9ebb0a22067309a07f1ac4fad8293d6789a334a9555059a27b15`
versus actual
`2bc39fe0e2773d88a49a25b0df3c5a1e1ef77a07df1e125b006ae561b0aa55d0`.
Both ignore-file hashes still match.

Provenance is exact: `git diff c9b48792 --exit-code --
scripts/workspace-skill-sync.test.mjs package.json docs/validation/manifest.json`
returned zero against the pre-task source. Both stale expectations exactly
match the files before historical commit `f0676891`, which added the migration
and release-schema aliases and tier steps. The current actual bytes match those
previously committed changes; this task did not change scripts or workloads.
The supported isolated retry in
`generated-artifacts/mobile-workspace-retry.log` reproduced the same single
failure. It is diagnostic evidence only, not full-tier acceptance.

No fingerprint assertion was weakened or changed. Updating these two stale
expected snapshots is a distinct approval decision; neither the original input
fix nor the owner's specific 0033 metadata approval is treated as blanket
permission to edit unrelated validation expectations.

### Approved fingerprint refresh and revision 3 handoff

The owner answered **“Refresh fingerprints and rerun (recommended)”**.
Supported amendment retained identity and tier, producing sealed revision 3,
plan hash `79786a768375fb98f22e73eb0081e7eae63c8fd5e50c613d7e7cf515b3f0fb39`.
The pre-implementation guard returned ADMITTED before edits to the snapshot case.

Only its two stale expected hashes and explanatory comment were refreshed.
The previously committed migration-test change above accounts exactly for both
old/new hashes. No package script, manifest, workload, timeout, skip rule, ignore
file or priority was changed. The existing test still requires exact hashes,
unchanged private-state ignores, priority 3, timeout 1020000 and its retained
workspace-skill step. This pure assertion-metadata refresh is covered by that
existing snapshot case, not a redundant test of the test.

R1/R2 browser delivery and R3 journal/negative controls remain unchanged.
Revision 3 will rerun the complete bound tier with no filters. This handoff is
prepared before dispatch; the associated append-only gate history records actual
target/outcome, and the final chat reports them. Earlier failed runs and selected
diagnostics remain historical observations, not revision 3 acceptance.

### Revision 3 full-tier result: metadata checks passed; package install blocked

Run `66f74589-f83c-47fa-9811-0e21cc22018f` returned FAIL in 141.355s,
cleanup confirmed, unchanged target files hash
`e28496660a6c801352cca0055782ba1e66313d0a8c946e4a015c2145b8725098`.
The fingerprint refresh passed. Startup, audit, schema, migration contracts,
workspace-skill contract, full compilation, storage lint, port-reference scan
and storage-lint contract all passed. Unit tests reported 418 passed, two failed,
one skipped; later steps were not reached.

Guarded tooling retry `37ad48dd-f7ef-4903-beb5-67cf32114c34` identified
**“portable locked installs retain fixed Zod and compatible adapters”**
as the one failing case out of 26 in that file. The guarded media retry of
**“portable locked install resolves only patched Multer copies”** also failed.
Both cases run a clean `npm ci` in disposable directories. npm's retained
diagnostic log records E403: pinned `vite@7.3.7` is blocked by package security
policy. Existing root and sandbox installations match their locks, and their
installed-tooling build cases passed. No firewall bypass or registry override
was attempted.

Package manifests/lockfiles and both clean-install cases are unchanged against
pre-task `c9b48792`. This is an external clean-install policy/availability blocker
on existing dependency inputs, not a failure caused by the input-padding or
approved metadata corrections. Classification does not turn this run into PASS.
The required full tier remains unmet, so completion remains withheld.

Read-only package metadata shows latest Vite is 8.4.0; the existing React plugin
supports Vite only through major 7. The latest compatible 7.x release is 7.3.8.
Trying that same-major patch in root and sandbox, with ordinary package security
checks still active, is a distinct dependency-change approval decision. No package
update, major upgrade, coverage change or additional product edit was made.

### Owner-requested update from Main

The owner requested **“Update from Main.”** The fetched Main snapshot
`bdb792ac` was merged while preserving the two input-local padding overrides,
the five-width browser matrix and native-glyph helper. The two merge conflicts
were limited to the memory index and the preserved-script snapshot test. The
latest Main snapshot expectations and additional checks were retained; duplicate
firewall guidance was consolidated without losing its diagnostic-log lesson.
The staged registry merge guard passed (92 identities/tombstones, 486 objects).

Main already contains the Vite 7.3.8 dependency repairs and explicit migration
ordering, so no separate dependency upgrade was authorized or implemented here.
Main also owns a changed validation workload: the audit moved to its dedicated
check, and `test-heavy` now has a 2040000ms budget. Preserve that imported policy;
do not silently execute the old sealed workload or imply the former tier
fingerprint certifies the new one.

Installed root and Mockup Sandbox Vite copies still report 7.3.7 while both
merged lockfiles require 7.3.8. The source synchronization is delivered, but
dependency synchronization and supported plan/workload amendment are prerequisites
to the next task-bound validation. No required-tier PASS or task completion is
claimed by this Main update. The configured post-merge script also pushes the
database schema, so it was not run merely to install dependencies under this
task's no-migration boundary.
