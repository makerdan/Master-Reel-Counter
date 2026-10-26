# Multi-reel footage delivery

## Scope and admission

Assigned replacement task 1022; approved existing-behavior/data-integrity repair.
No previous multi-reel implementation or admission was found in the accessible
registry or current sources. Earlier native drafts remain historical; no old
executor or identity is reused.

Local identity: `0b0a76ab-c66b-4f83-b8c9-aa18930def19`, sealed revision 4.
Agent-first `gate:guard -- --tier test-heavy` returned `ADMITTED`.
Unified contract: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
Regression Guard: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
Baseline catalog inspected: schema version 1, no records.
Independent verification: not selected.

## Requirement map and recurrence assessment

| Requirement | Delivered guard | Detecting assertion | Evidence / disposition |
| --- | --- | --- | --- |
| R1 exact total editing | `tests/entry-footage.spec.ts`, repeated dialog saves for 100/101 in feet/meters, explicit total/count and null/zero cases | Actual dialog input displays total, persisted API footage stays exact through unchanged/notes/count edits and explicit replacement/reopen | Implemented; execution result is recorded by the bound run, not inferred from source |
| R2 per-reel linked persistence | `tests/entry-footage.spec.ts`, independent linked partial PATCH test | Entry and pin reads independently assert 100/2=50, 100/4=25, 120/4=30, 101/2=50.5, count one, null and zero | Implemented; independent API requests prevent the UI shrink defect from masking pin inflation |
| R3 reporting parity | `tests/entry-footage.spec.ts` reloads results after each API edit and simulates legacy missing pin length at the read boundary; `tests/export.spec.ts` reads actual downloaded Excel workbook | Final Results and workbook summary contain 101, persisted pin contains 50.5; missing-pin fallback shows 100 not 200 | Implemented; fallback read fixture is mocked, ordinary pair persistence and export are real |

The old edit division fails R1's input and persisted-total assertions. The old
pin synchronization independently fails R2's persisted pin assertions. The old
fallback multiply fails R3's null-pin read fixture. These are executor detection
assessments, not claims that an unsafe production negative control was run.

## Storage and compatibility

`0030_pin_fractional_footage.sql` widens pin footage to double precision without
guessing or rewriting quantities. Entry totals remain integer feet, counts remain
whole reels. Linked entry/pin updates commit in the same transaction, deriving
length from the database-returned row rather than an earlier read. Existing
creation defaults and global conversions remain unchanged. Apply the reviewed
migration through the normal release process before using fractional pin values
against an existing database. No production database change is performed here.

## Validation evidence

Bound command:

```sh
TASK_ID=0b0a76ab-c66b-4f83-b8c9-aa18930def19 \
TASK_PLAN_FILE=.local/tasks/0b0a76ab-c66b-4f83-b8c9-aa18930def19.md \
npm run gate:run -- --tier test-heavy
```

The canonical manifest's full heavy workload is required. Its browser runner
uses an isolated database and authenticated Admin fixtures. Run outcomes,
tested content fingerprints, skipped steps and diagnostics belong to this
identity's revision-bound run records in `docs/validation/unified-registry.json`;
consult those records for actual outcomes. This document is prepared before
dispatch and does not predeclare a PASS. No skipped or blocked check counts as
acceptance. Host restart/restore acceptance remains unverified and unrelated to
the observed local admission.

### Observed run and remaining work

Run `1843967b-8d38-45b1-8759-903bd9e49caa` ended **FAIL**.
Startup smoke, startup boundary tests, dependency audit and schema-file checks
passed. `release-schema-contract` failed in
`scripts/__tests__/release-schema-preflight.test.mjs`:
`release-critical migration SQL executes against an isolated PostgreSQL target`.
The assertion that the previous candidate differs only by the folder snapshot
column no longer holds after widening pin footage. This is a task-caused
compatibility-test gap, not an ignored pre-existing failure. The reviewed
candidate transition and historical metadata fixtures need an explicit update
that preserves the legacy schema pin, plus migration execution assertions.
No browser, workbook or signed-in UI execution is claimed; later workload steps
were not reached. No isolated retry has yet been run.

Independent environment blocker: both imported images
`attached_assets/Master_Reel_Counter_-_i001_1776638810670.png` and
`attached_assets/Master_Reel_Counter_-_i001_1776633528982.png` are absent.
Neither is tracked by Git and no same-named copy was found in this checkout.
Existing standard/standard-plus workflow logs report build ENOENT errors for
these imports; they are not changes made by this task. The public favicon exists,
but substituting it for the original images requires a presentation decision.
The preview workflow initially reported ready after restart, but the screenshot
attempt failed with connection refused; rendered UI is unverified.

Task disposition: **INCOMPLETE**, with an asset prerequisite blocking eventual
browser acceptance. Do not mark complete or publish. Resume by resolving the
asset prerequisite, finishing schema-transition compatibility and remaining
unit-switch/catalog edit coverage, then rerun the bound heavy workload.

### Resumption

The owner approved the existing favicon substitution; both missing image imports
now use `/favicon.png`. Revision 2 was amended and admitted before resumption.
The schema compatibility fixture now reconstructs historical integer pin footage,
preserving the independent legacy pin. The isolated PostgreSQL candidate produced
`ae2154a79884211cc472bcab3ce0b754c5bc3c9a0a53b42cabd062d1f29fbf73`
through the application's canonical fingerprint function. The candidate pin is
updated to that measured value; the legacy pin is unchanged. The migration test
also executes the widening migration on an integer-column fixture and compares
the resulting complete schema. Unit-switch repetition coverage is added.
Catalog edits now format the combined base-foot total once in meters.
The latest bound-run records govern final outcomes; preceding failures remain
historical evidence, not a PASS.

The second full run passed all 18 non-browser steps. Browser results were
80 passed, 5 failed, 2 skipped; its overall state was INCOMPLETE because the
tracked preview port configuration changed during execution. Three failed cases
were linked-fixture setup errors (missing Idempotency-Key), now corrected.
The guarded entry-footage diagnostic then passed 9/10 cases, including all
lossless edit and real partial-PATCH persistence cases. Its remaining fallback
mock used route.fetch without a reliably refreshed authenticated session; the
mock now uses an authenticated API fixture read, validates the array and only
overrides the missing per-reel length. No application-auth bypass was introduced.
The other full-run browser failures were preview bootstrap and offline public
cache tests; no pre-existing classification or waiver is claimed.
The public landing screenshot now renders successfully with the approved
favicon. Signed-in validation is supplied by the browser tests, not that image.

Run `deb8f326-3594-4d2a-a7c7-c47cd33c9112` preserved its source fingerprint
and passed all 18 non-browser steps and all footage-specific browser cases,
including workbook content: 83 browser tests passed, 2 failed, 2 skipped.
The remaining failures were the same preview-bootstrap and offline-cache
browser-error assertions. Inspection showed isolated port 5123 still inherited
the preview domain's HMR routing. A guarded bootstrap diagnostic with
`env -u REPLIT_DEV_DOMAIN` passed without altering application code or assertions.
This is diagnostic evidence only, not proof of pre-existing provenance.
The final full-tier invocation uses that command-local environment isolation:
`env -u REPLIT_DEV_DOMAIN TASK_ID=0b0a76ab-c66b-4f83-b8c9-aa18930def19 TASK_PLAN_FILE=.local/tasks/0b0a76ab-c66b-4f83-b8c9-aa18930def19.md PORT=5123 npm run gate:run -- --tier test-heavy`.
It does not modify project settings or credentials. Read its complete outcome
and tested revision from the append-only registry; this document does not
predeclare a passing result.

The isolated full run `edc2527d-e7ac-4d28-8a50-925a21f48ec2` passed every
step, including **85 browser cases passed, 2 skipped**. All R1/R2/R3 cases
executed and passed. It is nevertheless **INCOMPLETE**, not PASS: automatic
preview configuration changed `.replit` during the run. Both preview services
were stopped before the final stable-source rerun. No application assertion,
test budget or gate policy was weakened. The registry's next bound-tier record
provides the final outcome and before/after source fingerprints.

### Final observed disposition: blocked, not complete

Stable-source runs `0d2adc8a-7df3-480c-99f7-46cbd95c0bff` and
`e7cafc94-1f83-48d9-8adc-3606bc4232eb` both ended **FAIL**.
All 18 non-browser steps passed. Browser results in each were **84 passed,
1 failed, 2 skipped**; every new footage, linked-pin and workbook case passed.
The sole failure was
`tests/clerk-sign-in-navigation.spec.ts:53`:
`signed-out Settings entry returns to protected Settings after form sign-in`,
timing out in `page.waitForFunction` after 30000 ms while waiting for the
Clerk session. No baseline waiver, skip or pre-existing provenance is claimed.
The final run tested HEAD `e62bb9b6f7847ae9f7f3716edcbe11546b9b30a6`
with unchanged before/after source fingerprint
`3ddac864d46fa9f89710d3cccdfdb4fddf86a5d3fd1f90d0a8419e10c0fe9fcb`.
This disposition was appended after testing and is not part of that fingerprint.
The initial all-checks-passing run remains INCOMPLETE, not an accepted PASS.

Implementation and R1/R2/R3 detecting cases are delivered, but the required
heavy-tier acceptance is unresolved. Further retries stopped after the repeated
sign-in failure. Next step requires scoped investigation of that sign-in
validation failure, which lies outside this assignment's footage repair.
No production records or authentication implementation were changed.

### Owner-authorized final acceptance amendment

The owner subsequently authorized investigation and explicitly stated:
“Also, I authorize a validation tier change to test-standard for this task only.”
Supported `gate:amend` and `gate:guard` admitted revision 3, changing the binding
from `test-heavy` to `test-standard`. Global tier definitions and historical
outcomes are unchanged. This supersedes the preceding heavy-tier acceptance
blocker for this task; it does not convert any failed heavy run into PASS.

Coverage reassessment: no application or test source changed after the recorded
passing R1/R2/R3 browser cases. Those cases supply the actual UI, API persistence,
linked-pin and workbook evidence. Standard supplies final type checking, storage
lint, port-reference lint, storage-lint tests, unit tests, Clerk release/schema
contracts, Vite HMR tests and manifest parity, with a 300000 ms bound.
Standard does **not** run the browser suite and cannot establish sign-in recovery.

Read-only sign-in investigation confirmed the final browser JSON report fails
at `tests/clerk-sign-in-navigation.spec.ts:71`, waiting for an active Clerk
session after form submission, before either the redirect or protected API
assertions. The separate unsafe-return-path test using programmatic sign-in
passed. Replit reports this as a managed Clerk installation; no provider setting,
credentials or authentication implementation was changed.
The helper allows 12 seconds for a verification challenge, then moves on to
session waiting; a later challenge is a candidate explanation, **not a verified
root cause**. The only failure attachment is source/error context: local retries
are zero while traces are configured only on first retry, so the failed attempt
has no trace, provider response or rendered challenge evidence. Further diagnosis
would require a separately authorized browser workload with retained diagnostics.
The user authorized investigation, not an unverified authentication repair.

Final invocation:
`TASK_ID=0b0a76ab-c66b-4f83-b8c9-aa18930def19 TASK_PLAN_FILE=.local/tasks/0b0a76ab-c66b-4f83-b8c9-aa18930def19.md npm run gate:run -- --tier test-standard`.
The revision-3 bound-tier record in the registry is the authoritative final
result, including tested source fingerprints; no result is predeclared here.

### Completion feedback correction

Revision 3 standard run `4b107d65-bc13-4b8a-94ec-48c5d3236cce` passed.
Completion review then identified a second UI surface: committed Photos pin
edits still converted an unchanged per-reel display back to a total.
Revision 4 was amended and admitted under the owner's task-only standard tier.
The Photos editor now omits footage from entry PATCH unless the user explicitly
edits per-reel footage or selects a catalog length. Count-only edits retain the
persisted total; their displayed per-reel length is recalculated from that exact
total. Explicit edits carry base feet, preserving catalog precision and null/zero.
Labels describe per-reel input and count-only semantics.

A scheduled unit test exercises the production serialization helper for unchanged
100/101/null/zero totals, count-only updates, fractional lengths and explicit
clearing/zero. A real Photos browser case was added for repeated metadata-only
meter saves of 101 feet/count 2, followed by count-only editing and persisted
entry/pin/Final Results assertions. **That new browser case is not executed by
test-standard**, and is not claimed passing. Historical browser results apply
to the previously tested surfaces, not this new Photos case. The next revision-4
standard registry record provides the post-correction result.
