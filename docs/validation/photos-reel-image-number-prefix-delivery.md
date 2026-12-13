# Photos Reel Image Number Prefix Delivery

## Context

- Task: 1606, “Prefix Photos Reel image numbers with i.”
- Admitted plan: `.local/tasks/ff48a531-595b-472a-a67c-c62b778f879b.md`, revision 2.
- Regression Guard contract: `.agents/skills/regression-guard/SKILL.md`.
- Approved scope: Photos Reel card numbers, parent-photo picker labels, the Sequence Badge Help Guide example, and browser regression coverage. The user separately authorized a digest-only correction to the stale package-script assertion.
- Classification: material existing-behavior change; recurrence assertions were added to the Photos Reel layout browser test and the workspace-script contract test.
- Delivery snapshot tested: `HEAD 4d23ee4b83633c62b405c5d3bb7f84a3647d7bb3`, target files hash `123f43b3e5e408b082655e8b5e4a71ec0fe2d824a76b2860e5bf659d4a5d2149`.
- Admission and pre-implementation guard: local task `ff48a531-595b-472a-a67c-c62b778f879b`, bound to `test-heavy`; revision 2 guard passed before validation.

## Requirement map

| Requirement | Recurrence and expected outcome | Actual delivery and evidence | Disposition |
|---|---|---|---|
| R1: Filename and fallback image numbers are prefixed | Every Photos Reel card shows a lowercase `i` before the filename-derived suffix or short-filename photo-ID fallback. | `tests/photos-reel-layout.spec.ts` asserts exact `i324` text for a three-digit filename suffix and exact `i<id>` for a short filename seeded in the isolated browser database. | Delivered; exercised in the passing browser suite. |
| R2: Parent picker labels are clean and numerically sorted | Options use `ROW / 1 · i324` without `#i`, ordered by numeric image number. | The layout browser test opens the picker, compares the complete expected option list in ascending numeric order, and rejects any `#i`. | Delivered; exercised in the passing browser suite. |
| R3: Image numbers fit on desktop and mobile | Image numbers remain 20px, bold, monospace, and do not overflow their number area or card at 1280px and 390px widths. | The layout test checks computed typography and `scrollWidth <= clientWidth + 1` for both the number and card at both viewport sizes. | Delivered; exercised in the passing browser suite. |
| R4: Help Guide uses the prefixed example | The Photos Reel Sequence Badge entry shows `i086`. | `client/src/components/HelpMenu.tsx` now uses `i086` in the badge and explanatory copy. | Delivered. |
| R5: Workspace script contract matches package.json | The digest assertion reflects the existing package scripts without changing `package.json`. | With the user's explicit authorization, `scripts/workspace-skill-sync.test.mjs` now expects `ad195a24658029c880ef930ebd4697833acba9846a80253b126b922b2bb8acdb`; `package.json` was not changed. | Delivered; the workspace skill contract passed in the final run. |

## Validation

- Required command: `TASK_ID=ff48a531-595b-472a-a67c-c62b778f879b TASK_PLAN_FILE=.local/tasks/ff48a531-595b-472a-a67c-c62b778f879b.md npm run gate:run -- --tier test-heavy`
- Observed result: **PASS**, run `807f870c-c34a-4500-acd2-8f4aedfd0893`, plan revision 2, finished 2026-12-13.
- Browser step: **PASS**, 360 passed and 2 skipped; the browser report includes the Photos Reel layout case. No test failures were reported.
- Earlier full attempt stopped before browser tests when the unchanged collision-smoke step failed; the next complete bound run passed that step and the browser suite. No failure was classified as pre-existing.
- The final handoff document was added after the passing run. It changes documentation only; the tested application, test, and configuration files are unchanged.

## Read-only verification

Separate read-only verification was not selected.
