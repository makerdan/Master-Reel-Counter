# Room admission recovery delivery

## Current delivery state

- Implementation: delivered in the working tree; no server/authentication repair.
- R1/R2/R3 detecting coverage: **PASS** in the complete revision-2 bound run,
  including all 14 mobile/admission file cases and the dependent photo retry case.
- Required validation: **PASS**. All 19 steps; browser suite 96 passed, two
  preconfigured opt-in cases skipped. Earlier failures remain recorded, not waived.
- Native task: ready for completion; the native completion callback owns the final
  status. A local validation PASS does not itself claim native Done.

## Governing scope

Native task 1029; local admission `ee52cbb6-88f4-49fe-b0cd-6e9fc88d794a`,
revision 2, claim `native-1029-confirm-room-admission`.
Agent-first `gate:guard -- --tier test-heavy` returned ADMITTED before application
or test edits. Sealed plan and complete specification remain in the registry and
environment-local task archive; this handoff is outside that seal.

Unified contract:
`5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
Regression Guard contract:
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
Normal form, material recovery, synchronization and lifecycle repair.
The baseline catalog is schemaVersion 1 with no records. A passing retry does
not establish pre-existing provenance.

Only the client hook and browser regression fixtures change application behavior
or tests. Server authentication, room permissions and protocol remain unchanged.
No real sessions, schema, deployment, auth configuration or unrelated manual-retry
redesign is included. Separate independent verification was not selected.

## Implementation boundary

`client/src/hooks/use-websocket.ts` sends join directly at transport open.
Only the first numeric, exact-room `joined` on the current open socket admits it.
Initial attempts remain connecting; recovery remains reconnecting. Backoff keeps
the existing base, jitter and 30-second cap until admission resets it. Readmission
alone runs the existing six invalidations and refresh indicator.

Room sends remain buffered (maximum 20, in order) until admission. Ping and join
are transport controls and bypass that queue. Pre-admission room frames cannot
invalidate caches. A 15-second connection-owned admission deadline starts when
the attempt is constructed, so neither a stalled opening nor endless pongs extend
it. Admission, close, denial, supersession and effect teardown clean owned timers.
Socket identity, room identity, terminal and closed guards reject obsolete work;
session changes clear queued frames and reset admission history for the new room.
Expired authentication keeps the existing sign-in redirect.

## Requirement-to-test map

All cases below live in `tests/mobile-layout.spec.ts` and execute the production
hook in a disposable browser document with controlled socket callbacks and
Playwright time. They do not simulate successful backend authentication.
The hook harness records actual query-client invalidation calls, not HTTP request
counts, so polling is excluded. Existing page fixtures retain per-page WebSocket
mock compatibility setup. Fixture teardown unmounts the root.

| Requirement | Actual cases / detecting assertions | Old-behavior detection |
|---|---|---|
| R1 | `R1 initial admission retains exponential backoff through transport opens` and `R1 readmission retains exponential backoff through transport opens`: open, pong, presence and wrong-room joined leave connecting/reconnecting, with zero refresh calls. Repeated closes require exact virtual waits through doubling and the cap; matching joined restores connected and the next retry uses the base. `R1 jitter is retained and capped before admission` checks positive jitter and cap with deterministic random input. | Transport-open success would immediately fail the state/refresh checks and repeated delay assertions. |
| R2 | `R2 matching joined alone flushes bounded ordered messages and refreshes once on readmission`: queue before and after open; pong, presence, sync and string/wrong-room acknowledgements have no success effects. Initial joined flushes in order without refresh. Readmission flushes exactly 20 ordered frames, records exactly the existing six invalidations and clears refreshing after two seconds. Duplicate and saved obsolete-socket joined do not repeat effects. | The former open handler released queued frames and refreshed before admission; both assertions detect it directly. |
| R3 | `R3 pongs cannot extend admission and successful admission cancels its deadline`: pongs during a 15-second stall still cause close, the next failure retains accumulated delay, successful admission cancels the deadline and ping remains functional. `R3 terminal denial clears admission, retries and buffered sends` advances 90 seconds without another attempt or room send. `R3 expired authentication retains sign-in navigation without retry` checks the redirect destination. | Old behavior had no heartbeat-independent admission deadline or admission send barrier. |
| R3 | `R3 navigation and unmount reject obsolete open, message, error and close callbacks`: old acknowledgements/denials/open/error/close cannot change the next room, refresh it or replay old buffered data; null session and unmount remain inactive through 90 seconds. `R3 supersession and teardown cancel pending admission and retry timers` verifies supersession closes the old socket and unmount cancels pending admission. `R3 navigation during retry cancels it and rejects the previous room sender` covers a queued retry, retained old sender, new-room ordered sends and unmount during another queued retry. | Original callbacks other than close were unguarded, and queued data/history were not isolated on room changes. |
| Visible UI | `WS reconnect countdown banner is visible on mobile` now establishes explicit mocked joined before dropping transport. `denied join shows an access outcome without reconnecting` retains the page-level denial assertion. | The fixture no longer mistakes transport opening for admission or relies on the separately scoped server-auth repair. |
| Dependent fixture | `tests/photo-upload.spec.ts` / `photo mode reuses its registration key after a lost confirmation` explicitly supplies joined and post-commit photo sync. Original real HTTP, lost confirmation, counter, identical retry keys, one upload and one persisted photo assertions remain. | Removes dependency on the invalid pre-admission cache refresh without weakening the registration/idempotency contract; not server-auth evidence. |

## Validation route and revision binding

The assigned tier is `test-heavy`, defined by `docs/validation/manifest.json`,
900000 ms budget. `browser-tests` includes this file, alongside typecheck, unit
tests and the remaining registered workloads. Other tiers are not substitutes.

Supported invocation:

```sh
TASK_ID=ee52cbb6-88f4-49fe-b0cd-6e9fc88d794a \
TASK_PLAN_FILE=.local/tasks/ee52cbb6-88f4-49fe-b0cd-6e9fc88d794a.md \
npm run gate:run -- --id ee52cbb6-88f4-49fe-b0cd-6e9fc88d794a --tier test-heavy
```

The registry's append-only runs under this identity carry actual source target,
plan hash, workload hash, observations, skipped/not-reached steps, result and
evidence paths. Those records, not this planned map, determine observed results.
Filtered diagnostics retain INCOMPLETE status and cannot satisfy full validation.
Do not infer PASS from a case's presence or from independent workflow output.
Local browser coverage excludes CI-only WebKit unless explicitly enabled; report
the actual enabled matrix without claiming full cross-browser coverage.

Initial diagnostic `9953dc49-fa1d-48c4-88b8-be295aa80989` was interrupted after the
isolated document failed to load dependencies from a root-relative node_modules
URL. It did not reach the hook assertions. Typecheck completed. Owned cleanup was
confirmed. The gate also recorded target drift while pre-existing workflows ran.
The corrected fixture uses Vite's module-ID route and the CommonJS default export
for ReactDOM. This is a fixture correction, not a pre-existing baseline or PASS.

Diagnostic `7e73e46e-e1a0-4f5e-abb3-d1efca560dce` executed all 14 file cases:
12 passed, two failed, no skipped/cancelled cases, unchanged source target.
Countdown failed because a client-originated close in a fully mocked route did
not supply the browser close event; it now uses a server-originated close after
observed browser admission. The admission-deadline fixture included setup time
before pausing its clock; it now pauses before hook construction. Both detecting
assertions remain intact. This FAIL is retained, not baseline-ignored.

Full bound run `93a21648-3248-4929-ba42-ae08ec0f2f7b` completed with **FAIL**:
all 18 non-browser steps passed; browser suite had 94 passed, two failed, two
skipped. Source target remained unchanged. All controlled hook admission cases
passed, including the corrected deadline test. The remaining countdown fixture
failed because its native-socket wrapper could track Vite's socket instead of
the routed session socket. The final fixture removes that wrapper and uses a
post-joined room-sync/cache-refresh barrier before a server-originated close.
The additional failure is `tests/photo-upload.spec.ts` / `photo mode reuses its
registration key after a lost confirmation`: the first committed-but-aborted
response leaves `text-photo-counter` absent. No baseline provenance or failure
waiver is claimed. Photo upload behavior has not been modified by this task.

Final mobile-file diagnostic `fb5538f8-f883-454f-9de4-cc4e273afedf` executed
14/14 cases successfully with no skips/cancellations. It is intentionally recorded
as **INCOMPLETE** by the gate because filtered execution cannot satisfy the full
bound tier. Its target was unchanged during execution:
`3ff65756eea62e23f0ff750820be861ad37eab863e1fa172455109b72d65ce2d`.
Source HEAD: `240728506cd414e417ef1af3f91316c43fdd0f91`.
Measured application/test SHA-256:

- `client/src/hooks/use-websocket.ts`:
  `31118cb219ba2faa19ca9edd5c99051abb19c3bb609cbebe69e0011a8ffb1d64`.
- `tests/mobile-layout.spec.ts`:
  `6d94e853e801997e997d0b5930191447b924653ac755b0d2712bdd73fa0ecd47`.

This results-only handoff update follows the measured run; it does not claim that
the updated document bytes were part of that earlier target.

Owner approved adapting the dependent photo registration retry fixture to explicit
mocked room admission/sync. Supported `gate:amend` sealed revision 2 with unchanged
heavy binding and empty baseline declarations; `gate:guard` returned ADMITTED
before the fixture edit. Original R1/R2/R3 application scope is unchanged. Revision
2 plan hash:
`5937e6cf17605dd764629e44f5c729765f8bb6445e9cab2a8fc6eae7bf21bc3b`.
The photo fixture sends joined for its requested room and normal photo sync only
after the real first HTTP POST returns committed success, before aborting that
response. All prior HTTP persistence, identical retry-key, one-upload, one-visible
photo and one-persisted-photo assertions are unchanged. The compatibility shim
is installed for this page as well. No photo upload application behavior was
changed. This is a fixture compatibility correction, not a server auth repair or
a baseline waiver; revision 1 evidence does not certify revision 2.

Revision-2 diagnostic `7d27792b-5152-404a-91c0-3dd0d5bdfbd0` executed that
photo retry case successfully (1/1, no skipped/cancelled cases), including
compiler checks. The gate correctly recorded **INCOMPLETE**, not full-tier PASS,
for this filtered run. Target remained unchanged:
`8d7a3667a5a7ab6307751f87dfe8ba41f7c851f9f3ae540d52a44c0d593de686`.
Revision-2 source HEAD is `a5d7992ba26c27e428b4a37fd059f2849c9ee398`.
The prior application and mobile test digests above are unchanged; the added photo
fixture digest is
`9dc121e064d310f7ed7f21be86435e2f0ff6ea16bbb828e807d936f561d479a3`.
This handoff update and restoration of an auto-removed `.replit` port-exposure
flag follow the diagnostic; the complete bound tier is rerun on the final input.

Full revision-2 run `63aa6aef-fe7f-4b98-a1f4-86d10e4bc344` completed all
18 non-browser checks successfully. Browser execution: 95 passed, two skipped,
one failed (`tests/clerk-sign-in-navigation.spec.ts` / `signed-out Settings entry
returns to protected Settings after form sign-in`, waiting for Clerk session at
line 71). All admission and photo retry cases passed. This failure is retained;
it is not classified as pre-existing or waived. No sign-in application or fixture
code has been changed for this task.

The gate recorded **INCOMPLETE** because the host automatically removed the
restored `exposeLocalhost` flag for inactive port 5001 during the run (mtime
05:28:31 UTC), changing the target from
`accf6f60c4233125221d7f736649f09089edaeb6630d7d25352752d50b7867f6`
to `5624a5b7715ae3aaa37aa87d61dec9342ed5c32795f03c522c5a64cbbb538f59`.
Application and test sources were unchanged during execution. The host-managed
inactive-port flag is left in its settled state before the new complete bound run;
port numbers, external mappings and run commands are unchanged. No failure
baseline is added. A passing subsequent run will not establish baseline provenance.

## Final observed result

Complete bound run `69fc6a77-4a5f-449c-bb2c-41befa254ffc`: **PASS**, admitted
revision 2, unchanged `test-heavy` binding and contract pins above. Started
2026-10-26 05:40:00 UTC; completed 05:51:26 UTC (686482 ms).
All 19 registered steps passed, including compiler, unit, browser, startup,
schema, security audit, storage, lifecycle, collision and contract checks.
Browser suite: **96 passed, two skipped, zero failed** on Chromium and mobile
Chromium. The two skips are existing opt-in pageview diagnostics in
`tests/pageview-rate-limit.spec.ts`; none is admission or photo retry coverage.
CI-only WebKit and real authenticated server recovery are not claimed.

Measured HEAD: `a5d7992ba26c27e428b4a37fd059f2849c9ee398`.
Before/after file fingerprint was identical:
`623f914fccf30e44a5f37ad919d5a87a1e32db2b4325ee0c9c6707dd95f7c7f1`.
Application and both test file digests recorded above are unchanged. Retrievable
evidence is in the append-only registry run and
`.local/failure-gate-unified/runs/69fc6a77-4a5f-449c-bb2c-41befa254ffc.jsonl`.
All R1/R2/R3 rows, visible reconnect/denial UI and the approved photo fixture row
are delivered and passed; no current requirement or guard is deferred.

The earlier Settings sign-in failure and this successful run show intermittency,
not pre-existing provenance. The earlier failed/incomplete runs remain in history;
no baseline record, weakening, ignored failure or sign-in repair was introduced.
This final results-only handoff update follows execution and does not claim its
own updated document bytes were part of that earlier measured target.

## Main-project synchronization

Completion synchronized onto the separately merged authentication repair
`9395f59f`. Conflicts were resolved by preserving both memory indexes, regenerating
the registry from complete records and validating append-only ancestry against
all three merge inputs, and retaining this task's approved explicit-admission
countdown fixture. The independent real-server admission case in
`tests/realtime-auth.spec.ts` and the authentication repair's server guards remain
intact; neither was replaced by a mock.

Rebased task HEAD before this results-only note:
`26072b0b`. All three application/test digests above match the passing run exactly.
The registry retains all 39 task records, both tasks' histories and the complete
revision-2 PASS. No task requirement, guard, scope or authentication policy was
changed by conflict resolution. The bound run above predates integration; native
completion validation/review against the rebased snapshot is reported separately
by the completion callback, not claimed by that earlier file fingerprint.

## Safety and limits

Read-only listener inventory found no app listener on 5000/5001 before diagnostic
dispatch. Existing validation workflows and the separate mockup service were
already active; none was stopped or restarted. Disposable browser databases and
owned child processes use the existing supervised lifecycle.

When the owner approved continuing after the scope question, automatic startup
had launched duplicate test workflows again. Using the owner's explicit approval
to stop the existing validation run, the managed test workflows were stopped and
the queued task-specific gate process acquired the resource normally. No unrelated
mockup service was stopped. The preview started by this task was stopped before
isolated browser validation so it could not route tests to the development DB.

After validation cleanup, the previously not-started `Start application` workflow
was started once. It became ready on port 5000; the public landing page rendered
in the required screenshot check. Its unauthenticated `/api/auth/user` returned
401 as expected. The screenshot did not verify signed-in session UI; the controlled
hook and authenticated mobile indicator tests above provide the scoped evidence.

Real authenticated WebSocket/server recovery is outside this client-only repair.
The separate authentication work listed in the assignment is not duplicated.
Controlled frames are not evidence that Clerk or production room authorization
works. Implementation delivery, bound-tier result and native task completion must
be reported separately. No deployment is performed.
