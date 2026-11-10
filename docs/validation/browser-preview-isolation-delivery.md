# Browser validation / development preview isolation

## Scope and admission

Assigned native task: 1129. Local admitted task:
`5c3777f4-f2e8-4522-b9bf-c22fa5368eac`, revision 1,
plan hash `365bfcf1dbb9d9b99a1c132c6697f953648d2168e354fcd845287a76a7f1b339`.
The exact plan/specification is retained by the existing partitioned registry;
the local restored plan is `.local/tasks/5c3777f4-f2e8-4522-b9bf-c22fa5368eac.md`.

Unified contract:
`5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
Regression Guard contract:
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
Classification: material reliability/lifecycle/configuration repair; normal
recurrence-guard form. Independent verification was not selected.

The initial implementation and direct checks mistakenly preceded execution
admission. A direct heavy run completed with 146 passing, 12 failing and 2 skipped
browser cases; offline fixture failures included “WebSocket closed without
opened.” It is not task-bound validation and is not a PASS or a baseline.
No original failure was classified as pre-existing. The first foreground attempt
was unobserved past typechecking and cannot count as completed validation.

Affected work paused after finding the admission gap. The direct run finished
and released its validation resource; only the environment's infrastructure
Node process remained. Managed validation workflows were not running.
The existing supported `gate:draft`, `gate:new` and `gate:guard` routes then
prepared/admitted the unchanged approved scope and bound exactly `test-heavy`.
Guard result: ADMITTED, revision 1. This is prospective admission, not
retroactive authorization. Earlier changes were reassessed as within the
assigned routing repair and subsequent implementation/evidence use that plan.
No existing admissions, locks, sealed plans or active unrelated runs were removed.

## Implementation assessment

Retain the existing owned-process supervisor, database isolation, tier workloads
and explicit validation workflows. Simplify routing, with no new service or
locking system. Normal Run selects **Start application** rather than Project's
validation batch. Development startup remains `npm run dev` with the normal
environment and database.

Local isolated browser runs choose an OS-allocated local port or a validated
explicit override; all configured public preview bindings in `.replit` remain
excluded even when stopped. CI retains its configured PORT. An explicit local
TEST_BASE_URL must match its selected port. Isolated database runs reject remote
targets; direct Playwright configuration still supports explicit external
targets without launching a local server.

The runner checks target availability before any database work and again before
browser dispatch. Playwright also refuses existing servers, including a late
listener after the free-port observation. Its server starts directly under the
existing owned group rather than invoking development port reclamation.
Isolated application binds disable reusePort, so a bind race cannot share a
listener. No foreign process is signalled for routing repair.

Browser child PORT, baseURL, server environment and global setup agree on one
target. REPLIT_DEV_DOMAIN is removed only from the local browser command and
blanked for that command's server; parent settings and managed keys are unchanged.
The test dependency seam is an imported function argument, not an environment
override or an alternative CLI path.

## Requirement-to-delivery map

| Label | Failure / expected outcome | Delivered guard and detecting assertion | Evidence / disposition |
|---|---|---|---|
| R1 | Disposable database must never occupy public preview, stopped or running | `scripts/__tests__/browser-validation-lifecycle.test.mjs`: all configured preview ports rejected; real Playwright server lifecycle with inert normal/test database-response fixtures, preview running and stopped; browser gets isolated response and preview remains normal or free | Supervised unit-tests diagnostics; final evidence below |
| R2 | Never reuse normal or unrelated servers | Same file: conflicting/invalid/remote/mismatched overrides reject; occupied IPv4 and applicable IPv6 probes fail without closing listeners; real Playwright late-listener case rejects and the original HTTP server still responds | `reuseExistingServer:false` protects the free-port race; application `reusePort` disabled for isolated server; IPv6 may be unavailable locally |
| R3 | Ordinary Run starts normal application, validation still manual | Same file resolves Run's workflow body to `npm run dev`, rejects validation dispatch in that body, checks each canonical explicit tier command remains | No tier definition, workload or CI workflow change |
| R4 | Preserve cleanup and raw failures | Existing descendant cancellation test plus imported real runner with inert DB/process dependencies: setup failure 17, browser failure 23, cleanup failure nonzero, surviving groups retain DB, occupied targets create no DB or subprocess; successful cleanup only after group result | Existing bounded group and database cleanup retained; no account/data bypass |

The original behavior is a negative control: selecting the inherited preview
PORT fails the all-public-port assertions and makes the fixture browser return
the normal response rather than isolated response; enabling reuse makes the
late-listener test succeed incorrectly. Static source checks alone are not the
isolation proof: the tests run the actual config and Playwright ownership engine.
No live unsafe behavior was reintroduced for a negative control.

## Validation and runtime observations

Bound tier: `test-heavy`, unchanged `docs/validation/manifest.json`.
Supported invocation:

```sh
TASK_ID=5c3777f4-f2e8-4522-b9bf-c22fa5368eac \
TASK_PLAN_FILE=.local/tasks/5c3777f4-f2e8-4522-b9bf-c22fa5368eac.md \
npm run gate:run -- --tier test-heavy
```

Runtime diagnostics use the same context and tier with
`--step unit-tests --file scripts/__tests__/browser-validation-lifecycle.test.mjs`.
A successful filtered diagnostic is still INCOMPLETE overall, not full-tier PASS.
The partitioned registry retains actual run IDs, target hashes, case outcomes,
supervision, cleanup and full-tier results.

Initial post-admission diagnostic: 21 passed, one skipped (no local IPv6
loopback), diagnostic SUCCEEDED, overall INCOMPLETE by design. Final consecutive
observations and full-tier outcome will be recorded after dispatch; this document
does not claim planned runs have passed.

The first bound full run (`fa0c5565-da0e-45f7-a684-a54a44bde481`)
failed in release-schema-contract, not browser execution. A supervised
same-tier file diagnostic (`bc416326-7c09-4b34-84a5-7f816a426991`) identified
two task-caused compatibility assertions: the static database-boundary check
expected pre-injection call names, and discovery invoked ordinary configuration
using the now-denied preview target. The contract checks now assert the default
database dependency bindings as well as call ordering, and discovery explicitly
selects a non-preview target. Actual behavioral runner tests continue to prove
database ordering/retention. These were repaired as regressions; neither was
ignored or added to the baseline. Earlier passing lifecycle observations predate
this test-only correction, so final consecutive observations are renewed below.

The next bound run (`16c7b59f-9b4f-47bc-b052-ceb06eabf48f`) passed those
contracts and stopped in typecheck: the new `.mjs` target helper lacked its
TypeScript declaration. A colocated `.d.mts` now defines the public target
contract, matching the existing browser coverage helper convention. This is a
task-caused compiler failure, not a baseline or a skipped check.

Local enabled browser matrix is Chromium and mobile Chromium. Mobile WebKit
remains CI-only unless explicitly enabled, so no local full-matrix claim.
Baseline catalog was inspected successfully and contains no records.

## Preview and authenticated verification

Restore the named **Start application** managed service only after conflicting
work ends; verify routed health and normal database environment without exposing
connection values. An unauthenticated screenshot cannot verify the Admin's
protected screen. Authenticated Admin preview remains **UNVERIFIED** unless
the owner supplies confirmation; no approval, role, identity or existing data
changes are authorized or performed.

Observed before final dispatch: named Start application started successfully
after the independent validation run ended, with the development supervisor and
server on public port 5000. Routed `/api/healthz` returned HTTP 200,
`application/json`, `{"ok":true}`. Normal startup uses the inherited workspace
database rather than the wrapper's child-only temporary-database override.
The owner has been asked to confirm the signed-in Admin screen.

## Final observed delivery

**Local result: PASS**, subject to the explicitly unverified authenticated
owner screen and CI-only coverage below. The native task completion callback
is separate from this local result.

Final consecutive isolation observations:

- `26348473-155c-4799-848a-6097fd173325`
- `0274420c-89d0-4a0a-9d45-ce83ea7f40d0`

Each had diagnostic outcome **SUCCEEDED**, 21 executed/passed cases, zero
failures, and one skipped IPv6-only case (this host lacks IPv6 loopback and
`/proc/net/tcp6`). Both retained identical before/after target files hash
`e780bbdd7ca99c05e3f9db74800c1cb0b6dbafc2ebb2652ad6722cc3b04b6344`.
They ran sequentially without manual port/process/lock intervention. Each
includes actual Playwright requests against owned fixtures with the simulated
preview running and stopped, and late occupied-target rejection. Their
overall INCOMPLETE states are the supported filtered-diagnostic convention,
not a claim of full-tier completion.

Full assigned bound run:
`94ce5ad3-5423-4b64-9a63-09005e47f80e`, revision 1, **PASS**.
All 19 manifest steps passed, with zero timeout/interruption and confirmed
owned cleanup. Browser outcome: **158 passed, 2 skipped**, approximately
13.2 minutes. The before/after files hash equals the two observations above.
The run evidence and case reports are retained by the existing registry and
`.local/failure-gate-unified/runs/` mechanism; the sealed workload hash is
`47aef38ccbaca05f4a89e0dec8244608be4b4dec17049de8e31c3444a93af9e1`.
Mobile WebKit was not executed locally; it remains CI-only. No remote CI
execution is claimed. An attempted typecheck-only diagnostic was correctly
denied because only registered test-kind steps support that route; no workload
ran under that denied request. The subsequent full run passed typecheck.

During the full browser step, read-only process/socket inspection showed the
normal managed application's server listening on port 5000 and the test-owned
server on port 44821. The normal proxied health endpoint continued to return
HTTP 200 and `{"ok":true}`. After full-tier cleanup, only the named normal
application's npm/supervisor/server descendants remained; the browser server
and browser processes were gone. Final routed health again returned HTTP 200,
JSON, `{"ok":true}`. No extra restart or manual cleanup was needed.

The unauthenticated screenshot rendered the Master Reel Counter landing page,
with Vite connected. That proves visible public preview, not signed-in Admin
access. The owner confirmation request remains unanswered at this handoff;
authenticated Admin verification is **UNVERIFIED**, as permitted by the plan.
Normal-database routing was established from the managed normal startup and
child-only wrapper override; no existing account rows were changed or promoted.

`gate:merge-guard`: READY, preserving all 70 identities/tombstones and 126
registry objects at the observed point. `git diff --check`: clean.
This final section is a post-run documentation-only update; executable code,
tests, configuration, plan and workload have not changed since the passing
snapshot. Earlier failures and admission timing remain recorded above.

Separate follow-up drafts were published for shared browser-login fixture
coordination and signal-during-cleanup recurrence coverage. Neither substitutes
for required current-scope delivery or grants execution admission.
