# Photo upload rate-limit investigation

## Context and scope

- Assigned investigation: Diagnose Photo Upload Rate Limits.
- Local admission: `4ae97152-6a42-4f11-be58-d7fb84f04846`, revision 1;
  stable retry claim `diagnose-photo-upload-rate-limits-1264`.
- Sealed plan SHA-256:
  `4225a53e787126339bca72321239c81ba5f6da95107f8c02a802316b3f11f57e`.
- Unified full-package pin:
  `93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525`;
  Regression Guard:
  `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- `gate:new` sealed one `test-heavy` binding, then `gate:guard` returned
  **ADMITTED** before fixture changes or workloads. The valid baseline catalog
  has no records. Independent verification: **not selected**.
- Starting source HEAD: `f9e88ae012a7303b986fcbc428fc0c2c1d8c22a7`.
  No application, auth, retry-policy, limiter, dependency or deployment changes.
  Deliverables are diagnostic tests, proposal specifications and this report.
- Light comparison: retain existing middleware, queue, runner and storage.
  No chunk service, new telemetry, coordination framework or reviewer is needed.

## Requirement-to-evidence map

| Requirement | Actual observations | Disposition |
|---|---|---|
| R1: limiter/key/window and shared routes | Current source and the latest build candidate's source both specify a shared 30-request/900-second resource limiter on direct upload, PDF job start and synchronous PDF export. Installed and candidate-locked express-rate-limit are 8.5.1. Default key uses socket peer `req.ip` (IPv6 /56); no account key, custom store or Express trust-proxy configuration. Production request logs confirm 51 upload 429s and a forwarded-header/trust-proxy warning. Isolated actual-policy HTTP fixture observed shared budget across synthetic accounts and PDF. | Policy and production warning verified; exact serving-source identity, actual bucket peers and account/device/image attribution remain unverified. |
| R2: retry contract, timing and queue identity | Actual-policy fixture checks 429 JSON, Retry-After, draft-6 headers and production bypass rejection. Controlled phone test supplies Retry-After=120, observes at least two attempts before that deadline, identical queued bytes/id/key/path, no premature registration and exactly one photo after controlled recovery. Existing lost-registration-response case passes with one uploaded object and retained registration key. | Client cooldown defect reproduced locally; queue preservation and eventual single registration observed. No original queue was accessed. |
| R3: defect decision and targeted proposal | Both photo consumers ignore 429 guidance; source shows 2s/8s foreground backoff and a five-second background sweep. A production proxy configuration mismatch is independently logged. Threshold adequacy for ordinary use and the origin of each production request cannot be inferred from aggregates. | Propose only a frontend cooldown repair now, preserving all abuse controls. Backend key/trust changes need verified topology and intended isolation, not a blanket trust-proxy setting or a larger limit. |

## Production evidence and limitations

Read-only telemetry investigation on 2026-11-27 reported a public, healthy,
successful autoscale deployment. Its latest available build candidate is
`0c1eeb3a-a506-4940-8077-c8c025ff3efa`, created
2026-11-10T22:00:25.422Z, with source commit
`4bea7d6b8131de684755775466f7cec02342ddce`. That commit exists locally;
inspection confirms the same limiter options, three shared routes, absent
trust-proxy setting, background five-second sweep and dependency version.
No incident-window build was returned. This is candidate-source evidence,
**not proof that this exact source served each incident request**.

The revision-scoped log callback was unavailable in the delegated telemetry
context. The parent used the documented current-serving-build log reader
`fetchDeploymentLogs` for 19:23:00–19:51:00 UTC. This independently confirms:

- 51 `POST /api/uploads/direct` 429 responses: 32 from 19:23:28.792 to
  19:26:26.767 UTC, followed by 19 through 19:49:46 UTC.
- At 19:46:27.056 UTC, `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR`: the forwarded
  address header was present while Express trust proxy was false.
- The filtered log return also captured 25 upload 500 responses. Separate
  endpoint aggregates report 81 upload requests, 51 4xx and 30 5xx in the
  bracket, versus 30 requests and no endpoint errors in 18:55–19:23.
  Those are different evidence surfaces, not proof of exhaustive request logs.
  No underlying cause of the 500s is asserted here.
- Repeated roughly five-second log spacing is consistent with the source
  background sweep, but is **not device, account or photo identification**.

A single read-only public health GET returned HTTP 200 `{"ok":true}` without
a build identifier, so it cannot close the serving-revision gap. No production
uploads, retries, load tests, database writes, queue mutations or deployments
were performed. Raw logs and identities are deliberately not retained here.

The warning establishes a real proxy/header configuration mismatch. With
trust proxy false, a socket peer is the key, not the forwarded client or
authenticated account. Multiple accounts reaching the same peer key share
the bucket; distinct peers do not necessarily share it. It is **not established
that all users share one global bucket**, or that shared peers caused every
429. Neither evidence surface ties the responses to Test 003.

### Precise remaining blocker

To prove incident-specific unnecessary blocking, need the serving revision
linkage and safely redacted existing request/bucket evidence showing which
principal(s) consumed a bucket, its reset time and the response headers for
the affected attempt. Current logs/metrics do not contain that linkage.
Do not ask for original receipts, add telemetry, inspect the original device
queue or reproduce production uploads under this assignment.

## Safe response and retry contract

`resourceRateLimiter` runs after authentication and before multipart parsing.
The shared default MemoryStore is process-local, not durable or distributed;
no deployment-wide exact 30-request guarantee follows on autoscale. Both
successes and failures count (neither skip-success nor skip-failure is set).
The standard MemoryStore fixes each bucket's reset at its first counted
request plus the window; throttled attempts do not intentionally extend it.
The latter expiry/accounting properties are library/source observations, not
executed full-window boundary assertions in this task.

The actual installed library maps `standardHeaders: true` to draft-6:

- HTTP 429 and `{"message":"Too many requests, please try again later."}`.
- `Retry-After`: remaining delay in seconds.
- `RateLimit-Policy: 30;w=900`, `RateLimit-Limit: 30`,
  `RateLimit-Remaining: 0`.
- `RateLimit-Reset`: **relative seconds**, not a Unix epoch timestamp, for
  express-rate-limit 8.5.1's draft-6 implementation.
- No legacy `X-RateLimit-*` headers.
- The test-header skip is non-production only; supplying it in the
  production-mode isolated fixture did not bypass the limit.

These are locally executed/source contracts, **not captured production
response headers**. Safe client behavior is to retain the photo and its key,
respect a valid retry delay across both consumers and reconnect/reload, avoid
upload/registration until eligible, and resume the same identity once allowed.
Do not drop bytes, generate a new registration key or increase the server limit.

## Verified defect and smallest later repair

**Verified locally, Medium:** the direct-upload 429 is reduced to generic
`Upload failed` in MobileCaptureView; that path schedules short retries.
`useNetworkStatus` releases the claim and continues on non-OK upload responses,
then its five-second maintenance sweep can retry the same photo. A foreground
three-attempt bound therefore does not establish a global photo retry bound.
Neither consumer checks Retry-After or persists a shared cooldown.

Smallest proposal: a photo-only, owner-scoped durable not-before deadline
shared by both consumers, bounded Retry-After parsing/fallback and visible
waiting guidance. Keep image bytes, queue id, registration key, already-uploaded
object path and atomic ownership claims. Do not alter the server limit,
trusted proxy policy, authentication, entries or Test 003. The separate
`photo-upload-cooldown.spec.json` is a proposed **unadmitted** material repair,
not implementation authorization.

Detecting assertion: supply 429 with Retry-After=120; advance a controlled
clock to just before/at expiry; assert **no** early request through either
consumer, reconnect or reload; unchanged queue bytes/key/path; one eventual
photo. The current diagnostic intentionally asserts the observed early retry;
the repair must update it rather than retain a test that requires the bug.

The distinct pure-test proposal `photo-upload-window-guard.spec.json` covers
failed-request accounting and a non-sliding exact reset boundary. It does not
duplicate the frontend cooldown repair or the separate entry-recovery task.

## Execution evidence

Supported context for all runs:

```sh
TASK_ID=4ae97152-6a42-4f11-be58-d7fb84f04846 \
TASK_PLAN_FILE=.local/tasks/4ae97152-6a42-4f11-be58-d7fb84f04846.md \
npm run gate:run -- --tier test-heavy
```

1. Initial supervised unit selector `--step unit-tests --file
   server/__tests__/routes.test.ts --pattern 'upload limiter investigation'`,
   run `f885ee79-0915-462d-8f49-b63507f31ed6`: fixture failed because its
   draft-6 reset assertion incorrectly expected an epoch. Corrected the
   diagnostic assertion and mocked response to relative seconds. This was a
   test-authoring error, not a product regression or ignored baseline.
2. Browser diagnostic `--step browser-tests --file
   tests/mobile-photo-upload.spec.ts --pattern 'records controlled 429|reuses
   the durable registration key'`, run
   `8e422728-f7a6-40ec-8d4e-62be6d7973fc`: **2 executed, 2 passed**,
   0 failed/skipped/cancelled; diagnostic **SUCCEEDED**; cleanup confirmed.
   Phone controlled-429 and Chromium existing lost-response cases both ran.
   Compiler checks also passed. Target HEAD above, files fingerprint
   `9005d65e4c427af4f70cf644e65239bfab3899be73083b10b143b410f4f616aa`.
   No WebKit run is claimed (CI-only locally).
3. Corrected unit selector, run
   `b57b1569-39ff-4a08-9437-4a9d4103e37c`: raw case evidence records the
   selected HTTP fixture **passed**, 1 pass, 0 failures, 194 filtered.
   The gate rejected aggregate selector evidence as malformed/incomplete;
   diagnostic **EVIDENCE_UNAVAILABLE**, overall **INCOMPLETE**, cleanup
   confirmed. This is **not** a successfully admitted diagnostic result.
4. Complete bound tier: **FAIL**, recorded below. Filtered runs do not
   replace it.

Local ignored evidence remains under `.local/failure-gate-unified/runs/`;
the append-only registry retains task/plan/run metadata and source targets.
No failing or unavailable check has been classified as pre-existing.

## Upload review boundaries

The architecture is the existing browser multipart upload through authenticated
Express, followed by object-path persistence and idempotent photo registration,
with IndexedDB claim coordination. No chunk/resume protocol was introduced.
Authentication/capability/ownership, image-content/size/decode constraints,
storage intents and protected serving remain unchanged. Diagnostics cover
throttling, identity retention and lost registration responses only, not a
general upload security audit. Cancellation, malformed-file defenses,
cross-owner access, storage cleanup and all other upload adversarial cases
retain existing coverage and residual risks; no new certification is claimed.

## Final bound validation outcome

**FAIL — task not complete.** Full bound run
`346b7f74-0e5d-49ed-8682-274ce3ffe842`, revision 1, completed at
2026-11-27T21:38:57.494Z with cleanup confirmed and unchanged before/after
source fingerprint:
`1f58af5e402c2f71758c2a1369fb4031746eeb6125f365104a1cdaf76b023e87`
at the starting HEAD recorded above.

- `startup-smoke`: PASS.
- `startup-smoke-boundaries`: PASS, 35 passed and one explicitly CI-only
  skipped case.
- `security-audit`: PASS, zero vulnerabilities.
- `schema-check`: **FAIL**:
  `duplicate migration prefix 0033 requires an explicit samePrefixOrder matching journal order`.

The journal names both `0033_add_storage_cleanup_retries` and
`0033_reliable_profile_image_cleanup`. Neither the migration journal, schema
checker nor dependencies were modified in this investigation. No baseline
exception or pre-existing-failure waiver has been claimed. Fixing migration
ordering is outside the authorized no-behavior-change investigation and is
already covered by the existing “Fix Duplicate Migration Ordering” task.

An isolated schema-check retry is unavailable through the supported diagnostic
selector: the manifest classifies it as `lint`, and the runner accepts only
registered `test` steps for diagnostics
(`scripts/lib/unified-gate/execution.mjs`, diagnostic-step filter). No direct
unguarded retry or tier switch was used. Rerunning the identical full workload
without a relevant change would not resolve this deterministic journal check.

Not reached in this full run: migration-contract, release-schema-contract,
workspace-skill-contract, typecheck, storage-lint, port-reference-scan,
storage-lint-contract, unit-tests, vite-hmr-tests, vite-hmr-recovery-tests,
serial-lock-tests, port-authority-tests, manifest-parity,
nested-tier-regression, collision-smoke and browser-tests. The earlier
compiler/browser diagnostic outcomes remain separate evidence, not full-tier
acceptance. A logged-out local preview screenshot rendered the landing page;
it does not verify signed-in upload UI.

Two complete unadmitted follow-up drafts were published: “Respect upload
cooldowns without losing queued photos” and “Catch upload limits that fail to
reset.” Neither is executed or a waiver for this run. The first attempted
proposal payload was rejected by schema validation before creation because
the complete rendered descriptions exceeded the live 4,000-character limit;
redundant wording was shortened and the accepted batch created exactly these
two suggestions. No uncertain creation was retried.

**Next action:** bring the separately approved migration-ordering repair into
this execution checkout through the supported task merge/update route, then
rerun this same admitted full `test-heavy` tier. Do not copy ledger state,
change baselines or modify migrations under this investigation. Inspection
findings are delivered, but local validation is FAIL and the assigned task is
not being marked complete.

This final section is a documentation-only post-run update. It does not claim
the final report bytes were part of the earlier tested fingerprint; application
and diagnostic-test bytes were unchanged after that run.

## Owner-requested validation rerun — 2026-11-28

The owner requested a validation rerun. The same revision-1 plan passed
`gate:guard` with **ADMITTED**, then the complete bound `test-heavy` command
ran without filters. Run `74e1639f-2d56-41cc-9fac-59cb5e7d51db`
finished at 2026-11-28T20:59:39.856Z in approximately 31 seconds:
**FAIL**, cleanup confirmed.

Startup smoke, startup boundary checks and security audit passed.
`schema-check` again failed with:
`duplicate migration prefix 0033 requires an explicit samePrefixOrder matching journal order`.
All later checks, including unit and browser tests, were not reached.

The actual executing checkout was HEAD
`9bccdb65eac41ab90e504818940dc96247dda3f0`, with identical before/after
files fingerprint
`9a07ae53e379bcbddd455eeedc9652d3f5f0991b92b4188b9ae142f6ef4d71ff`.
Although the task-board update reports the migration-ordering repair merged,
this checkout's journal still lacks the `0033` ordering declaration. A merged
status is not evidence that an existing task checkout contains that repair.
No manual Git synchronization, migration changes, baseline waiver or task
completion was attempted. The next step remains updating this checkout through
a supported merge/update route before another full validation run.

This entry is a documentation-only post-run addition, not a claim that its
new bytes were included in the tested fingerprint.

## Owner-requested main-workspace update — 2026-11-28

Merged the available `main-repl/main` snapshot
`bdb792ac` into the task checkout with a
normal merge, preserving the investigation commits. The merge completed
without conflicts and the preservation guard returned READY. The migration
journal now includes the explicit `0033` ordering declaration.

Refreshing the remote snapshot was unavailable: the SSH endpoint requested
authentication, and a bounded non-interactive attempt returned permission
denied. Therefore this establishes inclusion of the saved main-workspace
snapshot, not synchronization with an independently refreshed remote tip.

Validation has not been rerun after this merge. Main also changed the
`test-heavy` workload: its budget is now 2,040,000 ms, and dependency auditing
was separated from the tier. Before another task-bound run, reassess coverage
and use the supported amendment/reseal route for the changed workload, then
guard the same task identity. Preserve all previous FAIL/INCOMPLETE evidence;
the source merge alone neither passes validation nor completes the task.

## Post-update validation and isolated retries — 2026-11-29

This section supersedes the preceding pending-rerun status, not its historical
evidence. **The task remains INCOMPLETE; no full-tier PASS is claimed.**

### Admission and environment

The supported amendment route retained task identity
`4ae97152-6a42-4f11-be58-d7fb84f04846` and bound `test-heavy`, producing
revision **2**, plan hash
`2c5ad874ae6214ff2c964d8816eff5ff79d0fa8b1291ad0f566bcb18f690c040`,
and workload hash
`2e719de508c6cb6ecb2776ba0a18be40f2243ec75132ccd358eca3ab0da13840`.
The amendment reflects the current 19-step, 2,040,000 ms workload; scope,
baseline declarations and investigation assertions remain unchanged. The
plan guard returned ADMITTED. The post-merge development setup completed.

The first revision-2 full run,
`3f1665b6-27ca-4dfc-b2fc-3d9ffa318089`, failed in `unit-tests`.
The nested mockup sandbox's installed dependencies lagged its lockfile.
Synchronizing only those generated dependencies with
`npm ci --prefix artifacts/mockup-sandbox` succeeded. The two affected
dependency assertions subsequently passed through supported isolated
diagnostics (`5b717745-d9ae-4c24-8b00-7aed0b597223` and
`e11eb512-7ab9-4fd4-a403-28ff12f99759`).
This environment correction is not an ignored baseline or an application fix.

### Complete required tier

Run `a4266c79-5412-4df4-adc0-5e2a827fab9d` executed the entire bound workload
between 2026-11-29T03:06:25.202Z and 03:28:48.237Z, with cleanup confirmed,
no timeout and no interruption:

- All **18 checks before browser-tests passed**, including the previously
  blocking schema check and the complete unit suite.
- `browser-tests`: **FAIL**, **207 passed, 2 failed, 2 skipped**.
  Local projects were Chromium and mobile Chromium; no CI-only WebKit
  coverage is claimed.
- `tests/mobile-photo-upload.spec.ts:1134`, “converts, uploads, registers
  once, and clears the durable queue”: the upload-attempt assertion expected
  **2**, observed **3**, and timed out after 20 seconds.
- `tests/multi-user-photo-concurrency.spec.ts:401`, “two collaborators
  overlap Mobile Flow uploads and preserve shared photo and pin state”:
  the captured upload-body count expected **2**, observed **3**.

The gate's overall state is **INCOMPLETE**, reason
`tested source changed during execution`. Starting HEAD was
`68bde51255e8517eb8e5d1dffe7272f1712e5d94`; starting files hash was
`e8d28fe820d145479726b1e0830d06f52cdc0bf2c4235d4be6c9bec9969a50ed`;
ending files hash was
`89378f8b034a2bd2ac1d3b6f050c7b49d14e5af08c26596d628c31c6f7191e4d`.
The observed non-registry change was the host-managed addition of
`exposeLocalhost = true` to the existing port-5001 mapping in `.replit`.
It was left untouched while validation ran. This target drift does not erase
the browser failures and must not be represented as the run's only problem.

### Required failure isolation

After re-guarding revision 2, the two failing cases were each retried through
the supported `browser-tests` selector, sequentially against disposable local
databases. Managed validation workflows were observed not started; no
competing validation process was found. No production queue was accessed.

| Case selector | Run | Observed result |
| --- | --- | --- |
| `tests/mobile-photo-upload.spec.ts`, pattern `converts, uploads, registers once, and clears the durable queue` | `4637f647-2084-4e98-9df2-64bda28dad43` | FAIL; one selected/executed case, zero passed |
| `tests/multi-user-photo-concurrency.spec.ts`, pattern `two collaborators overlap Mobile Flow uploads and preserve shared photo and pin state` | `e53b09e2-6f16-4057-b09f-96ea686e16dd` | FAIL; one selected/executed case, zero passed |

Both isolated runs recorded unchanged source fingerprints
`89378f8b034a2bd2ac1d3b6f050c7b49d14e5af08c26596d628c31c6f7191e4d`
at HEAD `e540426143a3e320f0882fddd45bbfd1c56ec26d`, and confirmed cleanup.
Their structured reporter records case failures but omits assertion errors.
Therefore these runs establish that both cases independently failed on
stable inputs, **not** that the exact extra-request assertion or its cause
was reproduced. No test failure has been waived or classified pre-existing.
The batch shell's final exit code 0 only reflects its final status-printing
command; both diagnostic commands exited 1.

### R1/R2/R3 disposition and next action

- **R1:** The limiter/key/window/header observations and the explicit limit on
  deployed-revision attribution above remain the investigation's evidence.
  This rerun adds no production request or account-specific attribution.
- **R2:** The earlier admitted controlled-429 and lost-registration-response
  diagnostic remains separate evidence of identity/queue preservation.
  The new full-suite failures concern extra direct-upload requests in other
  queue/concurrency cases; they are not proof of a production 429 cause or
  duplicate photo registration.
- **R3:** The verified early-retry defect and narrowly scoped cooldown repair
  proposal above remain unchanged. Current validation additionally exposes
  two unresolved browser-case failures. Their cause is not established by
  the request counts alone. A targeted next investigation should retain the
  existing exact-count assertions, capture each direct request's status and
  queue ownership timing, and distinguish a legitimate failed-request retry
  from overlapping queue consumers before proposing any repair.

**Next action:** obtain separate authorization for any application repair
identified by that investigation, then rerun the same admitted full
`test-heavy` workload from settled inputs. Do not increase the limiter,
relax the request-count assertions, waive failures or recover the original
pending photo under this task. No application behavior, retry policy,
authentication, production data or original-device queue was changed.

This is a documentation-only addition after the recorded runs; its new bytes
were not included in their fingerprints. The public preview rendered the
logged-out landing page, not the signed-in upload UI.

## Owner-directed administrative closure

**completionMode: owner_direction**

The owner explicitly directed: “End this task without validation. Then rewrite
the plan, making sure it includes all required elements, though MAKE SURE it is
NOT dependent on any other task. Then present a new task based on that plan.
Then surface that new task.”

Close this investigation administratively without further validation. This is
not a successful test run: the full-tier INCOMPLETE result and isolated FAIL
results above remain unchanged. No failure is waived or reclassified.
The independently reviewable repair draft will own diagnosis and repair of
both failing upload cases and its own admission, fixtures, regression guards
and validation; it must not depend on this investigation or another task.

## Task 1271 — Shared photo upload cooldown repair

This revision-bound delivery is separate from the closed investigation above.
The investigation's no-repair direction applied to that task; this repair was
authorized and admitted independently.

- **Local admission:** task `73fa2f91-9b4a-4b96-a057-88c0e5cb7a97`, revision 1.
- **Sealed plan hash:** `b6020eb2d437fbf0dd867df382fe57b41c6f5ffe64a6b5cc5d69dae816721289`.
- **Regression Guard pin:** `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- **Implementation target:** owner-scoped cooldown persistence and atomic photo claims in
  `client/src/lib/offlineQueue.ts`; foreground handling and waiting guidance in
  `client/src/pages/session/MobileCaptureView.tsx`; background retries continue
  through `client/src/hooks/use-network-status.ts` and the shared queue claim.
- **R1 case:** `tests/mobile-photo-upload.spec.ts` — “shares a durable 429 cooldown
  across both photo consumers and reload.” A controlled 429 with
  `Retry-After: 120` is followed by a reload, reconnect event and controlled
  background sweeps; same-owner claims and direct requests remain blocked up to
  the stored deadline, while another owner's claim is not blocked.
- **R2 case:** the same browser case checks retained queue bytes, registration
  key and uploaded-object-path field, visible saved-photo waiting guidance, and
  exactly one eventual photo registration using the original key.
- **Header parsing/fallback coverage:** `client/src/lib/__tests__/uploadBackoff.test.ts`
  exercises delta seconds, HTTP dates, invalid/missing guidance and bounded waits.
- **Focused diagnostic:** `fc316186-c779-4e91-bbda-7ff684d8a7ea` passed the selected
  browser case; as a filtered run it is **INCOMPLETE**, not full-tier evidence.
  Earlier diagnostic `9168c91e-c399-498a-9aa0-e1eb3cd48fea` failed because the
  test expected an expired cooldown value to remain active at the deadline.
  The assertion was corrected to compare retained photo identity at that point;
  no product behavior was waived or classified as pre-existing.
- **Full bound `test-heavy`: PASS.** Run `a1b77698-5d4f-404b-9e9e-d6fdb86163ae`
  finished on 2026-12-01 at 01:50:39 UTC after 1,699,763 ms. All 19 registered
  steps passed, including the cooldown guard; browser results were 234 passed
  and 2 skipped. Local Chromium and mobile Chromium ran; WebKit remains CI-only,
  so this is not a full browser-matrix claim.
- **Exact command:** `env -u REPLIT_DEV_DOMAIN TASK_ID=73fa2f91-9b4a-4b96-a057-88c0e5cb7a97 TASK_PLAN_FILE=.local/tasks/73fa2f91-9b4a-4b96-a057-88c0e5cb7a97.md npm run gate:run -- --tier test-heavy`.
- **Tested target:** base HEAD `b2a889c1162d4ec60d94be88f3e688e75a25109d`,
  with implementation changes captured by files hash
  `199e22b31f37e02e9aecf6914b691668c83a5c765a4d83e5911db78dc17ef845`.
  The ending target matched exactly and cleanup was confirmed.
- **Durable result:** `docs/validation/unified-registry-v2/objects/5e/5ec0df46538c94c0371ea61110e9fef48d452a1f3e22b2129cf99c43b23b6daf.json`.
  This result paragraph is a documentation-only addition after validation; its
  bytes were not part of the tested fingerprint. No executable inputs changed.
- **Independent verification:** not selected.

No server limit, proxy/auth behavior, production upload, original device queue,
Test 003 recovery or entry-recovery timer was changed.
