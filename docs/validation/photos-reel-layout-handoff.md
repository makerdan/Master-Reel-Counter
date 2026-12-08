# Photos Reel Row Layout and Number Size Delivery

## Governing context

Assigned scope: update Photos Reel section rendering in `client/src/pages/session/PhotoStrip.tsx` so every parent photo starts on a new line followed by its linked detail shots, every unaffiliated photo without linked detail shots starts on its own new line, and orphan detail shots do not visually attach to an unrelated unaffiliated photo's row; double the Photos Reel card image number font size from 10px to 20px while preserving bold monospace styling, tight alignment, and zero horizontal overflow on mobile and desktop; preserve 2-column mobile / 3-column desktop card widths, detail-shot indicators, and section-wide lightbox navigation; add authenticated browser regression coverage in `tests/photos-reel-layout.spec.ts`.
Classification: material existing Photos Reel layout and card typography change; normal Regression Guard form (`material: true`).
Independent verification: not selected.

Admitted identity: `d15f7d9e-fa92-4875-9d4d-68aecfc56cd5`, revision 1.
Plan hash: `1606ae4ddbce855b5f81d7f020a09747d92f6ce10d1e3922da59acc59d23f02b`.
Unified contract pin: `fbabc043ffa91c5c03a5d6b8fbf7f8c533d1f1ec6293f0eba53c5540ebd1fc59`.
Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
Pre-implementation guard: `ADMITTED`, revision 1. No amendments.
Baseline catalog (`docs/validation/failure-baseline.json`) inspected: three non-ignored intermittent watches (`review-sync-readmission-review-read-401`, `clerk-form-client-trust-session-timeout`, `mobile-photo-queue-settings-restore-timeout`); none ignored or owned here.

Implementation summary:
- Added `groupSectionPhotoRows(sectionPhotos)` in `client/src/pages/session/PhotoStrip.tsx` to partition each section's ordered photos into contiguous row groups without changing photo ordering or lightbox indexing. Each non-linked-detail photo starts a new row group, linked detail shots stay in their parent's row group, and orphan detail shots without a parent in the same section start their own separate row group.
- Rendered each row group in its own `grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-3 gap-3` container inside a `space-y-3` wrapper so single-photo rows retain identical column widths and spacing on desktop and mobile.
- Updated the card image-number element to `text-[20px] leading-tight font-mono font-bold text-muted-foreground tracking-wide truncate` with `data-testid="strip-seq-${photo.id}"` (avoiding collision with existing `[data-testid^="strip-card-"]` selectors) and added `min-w-0` on the card metadata container.

## Requirement map

All assertions live in `tests/photos-reel-layout.spec.ts`, discovered by the Chromium project via the `browser-tests` step in `docs/validation/manifest.json`.

| Label | Planned recurrence | Delivered assertions | Outcome |
| --- | --- | --- | --- |
| R1 | Parent and unaffiliated photos sharing rows with prior detail shots or other unaffiliated photos, or orphan detail shots attaching to unrelated unaffiliated rows | Desktop (1280×900, 3-col) and mobile (390×844, 2-col) bounding-box assertions verify `orphanDetail` sits on its own row above `parent1`, `parent1` starts in column 1 followed by `detail1a`, `detail1b`, `detail1c` with clean wrapping onto the next line, `unaffiliated1` and `unaffiliated2` each start on their own column-1 row with preserved card widths, and `unlinkedDetail` starts on its own row below `unaffiliated2`. | PASS in full bound run `f24e04d9-7f66-4ff7-b0fb-e309af3ec11d` |
| R2 | Card image numbers remaining 10px or overflowing card bounds on desktop/mobile | Computed style and overflow checks on `[data-testid="strip-seq-<id>"]` and `[data-testid="strip-card-<id>"]` across all 8 Section 1 cards on both desktop and mobile assert `fontSize === "20px"`, `fontWeight >= 700`, monospace `fontFamily`, and `scrollWidth <= clientWidth + 1`. | PASS in full bound run `f24e04d9-7f66-4ff7-b0fb-e309af3ec11d` |
| R3 | Section-wide lightbox navigation breaking across row groups | Opens lightbox from `orphanDetail` and steps through all 8 photos in Section 1 via `button-lightbox-next`, asserting each photo's `objectStorageKey` renders in order, then closes cleanly. | PASS in full bound run `f24e04d9-7f66-4ff7-b0fb-e309af3ec11d` |

## Validation

Bound tier: `test-heavy`, the lightest registered tier whose workload executes Playwright.
Invocation:

```sh
TASK_ID=d15f7d9e-fa92-4875-9d4d-68aecfc56cd5 \
TASK_PLAN_FILE=.local/tasks/d15f7d9e-fa92-4875-9d4d-68aecfc56cd5.md \
npm run gate:run -- --id d15f7d9e-fa92-4875-9d4d-68aecfc56cd5 --tier test-heavy
```

Focused diagnostics before full validation:
- `b864f142-8e2d-49fa-8d67-20ce7d3f96bf`: 1 executed, 0 passed, 1 failed because the test fixture uploaded Section 1 photos in ascending order while `GET /api/sessions/:id/photos` returns newest-first. Updated fixture upload order and desktop unlinked-detail margin expectation; no product code change.
- `49e4bdce-f30f-40df-acf1-9a85d7909029`: 1 executed, 1 passed, 0 failed (`diagnostic.outcome: SUCCEEDED`).

## Actual bound results

Full bound run `f24e04d9-7f66-4ff7-b0fb-e309af3ec11d` (2026-12-08, 1,969,416ms):
- Gate state: **PASS**
- All 19 steps executed and passed (0 failures, 0 omitted).
- `browser-tests`: 302 passed, 2 existing skips (pre-existing pageview diagnostics), 0 failed (1,654,216ms).
- Tested HEAD: `43a797ba2c226a19b8db7e3e1498bdda3bdf62fe`.
- Tested source fingerprint (`filesHash`): `a69bf6125e0524f9238e2e47e2663d9dbcff7e7815407f4f5beed61e042d9155` (identical before and after the run).
- Workload fingerprint: `2e719de508c6cb6ecb2776ba0a18be40f2243ec75132ccd358eca3ab0da13840`.
- Evidence: `.local/failure-gate-unified/runs/f24e04d9-7f66-4ff7-b0fb-e309af3ec11d.jsonl` and `test-results/failure-gate/playwright.json`.

**Assessment: PASS.** No application or test changes followed the bound validation run. This handoff document was written after the run to record final evidence only.
