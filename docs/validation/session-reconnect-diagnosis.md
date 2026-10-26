# Session reconnect investigation

## Assessment

**Incident diagnosis: BLOCKED — authenticated incident browser unavailable.**
The actual close code/reason, upgrade result, inbound authorization frames and
room membership of the reported session 13 connection have not been captured.
Do not claim that this incident has been reproduced, fixed or recovered.

**Source finding: supported authentication adapter incompatibility.**
The checked-out adapter supplies an object where the installed Clerk Express
SDK requires a branded callable. This is a concrete failure path, not proof of
which path the user's historical connection took. No repair was implemented.

## Revision and scope

- Inspected source HEAD: `36573eb4664f34a90b4144210c344dd2ec234a22`.
- Local identity: `96d5c81c-fa93-4e57-9c3e-a41f4cc1b315`, sealed revision 1,
  native assignment 1026; plan is `.local/tasks/96d5c81c-fa93-4e57-9c3e-a41f4cc1b315.md`.
- Specification: `docs/validation/session-reconnect-diagnostic-spec.json`;
  spec hash `c3e8161443782c156b2fda2674dc76f123e942419bab41d18e5df7b319a99202`.
- Full Unified contract:
  `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Full Regression Guard contract:
  `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: excluded, non-material internal diagnosis/documentation.
  No application, test, session data, authentication settings or access-policy
  changes; no service restart, browser-storage clearing or live fault injection.
- Separate independent verification: **not selected**.

The complete package pins and snapshots were checked by the actual gate
implementation. Its in-memory SQLite dependency probe succeeded. Baseline catalog
schemaVersion 1 has no records. No prior matching local admission was found.
The first provisioning attempt rejected a missing exclusion category before
reserving an identity; the corrected spec uses the supported `internal` category.
The same stable claim was reused. Provisioning sealed one identity and
`gate:guard --tier test-heavy` returned `ADMITTED` at revision 1.
This is local plan validity, not incident reproduction or validation PASS.

## Sanitized runtime evidence

### E1 — inherited application log

Source: `.local/state/workflow-logs/CvYf8ZzPQaE1UKaS8B6VQ/start_application.shell.exec.0`.
SHA-256: `7025dabe5ba6e001f38f7bc457555ae1f9812509defbf08c91bded9f539bc5f1`.
The file contains 2,577 lines. Metadata-only extraction found 2,530 matching
session-13 GET records between 03:23:16 AM and 03:35:03 AM, all HTTP 200:

| Endpoint suffix | Count |
|---|---:|
| session root | 283 |
| entries | 565 |
| photos | 567 |
| pins | 566 |
| active-tasks | 315 |
| review-responses | 234 |

For example, at 03:23:18 AM the session root, entries, pins, photos,
review-responses and active-tasks all returned 200, followed by another root
read at 03:23:20 AM. Bodies, request identifiers and user details are omitted.
These repeated reads are compatible with cache invalidation, but do not prove
a WebSocket open/close cycle: polling, refetches and multiple clients can also
produce reads. The log has no matching authentication-close or room-processing
diagnostic text. The server does not log most socket closure branches, so this
absence does **not** exonerate them.

### E2 — execution-copy availability

At inspection on 2026-10-26, supported workflow discovery reported every
configured workflow `not_started`; `Start application` had no open ports.
The local listener inventory likewise had no application listener on 5000/5001.
These observations describe this isolated task copy, not the user's original
preview. No attempt was made to stop or restart that preview.

The capture browser cannot inherit the user's sign-in. An old test storage-state
file is not an authorized incident browser and was not read or reused. Creating
a disposable test identity does not grant access to session 13 and cannot
establish what happened in the original browser. Required incident observations
are therefore unavailable here.

## Source trace and boundary discrimination

### E3 — deterministic SDK contract mismatch

Installed versions inspected via package metadata: `@clerk/express` **2.1.67**
and `@clerk/backend` **3.17.2**.

1. `server/replit_integrations/auth/replitAuth.ts:256-273` invokes
   `authenticateRequest`, assigns `(req as any).auth = state.toAuth()`, then
   calls `resolveIdentity(req)`.
2. `resolveIdentity` calls `clerkIdentity`; its first operation at line 172
   is `getAuth(req)`.
3. The installed `@clerk/express/dist/index.js` `getAuth` first requires
   `requestHasAuthObject(req)`. The installed `utils-DslQMtJJ.js` requires
   `typeof req.auth === "function"` and the Clerk symbol brand.
4. A plain AuthObject fails that check. Thus, if authentication resolves with
   its normal AuthObject, this adapter rejects before local identity resolution,
   account admission and room join. `server/routes.ts:7150-7152` catches the
   rejection without logging the exception and closes 1008,
   **"Authentication required"**. No terminal authorization frame is sent by
   that catch.
5. Ordinary HTTP requests use Clerk middleware's decorated callable instead.
   Successful HTTP reads therefore do not contradict this socket-only defect.
   Existing test auth helpers at `server/__tests__/routes.test.ts:557` already
   model a branded callable, not the adapter's plain object.

This conclusion follows from the exact caller and installed consumer contracts.
No synthetic execution of this mismatch or authenticated socket close is claimed.
The checkout's supported diagnostic dispatcher accepts registered test steps
and selected existing workload files, not arbitrary new capture programs.
No application/test changes or unguarded ad-hoc fixture were used to manufacture
runtime evidence.

### E4 — reconnect amplification and indicator ownership

`client/src/hooks/use-websocket.ts:118-162` marks connected, resets the delay to
1,000 ms, marks prior success and invalidates six session caches on transport
open. It sends `join` before the server's asynchronous authentication completes.
`joined` is emitted only after admission by
`server/realtime-authorization.ts:269-325`; the hook has no `joined` readiness
transition. A later authentication close can therefore appear to have recovered
briefly without ever joining, then retry at roughly 1–1.5 seconds, not increasing
backoff, with repeated refreshes on subsequent opens.

`onclose` checks the captured connection generation and teardown flag, then
sets `reconnecting`. It discards the close event metadata. SessionWorkspace
creates the countdown and publishes it to context; NetworkStatusIndicator shows
that context only when it is `reconnecting`. Unmount resets the context.
These source facts explain a reachable indicator loop but cannot distinguish
this incident from stale UI state without a timestamped browser trace.

Generation checks protect `onclose`; `onopen` and `onmessage` are not similarly
guarded. Manual retry creates another socket without closing the existing one.
These are possible amplification paths, not observed overlapping sockets.
No unrelated manual-retry repair is recommended as the incident fix.

| Boundary | Signature to capture | Current status |
|---|---|---|
| Upgrade/capacity | No open; HTTP 503, or proxy failure/1006 | Unverified; total/pending limits are 128/32 |
| Initial authentication | Open then 1008 "Authentication required" or "Authentication timed out" | SDK mismatch supported by source; incident signature unobserved; timeout is 5 s |
| Per-user capacity | Error frame then 1013 "Connection limit reached" | Unverified; per-user limit 8 |
| Account admission | `authorization_changed`, then 1008 | Unverified; terminal outcomes normally stop client retries |
| Room join | `joined` plus `presence`, or `denied_join` plus 1008 | Unverified; HTTP 200 is not a room-membership acknowledgment |
| Heartbeat | Joined first, then missing pong; native ping every 20 s, client ping 25 s / silence timeout 45 s | Unverified |
| Revalidation | Closure around 10 minutes; "Session expired" or authorization change | Unverified; not the same as initial auth |
| Client lifecycle | Per-socket generations, active count, indicator timestamps | Stale indicator/overlap unverified |

## Requirement-to-delivery handoff

| Requirement | Actual delivery | Status / remaining gap |
|---|---|---|
| R1: observed failure boundary | E1/E2 metadata, E3 exact incompatible authentication contracts; discrimination table | **BLOCKED** for incident: no authenticated browser close/upgrade/frame capture |
| R2: retry/indicator correlation | E4 traces transport-ready versus joined-ready, delay reset, refreshes and countdown/context ownership | **SUPPORTED** source mechanism; **UNVERIFIED** incident correlation, stale state and overlapping sockets |
| R3: repair and detecting recurrence assertion | Narrow recommendation and planned scenarios below | **SUPPORTED** source-based recommendation; runtime incident repair/recovery **UNVERIFIED** |

## Recommendation and next capture

Do not change authentication settings, weaken room authorization, increase
connection limits or redesign heartbeat based on these logs.

The narrow source-backed repair candidate is the authentication adapter boundary:
resolve the already verified Clerk AuthObject through a shared identity resolver,
or use the SDK-supported request decoration path, rather than assigning a plain
object and calling a helper that requires middleware decoration. Preserve the
same canonical account binding, approval checks and session-room checks. Do not
hardcode the SDK's internal symbol as a production workaround. A separate approved
implementation should choose the public API and include recurrence coverage.

Before attributing that repair to the reported incident, capture one authorized
browser connected to the original preview at `/session/13`, without modifying
records, clearing storage, forcing disconnects or pressing Retry now. For up to
60 seconds record only monotonic timestamp, anonymous connection generation,
`/ws` upgrade status, open/close code and bounded sanitized reason, inbound
message **type** and authorization **outcome**, presence of a `joined`
acknowledgment, retry countdown and concurrent socket count. Never export
cookies, Authorization headers, JWTs, full URLs with query strings, message
bodies or a raw HAR. Pair with bounded stage-only server evidence if already
available; adding temporary server diagnostics would require separate approval.

Expected distinguishing reproduction: transport open → join sent → 1008
"Authentication required", no joined/presence, approximately base-delay retries
and repeated session refreshes. That sequence would link E3/E4 to the incident.
If capture instead shows no successful upgrade, joined-plus-heartbeat failure,
terminal denied join, or old-generation callbacks, follow that evidenced
boundary rather than applying the auth candidate speculatively.

### Planned regression scenarios (not delivered tests)

1. **Server adapter + real room boundary:** disposable authenticated approved
   account with owned disposable session; perform a real `/ws` upgrade using
   normal authentication, send join, require `joined` for that exact session
   and presence, then pong. Assert no 1008 authentication-required close.
   Include signed-out and denied-room controls that do not grant membership.
   Location: `server/__tests__/routes.test.ts` or a focused adapter integration
   case included in its canonical workload; mocks must not bypass the adapter.
2. **Browser recovery across actual server auth:** in `tests/mobile-layout.spec.ts`
   (or a focused registered browser spec), use only a disposable session.
   Observe joined, deliberately close only its test-owned socket, allow a real
   reauthentication/rejoin, assert exactly one active app socket, fresh presence,
   disappearing reconnect UI and no continuing refresh loop after recovery.
   Existing countdown test intentionally rejects later connections and does
   not assert recovery; the denied-join test mocks a terminal frame.
3. **Conditional client-readiness repair:** if separately approved, require
   repeated opens followed by pre-join closes not to count as application
   recovery or repeatedly invalidate session caches; only a current-generation
   `joined` for the intended session may do so. Assert obsolete callbacks cannot
   change the current indicator. This is secondary hardening, not a substitute
   for fixing or proving the primary failure.

## Validation record

Bound command: `TASK_ID=96d5c81c-fa93-4e57-9c3e-a41f4cc1b315
TASK_PLAN_FILE=.local/tasks/96d5c81c-fa93-4e57-9c3e-a41f4cc1b315.md
npm run gate:run -- --id 96d5c81c-fa93-4e57-9c3e-a41f4cc1b315 --tier test-heavy`.

Actual terminal outcomes, exact target fingerprints, observations and unreached
steps belong to this identity's immutable run records in
`docs/validation/unified-registry.json` and the generated
`.local/failure-gate-unified/runs/` evidence. Consult those records rather than
treating this command line as a claim it passed. Whole-tier validation and any
supported isolated diagnostics remain separate from incident diagnosis; an
existing-suite PASS would not establish recovery of session 13. Any failed or
unavailable required check must be reported explicitly at delivery.

### Observed bound-run outcome

Run `daee3d46-b44f-47a7-973b-3803eb55675f` finished **FAIL** at
2026-10-26T03:54:47.905Z. It reached all 19 steps. The first 18 passed;
`browser-tests` exited 1 (523,417 ms), with 49 passed, 36 failed, 2 skipped
and 1 not run. No step timed out. Before/after target fingerprints agreed:
`04c523bb050fa3782eca45d4697f41ea29c9da8b98005ee2eda09e5e8a7c12b6`.
Plan hash: `89f999b9e495571b76f2dff12d14c8452948ef5b7d454ed9fe88d93fbcde02ee`.
Workload hash: `b97e7282b502b201b5dbce053c829127ef14266c924b0389eaf253ecbcd358a5`.

The retained browser output excerpt shows `createSession failed: 403
{"message":"pending_approval"}` in late mobile cases, before socket admission.
It also enumerates failures across upload, offline queue, pin, review, scan,
cleanup, undo and validation tests. Do not infer that every failure has the
same cause: the bounded excerpt does not contain every original assertion.
Case-specific context is in ignored
`test-results/playwright-artifacts/*/error-context.md`; do not commit raw
browser artifacts or authentication state.

These unlisted failures are **not waived or classified as pre-existing**.
A guarded isolated diagnostic of
`tests/photo-upload.spec.ts` / pattern `missing body` is the selected follow-up
observation under this same task and tier, not a second full-tier validation
or a repair. Its terminal evidence is recorded separately in the same registry.
No passing isolated outcome can replace the failed bound run.

A later `/session/13` capture also returned `ERR_CONNECTION_REFUSED` on port
5000 after the test-owned browser server had exited. This does not establish
the state of the user's original preview or authenticated session.

Follow-up proposals cover the adapter repair and real browser rejoin coverage;
they are not approved implementation or delivered fixes. The report's terminal
incident assessment remains **BLOCKED**, independently of the failed suite.

### Isolated diagnostic and provided preview URL

Diagnostic `6ce471a3-5ffb-4192-923d-f5490a3d4854` selected exactly one Chromium
case in `tests/photo-upload.spec.ts`: "missing body (no Content-Type) returns
400 not 500". It executed and **passed**. The diagnostic outcome is `SUCCEEDED`;
the gate correctly records **INCOMPLETE**, because a filtered diagnostic cannot
satisfy full-tier validation. Before/after diagnostic target fingerprints agreed:
`cedf8a2c22799d5c281095762331ed9224b7512795d306a84c4037105fff4b25`.
It finished at 2026-10-26T03:57:17.997Z, with complete owned-process cleanup.
This establishes intermittency/context sensitivity for that selected failure
only; it does not identify its cause or classify the other 35 failures.
The full-tier **FAIL** remains unresolved; no baselines were added.

In response to the user's request to check the preview they had open, one
unauthenticated bounded GET to that exact supplied preview origin returned
**HTTP 502**, with no redirect. No response bodies, credentials or origin
identifiers are retained here. Unlike the local capture refusal, this is
evidence that the supplied preview URL itself was unavailable at that moment.
It does not establish its historical WebSocket failure boundary.

Only this diagnostic report and project-memory guidance changed after the
workload snapshots; application code, dependencies, tests and validation policy
were unchanged. Results above certify only their recorded targets, never a new
full-tier PASS. Delivery is a completed read-only investigation with explicit
incident blocker and failed validation, **not** a successful repair.
