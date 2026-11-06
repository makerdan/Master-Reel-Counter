# Floor label horizontal layout

## Scope and admission

The approved change is presentation-only in
`client/src/pages/session/MobileCaptureView.tsx`: the checkbox stack uses
`w-max self-start` instead of `w-full`, and only the floor-label text gains
`whitespace-nowrap`. The three capture columns and all handlers are unchanged.
Quick Entry, Single Entry Mode, backend services, dependencies, text, text size,
colors, and checkbox dimensions are unchanged.

Execution identity: `e7c63ced-edae-4b6b-b32f-6a930660a5e7`, sealed revision 1.
Plan hash: `74df9470533fffaa3c30506919b7eeb387eba1983e9d724a060b175380901ffd`.
Unified full-contract pin:
`5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
Regression Guard full-contract pin:
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
Classification: excluded, cosmetic, material false. No new automated recurrence
guard is required. The approved plan remains accurate and proportionate under
Unified Light; retain the existing grid and validation machinery, add none.
`gate:guard -- --tier test-fast` returned ADMITTED before application edits.
The inspected baseline catalog is valid JSON with an empty records array.

## Requirement-to-delivery map

| Requirement | Actual delivery and observed evidence | Disposition |
| --- | --- | --- |
| Full label on one line without shrinking or truncation | Real component rendered at 320, 390 and 1280px. Text range has one line, font remains 14px, full text visible. | Delivered |
| Below Receiving and easy to tap | Floor row starts below Receiving; checkbox remains 32×32px. Tapping label text checks and unchecks at all three widths. | Delivered |
| No new overlap or page scrolling | Floor row intersects none of nine adjacent controls; document width equals viewport at each width. All nine neighboring control rectangles at 320px match original styling exactly. | Delivered |
| Preserve state and note tagging | Toggling adds the existing aisle/section note and removes it on uncheck. Receiving activates and restores original aisle. All handlers unchanged in source. | Delivered |
| Preserve unrelated modes and visual styling | Source diff changes exactly two class strings in MobileCaptureView, not any other occurrence. | Delivered |

## Rendered evidence and limits

Focused executor inspection mounted the actual production component and its real
UI components/CSS in a browser-only routed document. Authentication identity and
settings were stubbed only in that isolated browser context; no app auth bypass
or preview route was added to application code. No backend mutation was made.
The fixture initialized aisle 12 and section 7. It used installed system Chromium.
Screenshots at 320, 390 and 1280px were inspected.

Local ignored artifacts: `generated-artifacts/floor-label-inspection.mjs`,
`floor-label-results.json`, and `floor-label-{320,390,1280}.png`.
Original-style comparison: `floor-label-original-320.png`.
These are local diagnostic evidence, not permanent validation infrastructure.
The first attempts exposed fixture environment issues (missing bundled browser,
duplicate query-provider module identity, and an incorrect expected note string);
the corrected component inspection completed successfully.

At 320px the original layout already overlaps auxiliary photo buttons with
aisle/section steppers by about 2.34px. The original-style browser comparison
proved their rectangles unchanged by this patch. This separate presentation issue
is not repaired here. No new overlap is introduced by the floor-label change.

The application workflow started successfully. The unauthenticated application
screenshot renders its landing/sign-in page. The signed-in full-session UI was
not verified; component inspection is not end-to-end sign-in or upload evidence.
Separate independent verification was not selected.

## Bound validation

Only `test-fast` is bound. The canonical manifest includes typecheck,
storage-lint, and storage-lint-contract within 180 seconds.

Supported command:

```sh
TASK_ID=e7c63ced-edae-4b6b-b32f-6a930660a5e7 \
TASK_PLAN_FILE=.local/tasks/e7c63ced-edae-4b6b-b32f-6a930660a5e7.md \
npm run gate:run -- --id e7c63ced-edae-4b6b-b32f-6a930660a5e7 --tier test-fast
```

The revision-bound run result, target fingerprint, and individual observed
outcomes are recorded by this command in `docs/validation/unified-registry.json`
under this identity. This document does not predeclare a validation PASS.
No deployment is included.
