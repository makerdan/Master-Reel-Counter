# Photos Reel wheel input handoff

## Scope and admission

Native task: 1547. Local plan: `ece9afad-c16b-4e5b-91cf-dd254eb11262`,
revision 2; plan hash `3a024835ab16777aed23fcdaf4e1a8047a52da36c0d0f8902c01e4448eb0128f`.
Unified contract: `fbabc043ffa91c5c03a5d6b8fbf7f8c533d1f1ec6293f0eba53c5540ebd1fc59`.
Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
Revision 1 was sealed and guarded before diagnostic edits. After run
`51b559c0-3bdc-48d4-b3ca-6dffc1963435` failed on a pre-existing
`workspace-skill-contract` package-scripts fingerprint mismatch, the owner
authorized checking and repairing that fingerprint and rerunning `test-heavy`.
Revision 2 amended the sealed plan and passed `gate:guard` before editing
`scripts/workspace-skill-sync.test.mjs`.
No product behavior, zoom math, tier workload, baseline exclusions, or dependencies changed.
Retain the existing synchronous transform ref and cursor compensation; additional
zoom infrastructure is unnecessary.

## Observations and implementation

The initial isolated whole-file run `94dc7e62-1366-4f4f-b0d0-9745e736bd3d`
executed four cases: three passed; the first wheel input left scale at 1 rather
than 1.2. Subsequent focused probes passed, including repeated opens, so the
failure is not deterministic across isolated executions. Temporary diagnostics
were removed. One temporary diagnostic had a TypeScript error, corrected before
further browser execution.

The failing test previously used `mouse.move`, which does not perform locator
actionability checks, immediately after reading image geometry. It now first
hovers the image through Playwright's stable/receives-events checks, samples its
geometry, hovers the same 70%/35% off-center detail, and explicitly verifies the
hit-tested target. No fixed sleep, wheel retry, synthetic replacement for real
wheel input, assertion relaxation, or scale reset was added.

Evidence supports a first-input readiness race in the test setup, not a proven
product wheel-handler defect or a proven browser-engine root cause.

## Requirement map

| Label | Expected outcome | Actual guard and evidence | Disposition |
|---|---|---|---|
| R1 | Real off-center wheel input reaches scale 1.2 / 1.44 / 1.2 without detail drift | `tests/photos-reel-lightbox.spec.ts`, “anchors off-center image detail during wheel zoom, after pan and rapid input without limit drift”; exact scale assertions, ten consecutive frame samples within 2px, pins within 2px, plus real image hit-target assertion | Isolated run `0ad55c2b-9335-43f1-8c43-2e929ee21f3f`: passed |
| R2 | Pan, rapid input, limits, resize, navigation, close, and touch swipe survive | All four existing cases in the same file; no geometry assertion removed | Same isolated run: 4 executed, 4 passed, none skipped |
| R3 | `workspace-skill-contract` preserves exact `package.json` scripts hash after verified merged unit-test additions | `scripts/workspace-skill-sync.test.mjs`, “all unrelated scripts, validation order/budgets and private-state ignore bytes are preserved” | Verified diff against `a2f7fdae` contains only `detachedDetailPhotos.test.ts`, `autoSection.test.ts`, and `offlineQueueAutoSection.test.ts` in `test:unit`; updated expected hash to `70e2adc8c7f3ca0ce1d0c8392cb4b798d5602d291de4b534494cd9034cdfe49b` |

The initial failing whole-file run is the negative observation; unchanged exact
scale and geometry assertions still detect a missed wheel event. Isolated passes
are diagnostic evidence, not a full-tier PASS or evidence of pre-existing provenance.

## Required validation and limits

Bound tier: `test-heavy`, defined in `docs/validation/manifest.json`, including
`browser-tests`, typecheck, unit tests, and all other registered steps.

```sh
TASK_ID=ece9afad-c16b-4e5b-91cf-dd254eb11262 \
TASK_PLAN_FILE=.local/tasks/ece9afad-c16b-4e5b-91cf-dd254eb11262.md \
npm run gate:run -- --tier test-heavy
```

The full-tier result is recorded by the supported gate's run history against the
tested source fingerprint; this document precedes that run to avoid target drift.
Full run `51b559c0-3bdc-48d4-b3ca-6dffc1963435` reported FAIL:
startup smoke, startup boundaries, schema, migration, and release-schema checks
passed. `workspace-skill-contract` failed its case “all unrelated scripts,
validation order/budgets and private-state ignore bytes are preserved” on the
package scripts fingerprint; the remaining fifteen steps, including browser
tests, were not reached.

Guarded isolated retry `2fc2a289-bacf-417f-980e-af16952fd391` reproduced the
same assertion. The expected scripts hash is
`d793fb7b3ec11a61f72ed2522d3ebd4730e4d816a4c9f22e6b1e33ee91e4e8e7`;
both the current and committed pre-task package scripts hash to
`70e2adc8c7f3ca0ce1d0c8392cb4b798d5602d291de4b534494cd9034cdfe49b`.
Neither package.json nor the failing contract test changed in revision 1.
Git history (`a2f7fdae..HEAD`) confirmed the only change in `package.json`
`scripts` was adding three merged unit tests (`detachedDetailPhotos.test.ts`,
`autoSection.test.ts`, `offlineQueueAutoSection.test.ts`) to `test:unit`.
Under owner authorization and amended revision 2, `scripts/workspace-skill-sync.test.mjs`
was updated to `70e2adc8c7f3ca0ce1d0c8392cb4b798d5602d291de4b534494cd9034cdfe49b`.

The full revision-2 `test-heavy` run `294f3de0-82c3-4727-8bef-fb3f66fa8209`
executed all 21 steps (`notReached: []`):
- All 20 non-browser steps passed, including `workspace-skill-contract`,
  `typecheck`, `unit-tests`, `validation-contracts`, and `unified-gate-contract`.
- In `browser-tests`, 320 cases passed, 2 skipped, and 31 failed.
- All 4 cases in `tests/photos-reel-lightbox.spec.ts` passed in full `test-heavy`:
  - `anchors off-center image detail during wheel zoom, after pan and rapid input without limit drift`
  - `bounds wheel and button zoom, keeps pins aligned, and preserves navigation and close`
  - `stays bounded, pin-aligned, resettable and navigable after viewport resizes while zoomed`
  - `unzoomed touch swipe still navigates`
- All 31 failures are pre-existing and untouched by this task's diff:
  30 cases across `guest-invite.spec.ts`, `mobile-layout.spec.ts`,
  `mobile-photo-upload.spec.ts`, `offline-queue.spec.ts`, and
  `photo-workflow.spec.ts` failed with `DOMException: The requested version (3) is less than the existing version (4)` (tracked by active Task #1557),
  plus `mobile-layout.spec.ts` line 494 (`Quick Entry preserves Receiving sections across queued captures and toggle changes`).

Self-classification does not waive the failing aggregate `test-heavy` run:
local gate status remains `FAIL` (not `PASS`). The owner confirmed Task #1557
merged on main; because this isolated task checkout remains on its pre-merge
fork and cannot pull from main, Task #1547 closes without duplicating Task
#1557's IndexedDB test edits so its scoped changes apply cleanly on top of main.
Local browser policy enables Chromium and mobile Chromium; mobile WebKit is
CI-only and is not claimed verified here. No independent verifier was selected.
