# Borderline child pin vision confirmation

## Scope and governing revision

Assigned task 1694; local admission `e31a9c3b-58f2-4227-ae82-597c274a8c9b`,
revision 1. The sealed plan and selected full-contract identities are retained in
the partitioned validation registry. `gate:guard --tier test-standard` admitted
the revision before further implementation. Initial provider edits preceded
admission; they were preserved, assessed against the approved scope, and included
in subsequent validation, not retrospectively described as admitted edits.

Classification: existing matching behavior and reliability. Retain the existing
matcher, model registry, crop pipeline, request rate limiter and scan resource
slot. Add only a request-scoped comparison adapter, not another service or queue.
This follows the project's Unified Light guidance.

## Route and provider contract

- Both authenticated, editor-authorized scanner routes supply the optional hook
  only through the existing enabled auto-link flow, after successful OCR storage.
- The manual `/auto-link-pins` endpoint remains deterministic.
- One callback instance serves an entire scan request, including every child
  photo in a session scan. At most four comparisons may start within its
  20-second comparison window. Crop preparation counts against this window;
  after preparation, expired budgets prevent inference. Preparation retains its
  existing bounded reads, image/pixel/byte limits and native decode deadlines.
- Provider comparison calls contain exactly two server-generated JPEG crops,
  child first and parent second. Positions, sticker reading geometry, photo
  membership and direct parent relationship come from stored records. The
  existing authorization and crop preparation boundaries apply.
- Legacy pins use a 0.15 crop fraction; sticker pins use their calibrated reading
  rectangles with existing EXIF/manual rotation handling. No full photo is sent.
- The persisted Scan model must satisfy the static registry's existing
  `vision-json` and label/session scan permission checks. No model IDs or
  capabilities are added. Existing registry evidence documents the exact
  Chat Completions endpoint and image input (verified 2026-12-09 for the current
  default, Claude-Sonnet-4.6).
- Each comparison allows at most 128 output tokens and eight seconds, capped by
  the remaining request window. SDK and application retries are disabled.
  Existing provider-wide backpressure and bounded response handling apply.
- Output is a strict finite numeric `matchScore` in [0, 1]. Model instructions
  require specific reel identity, reject conflicting identifiers and treat
  generic similarity/unreadable labels as insufficient evidence.
- The existing 65/35 score blend, 0.80 threshold and 0.15 minimum margin remain.
  A close race updates only when its entire comparison set succeeds.
- Missing crops, configuration/provider errors, rate limits, malformed scores
  and timeouts preserve deterministic matching. Provider/crop errors disable
  further optional work in that request. The approved degraded contract is
  deterministic scoring, not another AI provider or paid retry.
- Existing server-only Poe credentials and metadata-only usage recording remain;
  no crop/text persistence, additional credential, remote URL or live paid probe
  is introduced. Replit AI chatbot fallback is unchanged and unrelated.

## Requirement-to-delivery map

| Label | Scenario | Delivered guard |
| --- | --- | --- |
| R1 | A custom partial label needs confirmation | `auto-link-child-pins.test.ts`: bounded adapter boosts a borderline match using ordered crops and persisted model; asserts matched result and no inference for a strong match. |
| R2 | Mismatches or visually equal rivals must not link | Same suite: mismatch and tie cases assert skipped outcomes; strong disagreement resolves a two-parent race only with a sufficient margin. |
| R3 | Provider failure must not choose an unconfirmed rival | Same suite: incomplete close-race comparisons return the exact deterministic decision for null and thrown results. |
| R4 | Resource/error paths must remain optional and bounded | Same suite: call cap, expired window, missing crop, unknown model, provider failure and abort/late-result cases assert no extra calls or changed results. |
| R5 | Untrusted model/response must not bypass provider bounds | `poe-provider.test.ts`: unknown/incompatible models, image count, token/timeout bounds reject before transport; scores are validated; 429 is not retried and timeout aborts. |
| R6 | Real scanner wiring must use the hook without losing OCR | `auto-link-child-pins.test.ts`: both registered scanner routes use generated image fixtures, assert persisted parent links on confirmation and persisted scan text on provider failure. |

These assertions detect removal of the production wiring, replacement of scores
without validation, partial-race mutation, unbounded comparison loops, and loss of
the optional fallback. Test providers and image fixtures avoid paid inference.
The API suite uses the existing disposable-schema helper. Its first focused run
passed all 11 matcher/adapter cases but its four API cases failed because the
development database lacks the already-reviewed `auto_link_child_pins` column.
The suite now creates current-schema test tables and removes only its owned
schema; it does not migrate or modify development application tables.

## Validation

Bound workload: `test-standard`, from `docs/validation/manifest.json`.
`unit-tests` includes both owning suites and scanner route coverage; `typecheck`
covers server and test contracts. All remaining registered standard steps remain
required. Focused diagnostics use `gate:run --tier test-standard --step unit-tests
--file <owning suite>` with the admitted task context; diagnostics do not replace
the complete bound run.

Execution results are retained in the task's validation history and will be
reported on completion. No separate read-only verification was selected.

## Observed validation results

- `auto-link-child-pins.test.ts` (focused diagnostic `7ea1f426-5c26-4d7f-936a-392622c5e718`): 15/15 passed.
- `poe-provider.test.ts` (focused diagnostic `6bc76776-7f73-48f4-aa43-a83754d51f7e`): 17/17 passed.
- Full bound `test-standard` run `5d0750e5-bb64-4836-b7e7-ef73596c1b6a`:
  - `typecheck`: PASS
  - `storage-lint`: PASS
  - `port-reference-scan`: PASS
  - `storage-lint-contract`: PASS (16/16)
  - `unit-tests`: 733/735 passed; 2 unrelated failures in `server/__tests__/pdf-photo-cases.ts` (`exploded PDF: standard/full preserves all photo pins, local references, rotation and solid orange paths`, line 138 `P0001 marker must be centered on its displayed photo`). Neither PDF generation nor `pdf-photo-cases.ts` was touched by this task's diff.
- Remaining `test-standard` steps verified directly after `unit-tests`: `clerk-release-contract` PASS, `vite-hmr-tests` PASS, `validation-contracts` PASS (35/35), `manifest-parity` PASS, and `gate:merge-guard` READY.
