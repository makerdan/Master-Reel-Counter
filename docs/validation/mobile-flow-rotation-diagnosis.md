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
