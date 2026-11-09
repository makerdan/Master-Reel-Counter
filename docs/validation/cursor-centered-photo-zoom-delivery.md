# Cursor-centered Photos Reel zoom delivery

## Scope and preflight

Approved native task: 1127. Local Unified identity:
`2f02551a-2545-4bdb-97e0-d0ce92299fae`, sealed revision 1,
plan hash `8f9926c09bfa17c167220ec6b3c992e5d4a16f111367e893b42d1e700a694b3b`.
Unified contract: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
Regression Guard: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`;
normal form, material existing-behavior change.

Executor compared the approved design with current Lightbox and canonical contracts.
Retain local centered transform model and shared image/pin group; no new library,
service, workload or redesign. Already-approved scope remains unchanged.
Baseline catalog was valid with zero records. Provisioning succeeded using stable
claim reconciliation. Before application edits, `gate:guard -- --tier test-heavy`
with the provisioned identity and sealed plan returned ADMITTED revision 1.
Historical warnings from `gate:status` concern other identities; current checkout
dependencies and full contract reported CHECKS_AVAILABLE. No host lifecycle
acceptance is claimed.

## Requirement map

| Label | Expected outcome | Actual guard | Evidence / disposition |
|---|---|---|---|
| R1 | Off-center image detail stays under wheel cursor, including after drag and rapid input | `tests/photos-reel-lightbox.spec.ts`, “anchors off-center image detail during wheel zoom, after pan and rapid input without limit drift”: normalized image point, 10 painted frames per anchor, maximum Euclidean error below 2px; real mouse in/out, measured 40×30px drag, synchronous four-event burst with exact expected scale | Implemented; execution results recorded below |
| R2 | Bounds/no-ops, pins, scrolling and existing controls remain correct | Same case checks shared pin/image geometry within 2px, bounds 1–8, exact transform equality at limits and horizontal/zero delta, centered minimum, wheel default prevention, unchanged scroll and Escape. Existing bounds/button/reset/drag/navigation/close case retained with centered reset/navigation assertions; existing touch-swipe case retained | Implemented; execution results recorded below |

The old center-only handler would move the initial normalized point by 20% of its
offset from center on the first 1.2× wheel event (many pixels, exceeding 2px).
The test also requires the exact compound scale from a burst without intervening
React renders, so stale per-render wheel state cannot satisfy it. This is
recurrence-detection reasoning, not a claimed executed negative control.

Production delivery uses one synchronously updated complete transform ref plus
React state. Wheel compensation is not drag-clamped; pointer dragging retains its
existing containment. Transforms are immediate, avoiding interpolation from stale
rendered scale/pan. Buttons retain center-based scaling; minimum/reset/navigation
recenter. Native wheel listener still prevents scroll and cleans up on unmount.

## Validation and tested snapshot

Bound workload: `docs/validation/manifest.json`, `test-heavy`, including
`browser-tests` and Chromium `tests/photos-reel-lightbox.spec.ts`.
Supported context for guard and execution:

```sh
TASK_ID=2f02551a-2545-4bdb-97e0-d0ce92299fae \
TASK_PLAN_FILE=.local/tasks/2f02551a-2545-4bdb-97e0-d0ce92299fae.md \
npm run gate:run -- --tier test-heavy
```

Run records in the Unified registry bind observed results to revision 1,
workload hash and content-based tested target. The source/test diff from this
delivery consists of `PhotoStrip.tsx` and `photos-reel-lightbox.spec.ts`.
Focused diagnostics do not replace the required full workload.

Focused diagnostic `eda72e30-4b1e-43b2-8850-380e89341190`: **SUCCEEDED**,
3 observed/executed/passed, zero failed/skipped/cancelled. Typecheck passed before
browser dispatch; step exit 0, clean supervision and cleanup. The aggregate is
correctly INCOMPLETE because it is filtered, not the required full tier.
Its tested source fingerprint is
`f1938b9e7c8340ce8cb93fa1ef4ea0be551207f1e3e6a0d8ace452fbb886601e`,
based on HEAD `9c86bc159aa437163b48912c2921eb50a6bbc2e1` plus the delivered diff.
Only this handoff documentation changed afterward; implementation/tests are unchanged.

The actual full-tier result is retained by the supported runner in this identity's
append-only history under `docs/validation/unified-registry-v2/tasks/2f/` with
content-addressed run evidence under `objects/`. Select the latest `purpose: bound-tier`
run (not `purpose: diagnostic`) for its state, target fingerprints, per-step
outcomes and unresolved gaps. `npm run gate:history -- --limit 10` also provides
derived local summaries. This handoff is finalized before the full workload so
documentation edits do not change its tested target. A final executor outcome
record is retained outside the seal at
`.local/tasks/cursor-centered-photo-zoom-outcome.json`, linking the actual full run
and its requirement evidence without modifying the tested source snapshot.

Local browser policy enables Chromium and mobile Chromium; WebKit remains CI-only.
The Photos Reel suite is included in Chromium. No full browser-matrix PASS is
claimed by this local workload.

Separate read-only verification: **not selected**.
