# Help Content Refresh — Requirement-to-Delivery Handoff

## Governing plan

- Assigned task: 1435 — Refresh Help Content and Flows
- Unified task: `ab02d013-70e2-4b83-b9aa-c1256b9e8a23`
- Sealed revision: 7
- Plan hash: `84123571aeadfda974d640891b2fe51d6b73f48731c4a00e90e5077fbfcc6316`
- Bound tier: `test-heavy`
- Regression Guard: normal, material

## Requirement-to-delivery mapping

| Requirement | Delivered change | Recurrence assertion |
| --- | --- | --- |
| Current, searchable and AI-approved help | Expanded `shared/help-content.ts` with current Dashboard Trash and bulk actions, Summary Stats, comments, Activity Log, label scanning, Inventory Comparison, exports, and Mobile Flow/offline guidance. Updated the Ask AI system prompt to rely only on the shared approved source. | `server/__tests__/support-ops.test.ts` checks required topics, current inventory formats/columns, PDF/Excel wording, bar-based Role Comparison, detailed-guide anchors, and the grounded AI prompt. |
| Search reaches details and handles no matches | Search results include keyboard-usable links to the matching accordion area; no-match results offer a clear-search-and-browse action. | `tests/help-guide.spec.ts` searches Trash and inventory on a phone-sized viewport, activates detailed links, and clears an unsupported search using the keyboard. |
| Onboarding and contextual help stay usable | Refreshed onboarding copy without changing the content version or identity-scoped dismissal. Aligned Dashboard, Session, and Mobile Flow contextual descriptions with their topics. | `tests/help-guide.spec.ts` verifies onboarding remains dismissed for the same identity and that Dashboard, Session, and Mobile Flow help expose relevant sections. |
| Heavy-tier validation contract stays current | Updated the package-script digest to the merged script set, explicitly asserted that `inventoryComparison.test.ts` remains in `test:unit`, and preserved the merged validation-contract steps with the 45-minute tier and 60-minute CI job. | `scripts/workspace-skill-sync.test.mjs` checks the current digest, unit-test registrations, merged contract steps, and exact tier/CI budgets. |

## Validation evidence

**Revision 5 failed at `unit-tests` before reaching browser tests: 575 passed, 6 failed, and 2 were skipped. Task 1478 later merged fixes for those failures. Revision 6 also failed at `unit-tests`, with six Help Chat/provider-history test failures; Task 1484 merged test isolation changes, and the user resumed Task 1435. Revision 7 included the latest full workload on the 45-minute tier and 60-minute CI contract, but also failed at `unit-tests` before browser tests. The user asked to pause for separate failure fixes; these failures are not classified as pre-existing.**

- Revision 5 run `f1a5cdad-f1ad-41dc-a925-3408f8c7d972` ended `FAIL` after
  254,082 ms on target `563a7e398ef6f849f164bb2b19bb3f04b3b62025` with fingerprint
  `e105a7d314f9cf5bc722b3be8d9a150013525d2fd1346792179dff21ce2f4d9e`. The first
  10 tier steps passed; `unit-tests` reported 575 passed, 6 failed, and 2
  skipped. Browser tests and the remaining heavy-tier steps were not reached.
  Task 1478 later fixed and merged those failures; this run remains a historical
  failure and does not validate revision 6.
- Revision 6 run `70ac7de4-9e0d-4123-a80f-751ebd51219d` ended `FAIL` after
  195,213 ms on target `a93f11526af03ccc38efa428f3d42eefef285310` with fingerprint
  `319edd04c63f29a2b0d43a7034abb37b4b6355c31183e1bbcf1bdde08bccdbb1`.
  `unit-tests` reported 575 passed, 6 failed, and 2 skipped; failures covered
  provider fallback/stream handling, Help Chat backpressure, and history bounds.
  Browser tests and later heavy-tier steps were not reached. Task 1484's merged
  Help Chat test-isolation changes are included in revision 7. Those six failures
  did not recur, but revision 7 still failed on three separate unit tests below.
- Revision 7 run `cbfaa968-60c7-44ae-b071-af309467d232` ended `FAIL` after
  343,129 ms on target `c9371acee3fa54a33cd9c61175f827e56bcdc027` with fingerprint
  `fad59da8ca1954133a4ab97a8728cb01f409a282dead115643e955a36d851832`.
  `unit-tests` reported 586 passed, 3 failed, and 2 skipped. Failures were:
  session-inventory concurrent workbook replacement; photo deletion with a
  legacy-alias profile-avatar reference; and durable retry of failed photo
  cleanup. Browser tests and later heavy-tier steps were not reached. These
  failures were not retried or changed under the user's separate-task boundary.
- Revision 4 completed its older bound workload with one flagged-photo browser
  failure classified as intermittent after its supported isolated retry. All 11
  Help browser cases passed there, but that evidence does not replace revision 5.

- Revision 2 full-tier run `ca556d66-c612-430f-8120-a7db1fe78e39` was
  `INCOMPLETE`: all 18 pre-browser steps passed, then the browser suite reached
  case 313/329 when the 2040000ms whole-tier deadline stopped the run.
- Revision 3 was sealed with the earlier 2700000ms tier and 55-minute CI
  timeout but was not run as a full tier while this task was paused. After the
  user resumed the task following Task #1447's merge, revision 4 adopted the
  merged shared 2400000ms tier and 45-minute CI timeout. The tier steps remain
  unchanged.
- Focused Help browser diagnostic `867499b3-a3be-4a5f-9efa-40417b7efe9a`
  executed all 11 cases in `tests/help-guide.spec.ts`; all 11 passed. This
  filtered diagnostic is not full-tier validation.
- The earlier scanner and catalog browser failures were fixed in the merged
  Task #1447 changes. That task's full 40-minute tier passed on its own target;
  this is supporting context, not a PASS for Task #1435's merged target.
- Full revision-4 run `309ee386-4d9e-422f-937f-6a1508ccd878` stopped at startup
  because the merged `@replit/connectors-sdk` dependency was not installed in
  this workspace. A clean `npm ci` synchronized the lockfile dependency, and
  startup then passed.
- Full revision-4 run `f434cee5-e5e0-4e70-bb7d-7c7ded657d2e` passed startup,
  schema, migration, and release-schema checks, then found a stale package
  script digest in the workspace-skill contract. The merged `test:unit` script
  had added the invite-email test. The digest was updated, and diagnostic
  `3a92e1c0-91b3-4502-b1c9-75f5c92a3ee6` passed all 18 workspace-skill cases.
- Full revision-4 run `dad4c61a-3c2c-4b08-8f8c-c17abf790116` passed all steps
  through the workspace-skill contract and typecheck, then failed at the
  `unit-tests` step: 575 passed, 1 failed, and 2 skipped. Browser tests were
  not reached. The unit-step diagnostic `5358b5e1-7f20-4b84-bfee-d6a3c01071cf`
  identified `scripts/__tests__/dependency-tooling-security.test.mjs`:
  `root/ patched lockfile keeps tarballs portable for clean CI installs`.
  Isolated diagnostic `fb88964b-06ca-43a5-a9d6-dfaddf1d4f29` reproduced it.
- The connector lockfile issue was fixed by the separate Task #1466 merge. The
  refreshed lockfile uses HTTPS from `registry.npmjs.org`, and the full run below
  passed the relevant unit and workspace-skill checks.
- Full revision-4 run `d7713418-11d8-4134-8a9e-e271d913dbc3` completed on target
  `fef26bb539fafd85d64941a937b2ab47f759bc37` with fingerprint
  `f2fd066badfb860e9e697c76020a63c18f66cf25f34cfa166405ab5f8143e54c`.
  All 18 non-browser steps passed. The browser suite reported 332 passed, two
  skipped, and one failure in `tests/flagged-photo-cache.spec.ts`:
  “falls back to the ordinary image request when cache writes run out of space.”
- Supported isolated retry `eb18f7e8-bd4b-4bc0-a294-a4018b8a208e` passed that
  single case. The Task 1435 diff does not change that test or
  `client/src/lib/flaggedPhotoCache.ts`; the failure is therefore classified as
  intermittent, not pre-existing. It is recorded as a non-ignored watch in
  `docs/validation/failure-baseline.json`.
- All 11 cases in `tests/help-guide.spec.ts` passed in the full browser report,
  including onboarding, contextual Help, search/no-match keyboard behavior,
  Ask AI messaging, transcript identity isolation, and error recovery. The
  documentation-only validation record updates above were made after the run;
  no Help application code changed after its tested target.
