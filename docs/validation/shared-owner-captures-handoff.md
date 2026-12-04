# Shared-owner concurrent capture coverage

## Context

- Original scope: task 1342, pure additional browser coverage.
- Current approved scope also includes diagnosing and fixing the four dashboard
  failures below, under the owner's “Approve scoped dashboard fixes” response.
- Admitted local plan: `107127b4-64bc-439c-a335-bac61411b718`, revision 3,
  plan SHA-256 `c774d838ce1b87770192de3ca0a5b5d67a77331b40735a7e2803a78131bb7f01`.
- Revision 1 (`36543531a5d74e9fdaf2e91928bf4b538145cb3683f21b57fcd767168dabd7c0`)
  remains historical evidence for the original capture-only run.
- Unified package: `adf23227add37a8fe513f7907baacfbe63cc9c5cf1eb1bed1b6aaa27401657b5`.
- Regression Guard: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`;
  current form is normal/material for the supporting session-contract repair;
  the original capture guard remains test-only.
- Pre-implementation and post-amendment `gate:guard -- --tier test-heavy`: ADMITTED.
- No ignored baselines. The settings-restore timeout catalog entry is a non-ignored
  intermittent watch in another case; it is not waived.
- Separate read-only verification: not selected.

## Requirement map

| Label | Expected outcome | Delivered guard | Evidence / disposition |
| --- | --- | --- | --- |
| R1 | Two live same-owner tabs retain both captures | `tests/mobile-photo-upload.spec.ts`, “keeps two captures from live same-account tabs distinct through registration”: both real image preparations reach a release barrier; offline committed-enqueue barrier requires both pages to see the same two distinct IDs, registration keys and byte digests | Passed in the original full heavy run, Chromium |
| R2 | Each capture retains its own bytes and location | Existing real-request trace requires one successful byte write and one registration per capture; new assertions correlate source filename, key, uploaded path, API ID, aisle, section, notes and dimensions; protected image read must hash to the queued digest | Passed; two successful uploads and registrations, with one observed 503 followed by the existing durable wait/retry |
| R3 | Both live pages converge on an empty shared queue | Shared network release holds all upload attempts without serializing them; both pages must remain live, see both records before release, then observe zero records and hidden queue status | Passed; final snapshots from both pages contained zero captures |
| R4 | Dashboard completion, reopen and saved photo decisions persist | Four existing cases in `tests/dashboard-actions.spec.ts` now require a successful real PATCH, persisted API status and completion timestamp, rendered status, completed dropdown teardown, and saved pin-link metadata | Covered by current revision's browser workload; see tracked run history for final outcomes |
| R5 | Legitimate browser version tokens succeed without allowing competing stale edits | `server/__tests__/routes.test.ts`, “session edits accept browser timestamp precision and reject competing stale versions”: real isolated PostgreSQL tables execute the production storage method with microseconds, a future timestamp and simultaneous edits | Negative-control selection failed before the fix; current revision's unfiltered unit workload is authoritative because imported cases prevent complete filtered attribution |

## Validation

Bound command:

```sh
TASK_ID=107127b4-64bc-439c-a335-bac61411b718 \
TASK_PLAN_FILE=.local/tasks/107127b4-64bc-439c-a335-bac61411b718.md \
npm run gate:run -- --tier test-heavy
```

The unchanged `docs/validation/manifest.json` heavy tier includes real browser
validation with an isolated test database and existing authenticated fixtures.
## Historical results before the approved repair — 2026-12-04

- Full bound-tier run `b764e12c-1c04-4784-990c-1ce2c749c3b7`: **FAIL**,
  all 19 steps reached, cleanup confirmed, 1,708,018 ms.
- All 18 non-browser steps passed. Browser results: **259 passed, 4 failed,
  2 skipped**, no flaky cases. The new two-tab case passed.
- Tested HEAD: `d3b1227e887211ead0e3d965b2bc4a35cd854c88`;
  before/after source fingerprint:
  `5f8196bf0a643cc98932995818c0d0aed55265380008d2851ae433fbdd3c0d37`.
- Supported isolated retry `a303c95c-53c9-4ade-989c-d1ea6627c2e2`:
  **FAIL**, all four selected dashboard cases executed and failed again,
  cleanup confirmed. This diagnostic does not replace the full tier.
- Gate evidence is retained in the tracked history under
  `docs/validation/unified-registry-v2/tasks/10/107127b4-64bc-439c-a335-bac61411b718/`.
  Local detailed logs and diagnostic case evidence are under
  `.local/failure-gate-unified/runs/` using the run IDs above.
- Only runtime test-code change: the added case and its built-in hash import in
  `tests/mobile-photo-upload.spec.ts`. No product or workload changes.
- Public preview started successfully and rendered its landing page. Authenticated
  behavior was exercised by the real browser suite, not the unsigned preview.

### Dashboard failures that prompted the approved expansion

All are in unchanged `tests/dashboard-actions.spec.ts`:

1. `individual completion honors a saved unassigned photo decision after reload and reopen`
   — status expected `completed`, observed `active`.
2. `sessions without unresolved detail photos complete without a review prompt`
   — status expected `completed`, observed `active`.
3. `completion remains possible while a linked photo is still unresolved`
   — status expected `completed`, observed `active`.
4. `completion review opens the existing editor to assign a detail photo pin`
   — expected text `Pin P035`, observed `Detail of P035`.

These failures occurred before the new capture case ran and reproduced under the
supported isolated selector. None were waived or added as ignored baselines.

## Approved repair and regression evidence

The owner approved exactly these dashboard repairs before admission was amended.
Response assertions in diagnostic `2826dee4-38fd-4b94-9f2c-4b286310b3cd`
confirmed all four status paths returned `409 SESSION_VERSION_CONFLICT`.
PostgreSQL's default timestamp retained microseconds while the browser's Date/JSON
token retained only milliseconds. Exact database equality rejected a valid token.

`DatabaseStorage.updateSessionIfUnchanged` now compares the exposed millisecond
token inside the atomic UPDATE. Its new timestamp is the greater of the current
clock and the prior exposed timestamp plus one millisecond, so even simultaneous
edits or a clock behind the stored timestamp cannot reuse one token twice. No
authorization checks were removed, no automatic conflict retries were added,
and no schema migration or upload policy change was needed.

The real PostgreSQL guard includes a microsecond fixture, stale-token rejection,
exactly one winner from two competing edits, strictly advancing tokens and an
unrelated-row invariant. Negative control
`ccbd8399-6c29-409c-87b9-d299a17895f2` executed the new case and failed before the
storage fix; its filtered aggregate attribution was unavailable because the
entry file imports other case files. This is not a passing validation claim.

Diagnostic `f8d04412-71ee-4ce0-a3ee-771a4ab3ceb0` then passed three dashboard
cases. The remaining case reached a successful completion and reopen but clicked
the menu again before its closing transition finished. The shared assertion now
waits for menu teardown and `aria-expanded=false` before the next action. The
fourth case retains the existing “Detail of P035” UI wording and asserts the
saved parent-photo ID and linked pin, rather than changing product copy.

## Current validation disposition

After the repair and settled-menu assertion, diagnostic
`b6db1618-b00a-4c24-8740-d2f8b98034bb` executed all four dashboard cases:
**4 passed, 0 failed**, with complete browser evidence. The diagnostic's overall
state is intentionally INCOMPLETE because it is not full-tier validation.

Historical failures above remain preserved, not converted into PASS. The same
unchanged heavy tier is required for the amended revision; supported filtered
diagnostics cannot replace it. Final run state, source fingerprints and actual
per-step results are stored in the tracked task history named above and reported
in the task completion outcome. This handoff is finalized before dispatch so
documentation changes do not invalidate the tested target.
