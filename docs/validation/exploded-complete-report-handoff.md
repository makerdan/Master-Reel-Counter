# Complete exploded PDF reports — delivery handoff

## Scope, admission and evidence

Approved scope: complete inventory reports in the existing exploded PDF job and
download flow, with the normal report's opening metadata, navigation, calculations
and closing sections. Existing-behavior/data-integrity changes with cosmetic marker
and theme changes. No client, Excel, stored-data, export-limit, transport, production
or Mockup Sandbox changes. Separate read-only verification was not selected.

- Local identity: `2b709cef-6f94-4f34-9f3a-59e1ef7f1691`, sealed revision **1**.
- Sealed plan hash: `f8a42234aa4783299765db80a780c71c5f6f63845e72943659fbfe6646b9935e`.
- Unified contract: `adf23227add37a8fe513f7907baacfbe63cc9c5cf1eb1bed1b6aaa27401657b5`.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Pre-implementation `gate:guard -- --tier test-standard`: **ADMITTED**.
- Bound tier: **test-standard**, unchanged `docs/validation/manifest.json`.
  Its `unit-tests` step registers `server/__tests__/pdf-photo-cases.ts` through
  `server/__tests__/routes.test.ts`; typechecking/storage/release/HMR checks remain.
- Supported command:
  `TASK_ID=2b709cef-6f94-4f34-9f3a-59e1ef7f1691 TASK_PLAN_FILE=.local/tasks/2b709cef-6f94-4f34-9f3a-59e1ef7f1691.md npm run gate:run -- --tier test-standard`.
- Baselines: none ignored or owned. The catalog's sole mobile settings-restoration
  intermittent watch is non-ignored and does not exempt failures in this scope.
- Permanent revision/run/target observations are append-only under
  `docs/validation/unified-registry-v2/tasks/2b/2b709cef-6f94-4f34-9f3a-59e1ef7f1691/`.
  These records, including their referenced evidence objects and tested file hash,
  are the authoritative final run outcome for the delivered target.

## Implementation boundaries

The two routes call the same private report generator, not each other's HTTP
handlers. There is one inventory/decryption/unit/flag/timing/summary/audit calculation
path, one PDF output and the existing admission/access/cancellation/streaming/job
lifecycle. The ordinary photo stage remains unchanged. Its shared inventory cell
formatter supplies the exploded continuation table, avoiding a second interpretation
of footage, corruption sentinels or units.

`explodedReportSections.ts` owns only photo grouping and associated active-entry
placement. A global rendered-entry set avoids duplicates across repeated parents
and cross-location links; child pins use their own labels. Manual and photo-without-pin
entries remain included. Legacy rootless photo metadata is promoted rather than
silently omitted. Image loading retains one parent and at most three details.

`pdfInventoryTable.ts` measures and splits oversized cells, repeats column headers,
and emits each inventory field once across continuation fragments. The shared normal
closing sections follow once. `pdfReportTheme.ts` supplies shared theme roles.
Exploded evidence and flagged-image markers are unfilled orange rectangles with
regular orange text; ordinary markers are unchanged.

`pdfReportPageLabels.ts` attaches a small deferred content reference to each page.
The final page count is written into these footer streams without `bufferPages`,
retaining only small references rather than pages or photo buffers. Progress counts
all cover/contents/photo/table/flagged/summary/audit pages and settles at the exact
emitted page count. Original exploded filenames are preserved.

Flag eligibility intentionally remains the normal storage contract:
`getSessionFlaggedPins` returns uncommitted flagged pins. The parity fixture covers
those synthetic flagged items and a stale flag on a committed pin; it does not
silently change which records the normal report considers active.

## Requirement-to-delivery map

All cases below live in `server/__tests__/pdf-photo-cases.ts` and exercise real
route generation/downloads with isolated database fixtures and synthetic photos.

| Requirement | Actual delivered assertions | Evidence / disposition |
|---|---|---|
| R1 — empty parents, marker style and geometry | Both quality pin cases inspect unfilled orange `re` strokes, Helvetica regular orange text, stored/leading-zero labels, parent/child rotations 0/90/180/270, unrelated local labels and missing references; one continuous solid cubic connector per child; both removed messages absent. Negative controls remove markers/text, fill rectangles, use bold labels, change origins, segment/dash/remove connectors. Stored pins remain unchanged. | Focused raw executed-case evidence passed; full-tier result recorded under the bound identity. |
| R2 — complete inventory and ordinary parity | Both quality parity cases seed parent/child, multi-reel, manual, unpinned, flagged and committed-stale-flag inventory; assert ordered six-column headings, local child pin/row position and exact pre-summary row counts. Normal/exploded Summary Totals and Audit Trail text are equal, including completed timing, encoding, corrupt fields and alternate units. Cover metadata/counts/company/logo and contents labels/counts/order also match. Omitted manual rows and counted flagged footage change asserted evidence. | Same-session normal control uses real normal PDF output. No separate calculation oracle is substituted. |
| R3 — pagination, progress and ordinary compatibility | Four-detail pin cases assert repeated parent images but a single associated inventory row. Long-table fixture has 72 inventory-only locations and a 1,400-word note: every row and note word appears exactly once, headers continue, text remains above footers, every page has its final label and terminal progress equals parsed pages. Normal quality/photo/caption/capacity/cancellation cases remain in the workload. | Deferred footer streams are decoded together with page content by the PDF evidence parser. |
| R4 — opening metadata, real contents links and theme | Cover and TOC precede photos; 74-section contents span multiple pages. Resolve indirect GoTo action objects and named destination arrays; every generated inventory-only link lands on its matching table page. Both ordinary parity cases compare contents text. Assert normal orange/gray/warm/blue/white operators and absence of the old exploded teal/green/gold palette. | Representative synthetic photo page was rendered and visually inspected. No signed-in UI behavior changed. |

## Observed validation history and remaining limits

The first complete bound run `bf3e6cfc-65e1-4274-90f4-a81f3e025281` failed:
typechecking and initial checks passed, with five failures in the expanded PDF
tests. It exposed the changed exploded filename and test assumptions about
indirect GoTo actions, additional orange report rules and ordinary flag eligibility.
The filename regression and assertions were corrected; no failure was ignored.

Focused diagnostic `f5400c40-9094-49d4-99b3-20ebefb02d2c` reported six executed,
passing exploded cases in its raw structured evidence. Its accepted diagnostic
outcome is **EVIDENCE_UNAVAILABLE**, because the registered entry file imports
the declaring case module. It is not a tier PASS and is not used as completion
evidence. Subsequent whole-route diagnostic
`4924ba4c-7e6c-4c6f-8fad-2c50897e535f` likewise has no accepted aggregate result,
but records no failed route cases. The intervening full run
`996719f9-7a31-4f8b-b38e-43d05034d900` had one unit failure whose case was absent
from its retained tail; it remains an unclassified failed attempt, not an ignored
baseline. Final strengthened assertions, including cross-location linked-entry
navigation to the actual inventory row rather than an empty page, are covered by
the subsequent full bound run recorded under the identity above.

Full run `4051f9a6-1121-4299-a7b3-af1a3f57f104` again reported exactly one unit
failure (481 passed, two skipped). Its tail omitted the failure identity too.
Every registered unit file was then exercised separately through supported
diagnostics: no executed case failed. The route and AI-safety entry modules have
import-attribution limitations, so their raw results are not accepted tier
results. All other per-file diagnostics reported `SUCCEEDED`. This is not evidence
of pre-existing provenance and no intermittent exception/watch was invented.
The final full attempt pauses the unrelated preview service, then restores it;
the tier command and workload are unchanged. If that attempt fails, this task
remains incomplete: isolated passes cannot replace the bound-tier result.

A direct request for a `typecheck` diagnostic step was rejected before execution
because that diagnostic interface permits registered test steps only. Typechecking
then ran successfully in the actual complete tier; no bypass or gate change was made.

This document was finalized before final validation to keep the tested target
stable. Use the latest complete bound-tier event and its target fingerprint for
the final result, not these earlier diagnostics. Failed runs remain in history.
No production/live-data validation or independent verifier is claimed.
