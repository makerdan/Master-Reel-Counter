# Delayed phone reload coverage

## Admitted context

- Scope: test-only delayed fresh-document phone reload; no application, helper,
  upload, provider, browser project, retry or gate changes.
- Local identity: `6168ada4-1acc-4c4a-b6dc-719417dc18f3`, revision 1.
- Sealed specification: `a89f14925f5bc3a3db93d4f7b2d17df779c56a6d2685dea91a7d0dbc0d5a11cf`.
- Unified contract: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: self-satisfying pure test work, no material behavior change.
- Preflight: `gate:guard -- --tier test-heavy` returned ADMITTED, revision 1.
- Required workload: `docs/validation/manifest.json` test-heavy; browser-tests
  uses `scripts/run-browser-tests.mjs` and existing Playwright project selection.
- Separate read-only verification: not selected.

## Requirement map

| Label | Requirement | Delivered assertion | Result |
| --- | --- | --- | --- |
| R1 | Initial readiness precedes a fresh phone document reload | `keeps phone capture active through delayed reload readiness` in `tests/mobile-photo-upload.spec.ts`: initial helper entry, matching session name and visible aisle; document UUID differs after reload. | PASS, mobile-chromium attempt 0 in full run below. |
| R2 | Entry while the exact reload session GET is held never switches capture off | Route matches only the exact session pathname and holds only its first GET; header, toggle and aisle absent before release; invoke unchanged helper while held, complete DOM round-trip, release real response; header/name/aisle visible and zero document-scoped toggle clicks. | PASS in the same case; all assertions reached. |
| R3 | Re-entry is idempotent on the new document | Second helper entry retains visible capture header and aisle, same document UUID and empty click history. | PASS in the same case; all assertions reached. |
| R4 | Preserve aggregate evidence and unrelated expectations | Existing filename/protected-image cases unchanged; full bound test-heavy plus supported browser diagnostics; disclose failures and assertions not reached. | Evidence delivered; aggregate FAIL from a separate sign-in timeout, not waived. Existing real photo handoff, filename and protected-image reload case passed. |

## Execution

Use `TASK_ID=6168ada4-1acc-4c4a-b6dc-719417dc18f3` and
`TASK_PLAN_FILE=.local/tasks/6168ada4-1acc-4c4a-b6dc-719417dc18f3.md`
with `npm run gate:run -- --tier test-heavy`.

Portable gate records bind each observation to its actual source target. No
sleeps, response fixtures or production-default overrides are introduced by this
case.

## Observed results — 2026-10-27

All runs used revision 1 and the unchanged executable target:

- HEAD: `7289b31e19c0837d97689ba48d649f7b3021fa2e`.
- Before/after filesHash: `bda258ca02f37d6bb411d3d2c0101b8f27bf505fb7c7ea4963096bdf020b1ffd`.
- Workload: `b97e7282b502b201b5dbce053c829127ef14266c924b0389eaf253ecbcd358a5`.
- These result paragraphs were finalized afterward. No executable source changed
  after validation; the initial handoff was present throughout the runs.

Common invocation context is the TASK_ID/TASK_PLAN_FILE above, with
`env -u REPLIT_DEV_DOMAIN` for the isolated local server, preserving the project
and provider configuration.

| Command suffix after `npm run gate:run -- --tier test-heavy` | Run | Actual result |
| --- | --- | --- |
| No suffix: complete bound workload | `fc0d2092-76a1-49db-b38b-6565595d65ac` | FAIL, exit 1, 815191 ms. All 18 preceding steps passed, including security-audit, typecheck and unit-tests. Browser results: 101 passed, 1 failed, 2 skipped. New delayed-reload case and existing real photo/protected-image handoff passed. |
| `--step browser-tests --file tests/clerk-sign-in-navigation.spec.ts --case 'signed-out Settings entry returns to protected Settings after form sign-in'` | `e084bd8c-ab73-4792-a5b6-d7167595c6c0` | FAIL, exit 1, diagnostic NO_MATCH: zero selected/executed cases and reporter error. No successful retry occurred; do not interpret this as a product assertion failure or pass. |
| `--step browser-tests --file tests/clerk-sign-in-navigation.spec.ts` | `39913d3c-004a-4659-be0a-28308662be25` | Diagnostic SUCCEEDED: both cases passed at attempt 0, no skips/cancellations. Gate state remains INCOMPLETE and exit 1 because a filtered diagnostic cannot satisfy the full workload. |

Evidence is retained in `docs/validation/unified-registry.json` under this local
identity and these runs; raw local files are referenced by each evidencePath.
No full-tier steps were not reached. The required new case has no not-reached
assertions. Browser coverage used the unchanged chromium/mobile-chromium
selection; local mobile-webkit was not enabled, so no WebKit pass is claimed.
The two browser skips and the CI-only startup-boundary skip remain skips, not
passing assertions.

## Failure assessment and delivery disposition

The full run's only browser failure was
`tests/clerk-sign-in-navigation.spec.ts`:
`signed-out Settings entry returns to protected Settings after form sign-in`,
timing out in `activateTestSession`'s 30-second `page.waitForFunction` waiting
for the Clerk session. File-level retry success establishes intermittency only,
not pre-existing provenance. No baseline was added or ignored.

[SELF-CLASSIFIED PRE-EXISTING] signed-out Settings entry returns to protected
Settings after form sign-in — evidence: the diff adds only a separately
registered mobile test and this handoff; the sign-in test, dependencies,
provider/auth code and configuration are unchanged. The failing chromium case
executes before the new mobile-chromium case, in a different test file/worker;
the added case cannot have run or held a route at that point. This is contextual
causal assessment, not a pristine-checkout reproduction or an ignored baseline.
The aggregate remains FAIL despite that assessment and the passing diagnostic.

Implementation and its self-satisfying regression guard are delivered. Local
gate assessment: **FAIL**, not PASS. Separate review is not selected. Existing
failed-session-load and transient-Clerk-recovery tasks cover adjacent next
steps; no duplicate follow-up or unrelated repair is included.
