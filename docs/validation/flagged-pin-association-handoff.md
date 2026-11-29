# Flagged photo pin association delivery

## Approved scope and admission

The implementation preserves the existing label-based photo relationship.
It adds no schema, pin-ID relationship, inferred historical association, popup
navigation, image cache, or interrupted-review recovery.

- Local plan: `b67c8c4a-831d-4e41-a583-d92cf54f5549`, revision 5.
- Sealed plan hash: `2f7f433d04a61c14ac9af5c818dbd146862c06212c5b39396126943b1c97be6b`.
- Revision 4 hash: `5d5e5d8240ebd60b1006a27dea8b54bee03440e7f546c3dc0c82b224bf80438f`.
- Revision 3 hash: `ae43df0551db422be6a101486d627ee751750bf139d6cd5e27469dba776b6eeb`.
- Revision 2 hash: `c1f23e16c5183865a79f20059ffb9cf687333b3e29800227bad4992212acc352`.
- Original revision 1 hash: `4266a001c72c7cacd28e4d4772aaf7385c857d64a95f1feca10db4107ef345ed`;
  all original admission and execution records are retained.
- Current Unified contract: `93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525`;
  revisions 1 and 2 retain their original `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b` contract.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: material data-integrity, asynchronous recovery and existing UI behavior.
- Declaration: normal R1–R5 coverage plus R6/R7's approved validation repairs;
  no baseline exclusions or deferrals.
- Pre-implementation `gate:guard -- --tier test-heavy`: ADMITTED for original
  revision 1, and again for revision 2 before its migration-journal repair.
  Revision 3 was admitted after restoring the missing gate dependency and before
  its guard/independent-artifact changes; bootstrap restoration is described below.
  Revision 4 was admitted before the owner-approved fingerprint test repair.
- Validation: bound `test-heavy` in `docs/validation/manifest.json`, through
  `TASK_ID`/`TASK_PLAN_FILE` and `npm run gate:run -- --tier test-heavy`.
- Separate independent review: not selected.

The owner approved the specifically proposed declaration-only repair, conditional
on verifying the issue still existed. On resuming, the current checkout still
contained both `0033` journal entries but omitted their duplicate-prefix
declaration. Revision 2 adds their existing journal order to `samePrefixOrder`;
it changes neither SQL file, journal entries, nor a database. The baseline
catalog remains empty and no failure is waived.

## Implementation and scope coordination

The initiating label enters through either Flagged re-shoot button. Capture
snapshots the parent and stored label before asynchronous image preparation.
IndexedDB persists the optional metadata. Both queue drainers reread the claimed
record and register its saved metadata, leaving ordinary/legacy captures unlinked.
Existing owner filtering, claim handling, registration keys and persisted uploaded
object references remain in place.

A recovered capture under another parent/pin does not acquire that screen's
resolve callback. It registers with the saved association without restoring a
review dialog; interrupted-review recovery remains separate.

Both responsive thumbnail lists call the same ordering/caption helper:
exact same-parent label matches first, creation time descending, then ID descending;
the remaining same-parent photos retain input order. Captions combine the existing
reason with the existing pin formatter. No label is invented for unlinked photos.
The pin reference precedes the reason so thumbnail truncation cannot hide it.

Popup controls remain untouched. A concurrent linked-photo navigation change must
use this same displayed order if it adds group-aware preview traversal; this
delivery does not implement or assume acceptance of that separate scope.

The existing single-upload architecture is retained: browser image preparation,
identity-scoped IndexedDB, authenticated multipart direct upload and idempotent
registration into PostgreSQL with protected object serving. This work changes
only association metadata, not content limits, storage, transfer protocol,
authorization, retry policy or cleanup. Chunk/resumable protocol changes would
not address this metadata defect and are not selected.

## Requirement-to-delivery map

| Label | Recurrence and expected outcome | Actual cases and assertions | Evidence / remaining disposition |
| --- | --- | --- | --- |
| R1 | Two flagged pins on a shared parent must not lose or swap their captured associations. | `tests/mobile-flagged-detail-review.spec.ts`: “captures two sibling pins with their own persisted association after reopening” uses actual capture/Save All for both pins; API reread after reload asserts exact parent, label and detail flag, unchanged parent and both flags. | Bound execution results and target fingerprints are retained in this local plan's immutable run records. |
| R2 | Delay, retry and reload must preserve capture-time metadata and idempotency, without fabricating legacy links. | Same suite: “local capture retries a lost registration response without uploading bytes twice” commits the first actual registration then drops its response; asserts stable key/object/metadata, one photo and one upload. `tests/offline-queue.spec.ts`: “global/local recovery retains capture metadata and leaves legacy photos unlinked” creates the original capture through UI while offline; restores under another active parent/pin or global startup; asserts original durable metadata, null legacy/ordinary linkage, empty final queue, three successful byte uploads for three photos. Global case drops a real committed response, verifies persisted object path, reloads, and requires replay with the same capture key and one durable photo. | These use actual IndexedDB and authenticated registration/storage rather than fabricated success metadata. Existing queue ownership/claim guards are reused. |
| R3 | Exact pin photos lead consistently without hiding siblings/legacy photos or inventing labels. | Mobile and desktop cases in the Flagged suite render deliberately shuffled actual persisted photos with controlled creation timestamps, including ID ties, exact and near matches, sibling/unlinked and unrelated-parent records. DOM asserts full order, formatted reasons and labels, sibling-first behavior for the sibling pin, legacy caption without pin claim, parent exclusion and reopening priority. Existing Save All, Save & Un-Flag, Cancel and failure-path cases remain. | Controlled list-response timestamps make the time/ID ordering reproducible; capture persistence itself is separately asserted against real API rereads. |
| R4 | The existing duplicate `0033` migrations must have an explicit declaration exactly matching journal order. | Existing `scripts/validate-schema.mjs` `validateMigrationSet`, invoked by bound `schema-check`, compares actual duplicate groups to the actual journal and rejects omission or reversal. Only the missing declaration is added. | Negative control: the previous full run failed on the missing declaration. Revision-2 run `1d9d39f3-044c-4556-8980-2920960db24f` passed schema-check, migration-contract and release-schema-contract with the validator unchanged. |
| R5 | Compatible dependency restoration must not retain security-blocked Vite copies or break the development preview. | `scripts/__tests__/dependency-tooling-security.test.mjs` checks real installed root/plugin consumers and both portable lockfiles with a strengthened Vite `7.3.8` minimum. The existing negative-control case now explicitly rejects `7.3.7`. App startup and public-page rendering also check actual preview availability. | Owner approved compatible patch restoration without major upgrades or policy bypass. The package installer accepted Vite `7.3.8`; root and sandbox dependency declarations/locks now agree. Exact observed diagnostic results are retained under revision 3. |
| R6 | Stale expected fingerprints must recognize the already-merged migration validation commands without weakening any actual preservation check. | `scripts/workspace-skill-sync.test.mjs`, “all unrelated scripts, validation order/budgets and private-state ignore bytes are preserved”: only expected script/manifest hashes and comment change. Exact comparisons, ignore-file hashes, priority 3, timeout 1020000 and workspace-skill step remain. | Earlier full run and isolated diagnostic provide the failing old-expectation control. Removing exactly the two added commands still reproduces the old script hash; the historical parent manifest reproduces the old manifest hash. Owner explicitly approved this test-only repair; current full bound run must establish its observed result. |

## Observed validation

### Approved validation-expectation repair and full run

The owner approved “Refresh fingerprints and validate (recommended)” after the
dependency restoration. The supported amendment sealed revision 4 and preflight
returned ADMITTED before editing the test. The package scripts and manifest are
unchanged; only their two expected digests and the explanatory comment were
updated. Baseline records remain empty; no failure is ignored or waived.

The revision-4 full bound `test-heavy` execution is the final acceptance attempt.
Its immutable plan run records retain the exact target, every reached check,
case outcomes, cleanup and final state; those records are authoritative for the
observed result. Historical diagnostics below are not presented as a full-tier
PASS. This handoff is finalized before the full run so the run can bind to a
stable delivery document.

#### Observed revision-4 result

Full run `24e1571f-9fff-4ad0-8ccd-65cf9e23c7bf` returned **INCOMPLETE**, not
PASS. All 19 non-browser steps passed, including the repaired exact-fingerprint
case, compiler/unit/security/schema/runtime checks. Browser execution was
terminated at the unchanged tier time budget: browser step SIGTERM/code 143,
`timedOut: true`, total observed wall time 1,049,850ms including cleanup.
Cleanup was confirmed. The target stayed unchanged:
`HEAD 63892f84b63b5de52a8a7cfdbf27f9c31d743be6`,
fingerprint `b90545acc44a4ba2926549e9c2cd8b179c5a01aad3600b7d8a879165bf4ea3c4`.
Output reached case 167 of 216; this is not evidence that all 167 passed or that
all requested mobile cases ran.

Current-run artifacts recorded three assertion failures before termination:

- `tests/auth-resume-recovery.spec.ts`, “R2 sign-in again retains the return path
  and genuine logout clears protected hints”: immediate redirect-state assertion
  expected the sign-in return URL but observed null. Supported isolated diagnostic
  `8915b04b-c396-418a-8b98-2469ba132a1a` passed this case. That establishes
  intermittency only, not pre-existing provenance.
- `tests/mobile-photo-upload.spec.ts`, “converts, uploads, registers once, and
  clears the durable queue”: raw upload-request counter observed 3 rather than 2.
  Isolated run `68b17cf4-6591-4e7d-b60f-f3075c8a25ee` failed; bounded diagnostic
  `d7eddeff-2c48-4bdd-a8da-67e2a12bdc97` retained the exact same counter failure,
  at the final raw-attempt assertion after the photo/queue assertions.
- `tests/multi-user-photo-concurrency.spec.ts`, “two collaborators overlap Mobile
  Flow uploads and preserve shared photo and pin state”: raw intercepted multipart
  body count observed 3 rather than 2. Isolated run
  `5d9addb6-1cfa-412e-9c68-4097318452b8` failed; bounded diagnostic
  `641110e0-5149-4c4d-b98a-67f20d61f4d0` retained that exact assertion.

The final settings-case artifact says “Channel closed” / context already closed
at tier termination; it is not classified as an independent product failure.
The generic `test-results/failure-gate/playwright.json` had an old start time and
was excluded from current-run conclusions. Actual error-context files and bounded
diagnostic captures were retained locally alongside immutable run records.
Temporary capture hooks were removed from both upload suites after diagnosis.

The raw request counters do not by themselves distinguish authentication/retry
requests from duplicate successful uploads. Actual successful uploads and durable
registrations must remain guarded before those failures can be dismissed or
repaired. No assertion has been weakened, no budget changed, no baseline added
and no failure waived. The full task remains unfinished pending resolution of
these browser-validation blockers.

#### Owner-approved revision-5 browser repairs

The owner selected **Repair checks and extend limit (recommended)** in response
to the exact proposal covering retry-versus-write counting, awaited sign-out
completion, and a 30-minute total budget for the same complete `test-heavy` tier.
Owner-directed tier maintenance changed only `timeoutMs` from 1020000 to
1800000 and its exact manifest/hash guard expectations. All steps, commands,
priorities, private ignore hashes and historical results remain intact.
Maintenance verification: `node --test scripts/workspace-skill-sync.test.mjs`,
18/18 passed; this is not a task-tier PASS. Supported amendment sealed revision 5;
its implementation preflight returned ADMITTED. Workload hash:
`0606c4e03c7c4a8711a92c1f0f44c9b22e03cc2166681dc92269d7050bf41204`.

R7 delivery is test-only; application upload/logout behavior is not altered:

| Case | Actual detecting assertions |
|---|---|
| `tests/mobile-photo-upload.spec.ts`, recovered two-file queue | Retains zero raw requests while offline/claim held; counts exactly two successful uploads and successful registrations after recovery; asserts empty durable queue, two distinct persisted photo/object identities, two registration keys, original metadata and quality. Failed/authentication requests are not counted as successful writes; a third successful upload still fails. |
| `tests/multi-user-photo-concurrency.spec.ts`, two collaborators | Overlap barrier requires two distinct client pages, not two requests from one client. Every raw multipart body remains nonempty. Exactly one successful upload per actor and two distinct persisted photo/object identities are required; all existing shared-state, metadata, pin and entry assertions remain. |
| `tests/auth-resume-recovery.spec.ts`, R2 sign-in again | Polls actual asynchronous redirect completion, retaining the identical exact return URL, removed protected hint and hidden protected-content assertions. |

No failure has been classified away or ignored. Successful-write uniqueness is
strict, not a relaxed raw-request ceiling. The final revision-5 bound-tier run's
immutable records are authoritative for R1–R7's observed status and tested target.
The final local evidence pointer is `.local/tasks/flagged-final-validation.json`;
it is populated only after observing the full run's terminal result, not in
advance. Earlier revision results above are historical and not substituted.

Revision-5 supported focused diagnostics all completed their selected case and
compiler checks successfully: sign-out `7ef9401d-a228-4ee8-bf95-c7e77ea8ce88`,
recovered two-file uploads `6a3716ff-252d-4b37-8f8e-71cd9bb6cd5c`, and concurrent
two-actor uploads `17e79225-b40e-4786-8039-6cab191e5453`. Each structured case
outcome is passed/SUCCEEDED; their outer status remains INCOMPLETE because a
filtered diagnostic does not execute the complete bound workload. They establish
that strict successful-write and durable-photo checks pass without production
upload changes; they do not waive the required full run or prove old provenance.

### Approved compatible dependency restoration

The owner approved “Restore compatible packages (recommended).” Initially the
supported plan amendment could not import `better-sqlite3`, which the interrupted
clean install had removed. The authorized dependency restoration therefore first
restored the gate's own prerequisites as setup, not task-tier validation: the
standard package installer accepted `vite@7.3.8` and restored 758 packages. No
gate code, policy, seal or ledger was changed during bootstrap installation.
The supported amendment then sealed revision 3 and its preflight returned
ADMITTED before guard and independent-artifact changes.

Both root and mockup dependency declarations/locks retain Vite's existing major
release line at `7.3.8`. The sandbox lock uses the same version, integrity and
unchanged dependency metadata as the accepted root package. Tarball references
are portable official registry URLs, as required by the existing guard; downloads
remain subject to the host's package firewall. No security-policy bypass or
major-version upgrade was used, and all other security floors remain unchanged.
The separate stale workspace-skill fingerprints were not altered.

Restoration result: both installs succeeded through the package firewall.
The root app resumed serving on port 5000, and a public-page screenshot rendered
the normal landing page with Vite connected. The screenshot was signed out; it
does not claim current authenticated-UI verification.

Revision-3 supported diagnostic
`1cc01a8b-1ed4-48bf-bcb4-a8cce56ddd51` executed all 27 cases in
`scripts/__tests__/dependency-tooling-security.test.mjs`: 27 passed, none
failed/skipped. This includes installed-consumer floors, both portable lockfiles,
the explicit rejected-version negative control, fresh dependency installation,
the application's production client/server build and sandbox typecheck/build.
The unchanged tested target was `HEAD b3d73dc23c96ab19dc1333271d0f843557906e3d`,
files fingerprint `366588dbd295b03349000c43c63a9039912f9a0704a90e8db8ffd5737a5eabbc`.
Its internal diagnostic outcome is SUCCEEDED; its outer INCOMPLETE status correctly
states that a filtered diagnostic is not full-tier acceptance. This result was
added afterward without changing application or dependency code.

### Owner-requested Main synchronization

The owner subsequently requested updating from Main. A fresh fetch of
`main-repl` was denied by its SSH connection. The accessible saved Main snapshot
`4fb99eff` (2026-11-27 21:39:58 UTC) was merged as `16ea2d13`; this is explicitly
not confirmation of the latest remote Main. Both memory-index additions were
preserved in the only conflict. The commit-time registry merge guard reported
READY with 88 tasks, 88 tombstones and 376 objects. Revision-2 task preflight
again returned ADMITTED after merging.

The association implementation and both browser test files have no diff from
their previously tested committed version. The snapshot includes the `0033`
declaration repair, dependency overrides and validation-runtime changes, but not
the outdated workspace-skill expected-fingerprint repair. No expected fingerprint
was edited, because that additional repair was not approved.

Restoring the merged lockfile exposed an additional environment blocker:
the package firewall rejected its `vite@7.3.7` archive with HTTP 403 / Critical CVE.
The clean dependency restore did not complete and the development preview was
left stopped; the dependency tree is not ready for execution. Registry metadata
lists `7.3.8` as a same-family candidate and `8.4.0` as latest, but availability
is not evidence of firewall acceptance or project compatibility. No package
upgrade, firewall bypass, alternate-registry download or validation waiver was
applied. Dependency repair requires a scope decision before continuing.

The earlier validation results below remain historical evidence for their
recorded targets, not a PASS of this newly merged dependency/runtime target.

Revision-2 full bound execution `1d9d39f3-044c-4556-8980-2920960db24f`:
FAIL, unchanged target `HEAD c5e9d98b27f6368b357f10f4067644ab8c4a8d5c`,
files fingerprint `fc6eec0534b6cb5fc1c5b15d936ac3f044641859523aad058439fb11b5d03faf`.
Startup smoke/boundaries, high-severity audit, schema-check, migration-contract
and release-schema-contract passed. The declaration-only R4 repair is verified.
The run stopped at `workspace-skill-contract`, before its later checks and the
full browser suite. The isolated supported diagnostic repeated its single
failing scripts-fingerprint assertion.

That test expects the package scripts before repository commit `f0676891`
added the two migration/release-schema contract commands. Removing exactly
those two commands in an in-memory comparison reproduces its expected scripts
hash; that commit's parent manifest also matches the expected manifest hash.
The test, package scripts, manifest and ignore files are unchanged in this task.
The actual ignore-file hashes still match. This is strong contextual evidence
of a stale existing snapshot, not evidence to waive the required check. Updating
those expected fingerprints is outside the approved declaration-only repair.
No command, tier, budget or snapshot test was changed.

Final application-code diagnostics both succeeded with an unchanged tested
target (`HEAD 307c48171accc279dc108539788b8f087c285289`, files fingerprint
`a3302943ad6f9ee79e15cff904b986967fcf47800e97946092638df9ee8ff8f5`):

- `1e1c6f47-5be4-45fa-b98a-433f3f644da8`: compiler checks succeeded; all ten
  Flagged capture, ordering and existing review-action browser cases passed.
- `10df3366-f913-44ba-8918-eb08fef846b7`: compiler checks succeeded; both local
  and global queue-recovery cases passed, including exactly three successful
  byte uploads, preserved metadata, unlinked legacy controls and no duplicate
  durable registration.

Both diagnostic records are correctly marked INCOMPLETE for full-tier
acceptance, with their internal diagnostic outcome SUCCEEDED. They do not replace
the failed full bound run. These observations are local Chromium/mobile Chromium
coverage, including desktop and mobile viewport layouts. WebKit remains CI-only
and was not executed here. This result section was added after execution; no
application code changed after these successful diagnostics.

Full bound execution `89d54f12-d332-4da9-8f47-267af928a03b`: FAIL at
`schema-check` — duplicate migration prefix `0033` lacks explicit journal
`samePrefixOrder`. Startup smoke, startup boundary tests and high-severity audit
passed. Remaining full-tier checks were not reached. The source target remained
unchanged during this run. Both `0033` SQL files, their journal and the schema
checker are unchanged from pre-task HEAD; that checker reads migration data, not
the changed client code/tests. This is a pre-existing migration-journal failure,
not an ignored baseline or full-tier PASS. Any repair requires scope approval.

Initial focused execution `67a05fa9-9ef0-40cb-b597-c41eac618b4c` passed compiler
checks and nine browser cases (including both layouts and all existing review
actions); the lost-response fixture received a non-successful forwarded request.
That fixture now uses the existing authenticated API fixture, matching the
repository's lost-entry-response test. The initial run was also marked
INCOMPLETE because this handoff was added while it ran. It is not acceptance
evidence for the final target.

Queue diagnostic `20b28806-0715-4edc-90ff-b9c6922f03c2` reached and passed the
durable metadata, idempotent photo-count, legacy-link and queue-cleanup assertions
in both cases, then failed the raw upload-request counter. The counter now
measures successful upload responses rather than counting redirect/handshake
requests as additional byte uploads. Final runs must still establish the exact
three-successful-upload assertion.

Owner direction received: repair the declaration if still missing. The issue was
reconfirmed, the supported amendment sealed revision 2, and preflight admitted
that revision before its declaration-only change. Its migration checks passed.
R5's authorized dependency restoration is also delivered: its 27 focused cases
and real preview render passed. R6's fingerprint repair was subsequently approved
and delivered before the revision-4 full run. Final disposition follows that
full bound run, not an earlier partial run. R1–R3's twelve earlier focused
browser cases and R4's migration checks remain historical evidence for their
recorded targets until the current full run establishes acceptance. No failure
waiver has been applied.

The authoritative observations are the immutable run events for the local plan
above under `docs/validation/unified-registry-v2/`, including the tested target,
selector, compiler/browser results and full-tier disposition. Filtered diagnostics
are not a full-tier PASS. No skipped, failed or unobserved check is claimed passed
by this handoff.
