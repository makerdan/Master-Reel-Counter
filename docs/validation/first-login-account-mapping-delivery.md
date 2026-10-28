# First-login account mapping delivery

## Context and execution admission

- Native assignment: #1030; approved scope is test-only first-login coverage.
- Local task: `4104dde7-f9f8-4d67-8c3f-734d3f4a7dc9`, sealed revision 1;
  plan hash `e96bcaf446f2a276161f7217b5f184162684380170057b230a409fa266df22e6`.
- Unified full contract: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Regression Guard full contract: `1e19c766f4eb453d7a123df93a10f6fa078b9143d1d2bf4a3`.
- Declaration: self-satisfying, non-material; no application behavior repair.
- Stable-claim admission succeeded through `gate:new`; Agent-first
  `gate:guard -- --tier test-standard` reported ADMITTED revision 1 before edits.
  Missing archived local plans reported by `gate:status` affect those historical
  tasks only; current-checkout contract/dependency checks were available.
- Light assessment: retain the existing disposable-schema, real SDK and adapter
  harness. No new framework, workload, provider configuration or runtime restart.
- Separate read-only verification: **not selected**.

## Requirement map

All cases are registered by `server/__tests__/routes.test.ts` through
`server/__tests__/realtime-auth-adapter-cases.ts`.

| Label | Expected outcome | Delivered assertion | Evidence / disposition |
| --- | --- | --- | --- |
| F1 | Profile-driven externalId binds one existing local account | Fresh HTTP-first and socket-first identities start without a Clerk binding, consume controlled SDK profile data, persist the exact local-to-Clerk pair and preserve total account count. Repeated HTTP identity equals socket presence. | Delivered; full bound-tier PASS recorded below. |
| F2 | Native Clerk first login creates exactly one pending account | Fresh HTTP-first and socket-first identities have no record before login; native profile creates one User account under the signed subject with fixture profile data, and repeated calls preserve account count. | Delivered; full bound-tier PASS recorded below. |
| F3 | Pending first login cannot join; approval grants only its owned room | Both variants/orders receive pending authorization_changed and close 1008 without joined/presence. Fixture-owned approval then yields the exact joined room, canonical presence and pong; another owner's room remains denied. | Delivered; full bound-tier PASS recorded below. |

## Detection and scope

The four independent identities make each real adapter resolve both unbound
paths first; HTTP-first alone would leave socket first-login behavior untested.
Wrong canonical IDs fail HTTP and presence equality; missed binding or duplicate
creation fails exact mapping and total-count assertions; premature admission fails
pending denial assertions; overbroad approval fails unauthorized-room assertions.
The SDK, authentication middleware, identity bridge, storage, socket upgrade and
room authorization are not mocked. Only JWKS/profile provider responses are
controlled, with unexpected external requests rejected. Signed sessions use
generated disposable RSA keys. Database writes remain in the existing temporary
schema, dropped by fixture cleanup. No live records or provider changes.

## Validation

Bound tier: `test-standard`, `docs/validation/manifest.json`; 300000 ms budget.
`unit-tests` includes the routes test and registered helper; `typecheck` covers
the imported cases.

Invocation:

```sh
TASK_ID=4104dde7-f9f8-4d67-8c3f-734d3f4a7dc9 \
TASK_PLAN_FILE=.local/tasks/4104dde7-f9f8-4d67-8c3f-734d3f4a7dc9.md \
npm run gate:run -- --tier test-standard
```

Observed result: **PASS**, run `f0c21b73-ad37-4062-bd15-d427cfd66d9c`,
2026-10-27T21:01:58.681Z–21:04:01.267Z, 122586 ms. All eight registered
steps passed; none were unreached. Unit-tests: 308 passed, zero failures,
skips or cancellations. The standard Vite workload intentionally skips its
heavy-only reconnect case (9 passed, 1 skipped); this is not first-login coverage.
No failure classification, baseline exception, retry or application repair was
needed.

- Evidence: `.local/failure-gate-unified/runs/f0c21b73-ad37-4062-bd15-d427cfd66d9c.jsonl`;
  the terminal run and observations are retained in `docs/validation/unified-registry.json`.
- Tested HEAD: `7289b31e19c0837d97689ba48d649f7b3021fa2e`.
- Target files hash before and after:
  `be92ec3a8113f5174687aefb39f64e198d342916ec1fbc831139c48efaa85427`.
- Workload hash: `78b73575d338b3a1d7b39a33d624d29bbb3c763bb3161366731a5fcb10fe9675`.
- Tested helper SHA-256:
  `a087cadccc97047721ce7ef42fa708a5f604494ac3163927ec3ed38933e84aab`.

This result-only handoff annotation was made after the run, outside the sealed
plan and tested fingerprint. Subsequent main-branch synchronization combined this
helper with incoming heartbeat coverage; the first run is pre-sync evidence only.
The bounded unit output excerpt retains aggregate results, not every individual
case line; no claim is made that the excerpt itself contains each first-login title.

## Main-branch synchronization

The merge preserved the incoming heartbeat/pong/cleanup case and all four new
first-login cases. The heartbeat assertion now executes last because it closes
the WebSocket server. Its assertions are unchanged. Shared token generation
accepts either fixture subject; provider profiles remain limited to test-owned
first-login identities. Independent task records and tombstones were unioned
through the existing registry preservation checks; neither history was truncated.
No plan amendment or application repair was needed.

Post-sync helper SHA-256:
`c3556490b97520ca0bbf9517f1dfa018e7b004a88361e138cbcd0ae76116fb75`.
The same admitted revision and bound tier validated the combined target:
**PASS**, run `3521c7c3-2473-4c19-8cb4-f92f8adb0467`,
2026-10-27T21:08:24.161Z–21:10:52.310Z, 148149 ms.
All eight steps passed; unit-tests passed 309 tests with zero failures,
skips or cancellations (including the preserved incoming heartbeat test).
The Vite workload retains its intentional heavy-only reconnect skip.

- Evidence: `.local/failure-gate-unified/runs/3521c7c3-2473-4c19-8cb4-f92f8adb0467.jsonl`,
  also retained in the tracked registry's terminal run.
- Tested HEAD: `416593b4b36ce37b94df6eb6eef334b8959f99d0`.
- Target files hash before and after:
  `16bdfc828d07adf5e3d7764da0865087bfe932e7c51ffb778a81f332188721c8`.
- Plan revision, plan hash and workload hash remain unchanged.

This post-run result annotation is documentation-only and outside that tested
fingerprint; no test or application source changed after the passing combined run.

No frontend behavior changed. A preview screenshot could not load because no
server was listening on port 5000; no preview restart was attempted, as scoped.
Rendered UI was not verified and is not a substitute for the server integration
result.

## Adjacent work

Existing assigned-task-list items for account lookup failure admission (#1031)
and collaboration sockets surviving shutdown (#1036) cover the adjacent next
steps. No overlapping follow-up suggestions were published.
