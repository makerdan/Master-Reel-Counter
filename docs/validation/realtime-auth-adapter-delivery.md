# Realtime authentication repair delivery

## Admitted scope and revision

- Native assignment: 1027; local identity: `1212a4d3-ddc0-46d8-b783-6dc4534a0841`,
  revision 1, plan SHA-256
  `c4dfbe50474ee0dab6b626898cf34f0f5f6c9a6cf09a666151a1d7626350f07f`.
- Unified contract: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
  Regression Guard: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
  Normal form; material existing authentication, identity and authorization behavior.
- Ordinary authorization is the active repair assignment. `gate:new --spec`
  reconciled the stable local claim and provisioned the identity above.
  `gate:guard --tier test-heavy` returned `ADMITTED` before application edits.
  Both current full-package pins were checked by those commands.
- Baseline catalog was readable and contained no records. No failures are waived.
  A passing retry proves intermittency only, not pre-existing provenance.
- Separate read-only verification: **not selected**.

## Implementation and target

Installed dependencies were rechecked: `@clerk/express` 2.1.67 and
`@clerk/backend` 3.17.2. HTTP retains the public `getAuth(req)` entry point and
Clerk's own middleware decoration. WebSocket authentication passes
`authenticateRequest(...).toAuth()` directly into the same private identity
normalizer. It no longer assigns a plain object to `req.auth` and then calls
`getAuth`. There is no internal-symbol workaround, identity cache or test-only
authentication bypass in application code.

Approval checks, room authorization, per-connection identity and the ten-minute
periodic reauthentication path are unchanged. The integration test invokes the
actual scheduled callback early rather than waiting ten minutes or replacing its
authentication function.

Implementation snapshot (SHA-256):

| File | SHA-256 |
|---|---|
| `server/replit_integrations/auth/replitAuth.ts` | `91730c47fd27c5bc7a7deecf61392380b2fa5ef9579a330b3f68b367d81c1f25` |
| `server/__tests__/realtime-auth-adapter-cases.ts` | `b0bfeff6672633eb9e404435d4b7676e9bbed17d1d2a4183857e3170c431ff9a` |
| `tests/realtime-auth.spec.ts` | `c6855602090c493bfc3c632e629a2e47192df3cf9844ea92daa521a6199f4c47` |
| `tests/mobile-layout.spec.ts` | `813a7ecf65456f621ba25043562f92e4c50dfefb629e6b2e29b247540d28ba7f` |

`server/__tests__/routes.test.ts` registers the focused server cases in the
canonical `unit-tests` step. The new browser spec is included by the existing
`browser-tests` workload; no tier, CI or provider settings are changed.

## Requirement-to-delivery map

| Label | Required behavior | Delivered guard/assertion | Execution evidence and disposition |
|---|---|---|---|
| R1 identity | HTTP and socket authentication resolve one canonical local account rather than reject a valid SDK auth result | Server integration mounts real `clerkMiddleware` and `isAuthenticated`; a cryptographically signed session cookie maps a disposable Clerk subject to a different local ID. HTTP returns that local ID, and room presence must contain the same ID. Browser integration compares presence against `/api/auth/user` after real Clerk sign-in. | Cases delivered; only successful matching run records below establish execution success. |
| R2 denial | Preserve approval, isolation and revalidation | Server cases reject pending/rejected users, signed-out requests, another owner's room, expired/forged/malformed cookies. None may receive `joined`. The real scheduled callback reloads the cookie identity after test-owned persisted rejection and must emit `authorization_changed`/`rejected` and close 1008 `Authorization changed`. | Cases delivered; failures, skipped/unreached checks and cleanup limitations must remain visible in the matching records. |
| R3 integration | Actual adapter admits the exact authorized room and stays live | Server and browser require exact-session `joined`, presence and application `pong` with no premature authentication close. Server fixture substitutes only the issuer JWKS response; SDK request conversion, signature validation, HTTP decoration, application authentication and production `/ws` room admission are real. Browser uses the existing disposable development-tenant sign-in and ordinary browser cookies with no socket routing or auth mock. | Cases delivered; server fixtures alone do not establish live-provider browser success. Consult the full bound run and any explicitly identified diagnostics separately. |

The old behavior is a detecting negative control by construction: assigning the
plain `toAuth()` result to `req.auth` and reentering `getAuth` throws before room
admission in the installed SDK. The tests require `joined`, presence and pong;
merely observing transport open or a mocked auth result cannot satisfy them.
No unsafe behavior is reintroduced into a running service.

## Validation and retained observations

Bound tier: `test-heavy`, `docs/validation/manifest.json`, timeout 900000 ms.
Its unit, browser and shared-upgrade workloads cover the affected boundaries.
The supported invocation is:

```sh
env -u REPLIT_DEV_DOMAIN \
  TASK_ID=1212a4d3-ddc0-46d8-b783-6dc4534a0841 \
  TASK_PLAN_FILE=.local/tasks/1212a4d3-ddc0-46d8-b783-6dc4534a0841.md \
  PORT=5123 npm run gate:run -- --tier test-heavy
```

Use the existing validation resource lock around the command when other
validation workflows are active. Port 5123 is an already-declared idle test port;
startup smoke uses its existing idle port 5001. Do not reuse or stop preview.
Only the command's environment omits the preview HMR domain.

Authoritative terminal outcomes, exact tested target fingerprints, workload hash,
per-step results and unreached checks are retained in this identity's immutable
run records in `docs/validation/unified-registry.json`, with generated evidence in
`.local/failure-gate-unified/runs/`. This document does not turn a command or a
delivered test into a PASS. Report the latest applicable full-tier result
separately from filtered diagnostics and native task status.

An initial focused diagnostic was stopped during pre-dispatch source
fingerprinting to remove its newly discovered dependency on live provider
credentials from the canonical server unit suite. No run had been recorded,
no test workload had started, and the identity still had an empty run list
after cancellation. No unresolved run was erased or recovered as a success.
The replacement keeps server verification deterministic and adds an actual
provider-backed browser assertion under the same approved scope and tier.

Full run `ece37431-6fb0-409e-9e0c-6f92e8cfa32e` finished **FAIL**:
startup-smoke, startup-smoke-boundaries, security-audit, schema-check,
release-schema-contract and workspace-skill-contract passed. Typecheck found
that `toAuth()` can return `null`, unlike HTTP `getAuth`. No later steps ran.
The shared resolver now explicitly accepts that SDK null state and returns
unauthenticated without dereferencing it. This is a task regression, not an
ignored baseline. Only subsequent matching run evidence can validate the repair.

Full run `3954916e-e7c5-447b-982b-a7f18f4c9227` passed typecheck and all
preceding checks, then failed unit-tests (299 passing, one failing).
Its bounded output tail omitted the early assertion. Supported isolated
diagnostic `be2bbf27-5d81-4857-b8e2-5c3fb9a19d63` reproduced the fixture's
HTTP `401 !== 200` setup failure. A bounded assertion-only diagnostic artifact
in ignored `test-results/realtime-auth/adapter-failure.json` retained that
message without cookies, requests or auth objects.

The SDK requires development browser-state cookies in addition to a signed
session cookie. The fixture now includes its disposable `__client_uat` and
development-browser state; JWT signature verification remains real. This is a
fixture repair, not a product authentication bypass or a baseline waiver.
The diagnostic's structured evidence was classified `EVIDENCE_UNAVAILABLE`
because the selected routes file registers cases declared in imported helpers.
Its raw test output and bounded assertion artifact establish the failed setup;
neither the diagnostic nor any previous full run establishes a PASS.

Full run `9a6f0c26-d05a-4d00-a2c9-63b3cc46879c` passed its first 18
steps, including **304/304 server tests**, shared upgrade/HMR recovery and
process safety checks. Browser validation finished **FAIL**, with 86 passed,
one failed and two skipped. The new `tests/realtime-auth.spec.ts` case
"real signed-in session cookie reaches realtime room admission" passed in
Chromium (1613 ms), establishing actual provider-backed admission for that
recorded target. No full-tier PASS is claimed for this run.

The sole browser failure was the existing mobile reconnect-countdown fixture.
Supported isolated diagnostic `84021afe-6d59-4db0-bdf2-45863a845594` reproduced
it and recorded `FAILED`. The failure was not waived or called intermittent.
Its socket tracker included Vite's early development socket, waited only for
any socket construction, and could close before the application room existed.
Successful server authentication removes the unrelated authentication-close
loop that could previously make this fixture appear to test a reconnect.

The fixture now tracks only `/ws`, waits for `joined` for its exact disposable
session, then closes only its owned app sockets. Reconnect attempts remain
mock-denied for the existing countdown assertion. This correction does not
change client retry/reset logic or implement the separate client recovery task.
The standalone real-provider admission guard remains unmocked. The forged-cookie
server control also keeps the approved subject while tampering with expiration,
so absent signature verification it would grant the owned room and fail the
denial assertion instead of falling through to an unknown-account denial.

A visitor snapshot of the isolated test server's public landing page rendered
normally during this run. Its unsigned visitor received the expected protected
auth lookup 401. That screenshot is not signed-in UI evidence; the actual
provider-backed browser case supplies the admission observation above.

### Final bound result

Run `b0ffff88-a239-4a7d-bd4b-2937da658fcd` completed **PASS**, with all
19 `test-heavy` steps passing. Its before/after target fingerprint agreed:
`27ba507d15593b777269391c6812f8e51e3de2f76d164876de9c67b11225b2fb`.
The implementation and test SHA-256 values in the snapshot table above still
match the files delivered.

| Requirement | Final execution evidence |
|---|---|
| R1 identity | The SDK-backed server case and real signed-in browser case passed in the final run; HTTP canonical identity matches socket presence. |
| R2 denial | Pending/rejected, signed-out, other-room, expired/forged/malformed and actual periodic-revalidation rejection cases passed in the server suite. |
| R3 integration | Exact owned-session joined/presence/pong assertions passed through both the real SDK adapter and actual Clerk browser sign-in. The corrected existing countdown fixture also passed. |

Server result: **304 passed, zero failed/skipped**. Browser result:
**87 passed, zero failed, two skipped** (the existing anonymous pageview
diagnostic and threshold-rate-limit cases, not authentication guards).
Local browser projects were Chromium and mobile Chromium; WebKit remains
CI-only under the unchanged project configuration. This is a local bound-tier
PASS, not an assertion of an unexecuted full browser matrix.

`gate:merge-guard` returned `READY`; `git diff --check` was clean. No deployment
or existing-service restart was performed. The two proposed first-login and
lookup-failure follow-ups remain separate, unadmitted test-only drafts; neither
defers any required guard in this task.

This final outcome section was recorded after the completed run. No application,
test, dependency, configuration, sealed-plan or validation-policy bytes changed
after that PASS. The immutable run retains its actual all-source target and
the prior handoff snapshot; this documentation-only result annotation does not
claim to be inside that fingerprint.

## Scope limits

Historical session 13's cause remains **unobserved**. This repair addresses the
source-proven SDK mismatch, not a retrospective incident attribution.
Only disposable fixture records are written; temporary schemas are dropped by
the existing isolated-schema harness. No real-record changes, live fault
injection, provider-setting changes, persistent schema changes, deployment or
existing-service restarts are authorized or performed.
