# Reel IDs catalog suggestion ordering

## Scope and admission

Native task 1269; local execution identity `86facbd1-bf47-44a3-972e-0b8e2e0ccfed`,
sealed revision 3 (revision 2 clarified the already-approved selected-vendor
autofill requirement; revision 3 adopted the updated `test-heavy` workload
fingerprint after Main doubled the tier deadline; neither changed tier or product scope).
Current plan hash: `c114dbc5b5caaeb4f5d827089c0ec6b5d12b85389d30787095c782bd61188597`.
Unified contract `93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525`;
Regression Guard contract `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
The supported provisioner sealed the unchanged approved scope; Agent-first
`gate:guard -- --tier test-heavy` reported ADMITTED before application edits.
The revision-2 guard also reported ADMITTED before adding the missing committed
selection vendor assignment. This is within the original explicit correct-vendor
requirement. Existing numeric-order changes were reassessed unchanged.
Baseline inspection found valid schemaVersion 1 and no records.

Classification: material existing autocomplete behavior change; normal guard.
Retain the shared lookup and introduce only opt-in presentation ordering.
No additional architecture, workload, catalog-data or layout changes.
Separate read-only verification: not selected.

## Requirement-to-delivery map

| Label | Expected outcome / recurrence | Delivered guard in `tests/shared-wire-catalogs.spec.ts` | Evidence / disposition |
| --- | --- | --- | --- |
| R1 | Ascending parsed reel lengths consistently on focus and typing in draft and committed Reel IDs; never interpret gauge digits as lengths | “Reel IDs draft and committed suggestions sort by length on typing and focus without changing selection” checks exact THHN20YL 500/1000/2500/5000 order, narrowed typed prefix, focus reopening, supplemental ties and unknown length in both surfaces. “Reel IDs opt-in ordering precedes limits and preserves default lookup, exact matches and aliases” checks 20-candidate truncation, ties, zero/negative/NaN/infinite/absent lengths and contains fallback. | Both focused browser cases passed; full bound tier recorded separately below. |
| R2 | Preserve selected catalog/vendor/footage, supplemental precedence, aliases, exact matching and non-opt-in behavior | First case selects a non-first highlighted draft suggestion with arrows/Enter and a non-first committed suggestion with mouse; checks all three fields, then selects supplemental metadata on both surfaces. Second case asserts established default lexical results/limit, exact and alias equality, catalog/vendor deduplication and distinct vendors, empty and one-character thresholds. | Both focused browser cases passed; full bound tier recorded separately below. |

The old lexical behavior would fail the exact first dropdown assertion (1000
instead of 500), and sorting only after truncation would fail the expected
LIMITREEL19 through LIMITREEL05 sequence. Selecting from a different backing
order would fail highlighted second-row metadata assertions. Shared-default
sorting would fail the explicit lexical-sequence assertion.

## Validation context

Bound tier: `test-heavy`, current `docs/validation/manifest.json`, including
`browser-tests` through `scripts/run-browser-tests.mjs`.

Supported invocation:

```sh
TASK_ID=86facbd1-bf47-44a3-972e-0b8e2e0ccfed \
TASK_PLAN_FILE=.local/tasks/86facbd1-bf47-44a3-972e-0b8e2e0ccfed.md \
npm run gate:run -- --id 86facbd1-bf47-44a3-972e-0b8e2e0ccfed --tier test-heavy
```

Actual results are retained in the append-only execution history for this
identity, binding the plan revision, workload and tested content target.
This document records planned assertions and their implementation, not a
claim that pending checks passed.

Initial run `92e2f5be-5599-42f3-9443-9cf5ff24c551` was intentionally interrupted
when inspection found committed selection omitted vendor assignment. Its recorded
state is INCOMPLETE, cleanup confirmed; it is not passing validation evidence.
The restarted full tier covers the vendor correction and current delivery.

Guarded diagnostic `1ffed655-4c50-44c3-886d-f77d77dc866f` observed both new
browser cases execute and pass (2 passed, no failed/skipped), with typechecking
and isolated database cleanup. It is diagnostic SUCCEEDED, not full-tier PASS.
Earlier diagnostics exposed fixture scroll settling and the existing formatted
draft footage value; the final fixture waits for the row to settle and expects
the visible thousands separator. No product scroll/format behavior was changed.

The revision-2 full run and revision-3 retry outcomes are distinguished below.
Consult the append-only task history for each terminal state and content target.
The local browser matrix enables Chromium and mobile Chromium; WebKit is CI-only
here, so no local WebKit coverage is claimed. The screenshot confirmed the public
landing page only; authenticated editor evidence comes from the browser tests.

## Earlier full-tier attempt: INCOMPLETE

Full bound-tier run `ebb76289-d1d5-45d2-ba8e-63c3439c7a3a` completed with
**INCOMPLETE**, not PASS. All 18 non-browser steps passed. The browser step
exhausted the remaining tier budget after reaching case 128 of 212
(exit 143, timedOut true). Supervised cleanup was confirmed. Its tested target
before and after remained identical:
`7b56ccd1dafa0a5dd589ea473716c61e06cf7e4dc869ca7eecd11841e650e1bc`,
HEAD `c0a7de09bdbda1d90e72b416a1cfe7eb8c6fcab2`.

Two earlier browser assertions failed and reproduced in supported isolated retries:

| Test | Observed failure | Retry / result |
| --- | --- | --- |
| `tests/mobile-photo-upload.spec.ts` — `converts, uploads, registers once, and clears the durable queue` | uploadAttempts expected 2, received 3 | `68082775-bd72-4c01-9db6-38d078f623e5`, diagnostic FAILED |
| `tests/multi-user-photo-concurrency.spec.ts` — `two collaborators overlap Mobile Flow uploads and preserve shared photo and pin state` | uploadBodies expected length 2, received 3 | `951bb717-096f-4590-a211-20067dcca964`, diagnostic FAILED |

Both retries executed their case, failed, and confirmed cleanup against that same
content target. These tests and the upload implementation were not edited here,
but untouched files are not proof of pre-existing provenance. The baseline is
empty; classification remains **unresolved potential regression**, not ignored.
The photo-pin race case's browser-closed errors occurred at the whole-tier
timeout; it has no completed outcome and is not claimed as a separate product
regression or pass.

The task's new browser cases passed in the focused diagnostic identified above.
That attempt did not reach all browser cases before timing out, and the diagnostic
cannot replace full-tier validation.

## Recovered retry and latest full-tier outcome: FAIL

After Main increased the registered heavy-tier deadline, the first retry was
interrupted by a workspace restart while the browser step was running. Its
cleanup record was missing, so it was preserved as `RUNNING` until the user
authorized a narrowly scoped recovery repair. Recovery now accepts a missing
cleanup row only when the recorded run owner and supervisor share a non-empty
boot ID different from the current system boot ID. The recovered run
`dde2663c-c2ab-4168-88ce-92ddb327666d` is terminal **INCOMPLETE**; its uncommitted
step observations remain uncredited. The gate's own 71-test suite passed,
including same-boot rejection and matching prior-boot recovery coverage.

The fresh full bound-tier run for revision 3,
`c2f9a7ad-07ad-4f3f-afa1-42a91b0f8bb1`, completed without timeout or interruption
but ended **FAIL**, not PASS. All 18 non-browser steps passed. The browser step
completed all 212 cases: 208 passed, 2 skipped, and these 2 failed:

| Test | Result |
| --- | --- |
| `tests/mobile-photo-upload.spec.ts` — `converts, uploads, registers once, and clears the durable queue` | FAILED |
| `tests/multi-user-photo-concurrency.spec.ts` — `two collaborators overlap Mobile Flow uploads and preserve shared photo and pin state` | FAILED |

Both also failed in earlier isolated diagnostics. The baseline catalog is empty;
these failures are **not classified as pre-existing** and are not ignored. They
are outside the catalog-ordering scope, and no upload implementation or test was
changed for this task. The focused Reel IDs browser diagnostic passed both added
cases, but it cannot replace the failing full-tier result.

Implementation and test coverage are preserved. Task 1269 remains blocked on
resolving the full-tier failures; further upload investigation or repair would
exceed the approved catalog-only scope. This handoff records the latest run
afterward; it does not claim that documentation edits were part of that run's
tested content target.

## Latest stable retry: FAIL

After the upload-related merges, a fresh full bound-tier retry
`16608968-1d36-4bfb-a0e3-487d808aa3f8` completed with a stable tested source
(`changed: false`), confirmed cleanup, and terminal **FAIL**. All 18 non-browser
steps passed. The browser suite completed all 212 cases: 208 passed, 2 skipped,
and the same 2 upload tests listed above failed again. The baseline remains
empty, so these failures remain unclassified as pre-existing and are not ignored.
The two added Reel IDs browser cases are among the passing cases; their focused
diagnostic had also passed.

The immediately preceding attempt
`efb1558d-438b-474d-a9ce-9c0d93257fcc` is **INCOMPLETE**, because the host added
port-exposure metadata during that run. It is not counted as a pass or failure
for the tested code. The stable retry supersedes it for current validation
status. No upload source or tests were changed here; additional investigation or
repair remains outside the approved catalog-only scope. This handoff update was
made after the stable run and is not represented as part of its tested target.

## Final bound-tier run after the approved Main sync: PASS

After the user-approved Main sync, the task guard admitted sealed revision 3.
Full bound-tier run `3eae80d3-0ca0-4c0d-9ce7-db6e4a7caa11` completed on
2026-12-01 with terminal **PASS**. All 19 registered steps passed, including the
full `browser-tests` step. The tested source was clean at HEAD
`4b764bde41387a8cf221a3e360ac7b17c943bfa0`, with fingerprint
`d0d6fea7709e5dbe12ac31e49d51d26f4748f7e7aad1db824542860cd487ad34`.

This passing full run supersedes the earlier upload-test failures for current
validation status. No separate upload fix prompt remains. The numeric ordering,
selection/autofill, supplemental catalog and shared-default assertions are
covered by the browser cases listed above.
