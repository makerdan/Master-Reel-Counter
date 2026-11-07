# Narrow-phone capture control spacing

## Scope and admitted revision

Only the capture form's spacing changes in
`client/src/pages/session/MobileCaptureView.tsx`. Below 360px, `-mx-2`
extends the grid into the existing card padding and `gap-x-4` separates the
columns. The additional grid width exactly offsets the larger gaps: no control
shrinks. At 390px and desktop, the original layout is unchanged. Wording, colors,
handlers, floor-label styling, backend, dependencies and validation infrastructure
are untouched. Retain the existing layout and checks; no additional machinery
is warranted under Unified Light.

Execution in the assigned task checkout:

- Identity: `fb068732-149e-416c-974e-91b68385e730`, sealed revision 1.
- Plan hash: `d98bc0af92a576114370059fa38700b17b60a516e8112fc07f055a32d443310f`.
- Unified contract: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Regression Guard: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: excluded, cosmetic, material false; no material behavior change.
- Baseline catalog: valid, empty records array.
- Stable retry claim checked against accessible records before admission;
  `gate:new` provisioned the identity and `gate:guard` reported ADMITTED
  before application edits. No amendment was necessary.
- Delivered component SHA-256:
  `3896b0ddea30552241d8a3c9fcaff2519ad8c4a947fc874848e53746644b30a3`.

This handoff supplements, rather than rewrites, the historical
`docs/validation/floor-label-handoff.md`.

## Requirement-to-delivery map

| Requirement | Actual delivery and observed evidence | Disposition |
| --- | --- | --- |
| Separate visible and tappable capture bounds | Measured all 13 visible controls pairwise at 320, 390 and 1280px: no intersections. At 320px upload-to-aisle and Quick Entry-to-section gaps are each 5.65625px. | Delivered |
| Establish original-style defect | Before the class change, the same real component at 320px overlaps these two pairs by approximately 2.34px. Original 390/1280px layouts have no overlaps. | Confirmed |
| Preserve touch sizes and wider layouts | Compared baseline and delivered rectangles: the original 11 grid controls retain width and height within 0.02px rounding tolerance at all three widths; 390/1280px grid rectangles are unchanged. Auxiliary buttons remain 48×48, camera 80×112, steppers 80px high, checkboxes 32×32. | Delivered |
| No scrolling; floor label stays horizontal | Document widths exactly 320, 390 and 1280px; floor text has a single text-range line at every width. | Delivered |
| Every capture control can be tapped | Each of 13 controls passes center and inset hit tests. Taps change both steppers, focus inputs, toggle Receiving/floor on and off, open the corresponding camera/file chooser, open/close Quick Entry, edit Notes and Clear all values. | Delivered |
| Preserve wording, colors and handlers | Source diff changes one form class string only. No handler or data-contract changes. | Delivered |

## Rendered inspection evidence and limits

Local ignored diagnostic files:

- `generated-artifacts/photo-buttons-inspection.mjs`
- `generated-artifacts/photo-buttons-baseline.json`
- `generated-artifacts/photo-buttons-results.json`
- `generated-artifacts/photo-buttons-inspection.log`
- `generated-artifacts/photo-buttons-{320,390,1280}.png`

The bounded browser inspection mounts the actual production component and
real UI/CSS in an isolated browser-routed document on the running Vite origin.
Only that browser context stubs authentication identity and settings. There
is no application auth bypass, new app route, backend mutation or uploaded file.
The fixture starts at aisle 12/section 7. A first diagnostic hit test used a
point outside a rounded button corner; using a 6px interior inset correctly
tests the tappable surface. The corrected full inspection passed at all widths.
This is executor component inspection, not a permanent regression suite.

The preview workflow starts successfully and hot-reloads this frontend change.
The app-preview screenshot shows the public landing page, not the signed-in
full-session UI. Signed-in end-to-end UI and real uploads were not verified.
Separate independent verification was not selected. No deployment is included.

## Bound validation

Only `test-fast` is bound: typecheck, storage-lint and storage-lint-contract,
with the unchanged 180000ms manifest budget.

```sh
TASK_ID=fb068732-149e-416c-974e-91b68385e730 \
TASK_PLAN_FILE=.local/tasks/fb068732-149e-416c-974e-91b68385e730.md \
npm run gate:run -- --id fb068732-149e-416c-974e-91b68385e730 --tier test-fast
```

The supported runner records the actual result, target fingerprint and step
outcomes under this identity in `docs/validation/unified-registry.json`.
Observed result: **PASS**, run `93c74934-395e-489a-9bdb-88d0471dc2a4`,
revision 1, 45.487 seconds. All three steps passed with exit 0, complete cleanup,
no timeouts or interruptions, and identical before/after target fingerprints.
The only later source-delivery edit is this document's result annotation;
the tested application component is unchanged.
