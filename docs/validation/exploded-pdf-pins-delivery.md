# Exploded PDF pins — requirement-to-delivery handoff

## Scope and admission

Assigned task 1360 repairs exploded export assembly/rendering only. Existing
photo loading, capacity limits, grouping, ordinary PDF and Excel paths remain
unchanged. No stored photos/pins, schema, uploads or production changes.
The owner subsequently approved retaining the automatic two-import reorder in
the Sandbox's generated component map; it changes neither design nor behavior.
Retain the existing architecture; no new relationship or storage system is needed.

Execution identity: `ca961e86-5d30-4aef-a874-bcc35a65a661`, revision **2**.
Sealed plan hash:
`f174e68b3b2369f43361318a9d972e2e1e533281d456c61e3e3b551955d21c42`.
Agent preflight returned **ADMITTED** before implementation. The first draft
submission was rejected because two-character assertion IDs failed the existing
minimum declaration length; complete requirement names corrected that input
before provisioning. No gate machinery was changed. After the owner selected
"Include generated reorder (recommended)", the supported amendment route sealed
revision 2 with that narrow scope addition and the same adequate bound tier.
No validation run remained active during amendment.

Governing Failure Gate package:
`adf23227add37a8fe513f7907baacfbe63cc9c5cf1eb1bed1b6aaa27401657b5`.
Regression Guard package:
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
Normal material bug-fix declaration; no deferrals or exceptions.
Baseline catalog schemaVersion 1 contained no records at admission.
Separate independent/read-only verification: **not selected**.

## Delivered source snapshot

SHA-256 digests identify the implementation independently of a subsequent merge:

| File | SHA-256 |
|---|---|
| `server/lib/explodedPhotoPdf.ts` | `04a616599bb17e229f444c9af7b8229a07a76198ed2cbde192a04183f5bacef0` |
| `server/routes.ts` | `c19fa2caa3a3d6fc244f8183c76523404865012b2a4004d07f6af1186c872c03` |
| `server/__tests__/pdf-photo-cases.ts` | `0e01cb6c12c566a2ac357bcff6bb1855a09545bbaa0614ffb0d600756da88002` |
| `artifacts/mockup-sandbox/src/.generated/mockup-components.ts` (approved generated-only reorder) | `5c1a9e02490d1058bb2d3ab508fcff30261f40539298a4c292cb66a10661608f` |

## Requirement map

The delivered cases are `exploded PDF: standard preserves all photo pins, local
references, rotation and solid orange paths` and the equivalent `full` case,
registered through `server/__tests__/routes.test.ts` in `test:unit`.

| Requirement | Actual delivery and detecting assertions | Disposition |
|---|---|---|
| R1: all saved numbered pins | Route supplies each photo's pins. Renderer draws every labeled parent pin independently of details, and each detail's own pins. Generated-document assertions locate P0001 and unreferenced P007 on both parent pages, P002/P0001/P099 on a standalone parent, and P0001d2/P008d/P0001d3 on their detail images. Seven-point bold text is measured against its marker; the marker grows to contain the label. | Delivered in both quality cases. |
| R2: own-parent references | Existing route resolves exact saved labels within that parent only; renderer now consumes that same resolved object for the caption state and connector origin. Fixtures include a repeated P0001 label on a different parent and P099 existing only on the wrong parent. Assertions require PARENT PIN P0001, P099 NOT FOUND, PIN REF UNAVAILABLE, matched origins, explicit fallback origins and unchanged stored parent pins. No numeric coercion or guessed references. | Delivered; missing references retain grouping without inventing links. |
| R3: displayed-image alignment | Image loader still rotates pixels once. PhotoMode stores pins inside its unrotated image container; renderer transforms pin coordinates once for the saved quarter-turn and maps into the already oriented fitted rectangle. Tests derive image rectangles from actual PDF image drawing transforms, circle centers from filled paths, and text centers separately. Parent 90°, detail 180°, detail 270°, and unrotated detail/standalone cover portrait/landscape fitting and continuation pages. | Delivered. Automated geometry is not a visual/pixel inspection claim. |
| R4: solid orange connectors | Existing cubic controls/routing retained; one move-to/cubic/stroke replaces short separated segments, explicitly undashed with #ea580c. Generated stream parser tracks saved stroke/dash state. Assertions require exactly four orange strokes, one continuous cubic each, correct parent-pin/fallback origin, and exact card endpoint. | Delivered; fixture controls reject missing markers/text, wrong origins, broken cubic paths, dashed paths and missing orange strokes. |

## Observed execution and result retrieval

Only `test-standard` is bound. The workload remains the current
`docs/validation/manifest.json` definition, including typechecks, storage checks,
port scan, registered unit cases, Clerk release contracts, Vite HMR and parity.

```sh
TASK_ID=ca961e86-5d30-4aef-a874-bcc35a65a661 \
TASK_PLAN_FILE=.local/tasks/ca961e86-5d30-4aef-a874-bcc35a65a661.md \
npm run gate:guard -- --tier test-standard
# Then, using the same environment:
npm run gate:run -- --tier test-standard
```

Actual append-only run results, tested target hash, full-tier versus diagnostic
purpose, cleanup and each step's exit status are retained with this delivery in
[the task's portable event history](unified-registry-v2/tasks/ca/ca961e86-5d30-4aef-a874-bcc35a65a661/manifest.json).
Follow its ordered event references and content-addressed state objects to the
latest **full-tier** result for revision 2. That result, not the planned assertions
or this document's presence, is the authority for PASS/FAIL/INCOMPLETE. Local
diagnostic logs live under `.local/failure-gate-unified/`; the portable records
preserve their outcomes even when local files are unavailable.

Initial focused diagnostics failed on a test expectation that rounded normalized
PDF stroke colors, whereas PDFKit emits full-precision components. Corrected the
test to compare the actual #ea580c component values without changing the product
color. The imported-case retry reporter also omitted assertion details, so the
suite retains fixture-only error diagnostics in `.local/pdf-test-evidence/`.
These failed diagnostics are not ignored baselines or required-tier passes.
Successful filtered runs likewise cannot substitute for the full bound tier.

The revision-1 full-tier run `03a4c8c3-1090-4460-adc5-0d0748310147`
passed all eight steps: typecheck, storage-lint, port-reference-scan,
storage-lint-contract, unit-tests (465 passing, zero failures, one skipped),
clerk-release-contract, vite-hmr-tests and manifest-parity. Its overall state
remained **INCOMPLETE**, because the existing dependency tooling build test
regenerated the Sandbox import map in a different order. This is not a test
failure or ignored baseline. Revision 2 retains that explicitly approved,
nonfunctional generated result before rerunning the same full bound workload.

No generated report was visually inspected; generated-PDF text, image transforms,
circle geometry and stroke operations are the delivered evidence. No deployment
or production writes were performed.
