# Collaboration heartbeat delivery handoff

## Context

- Native task reference: 1034.
- Admitted Unified task: `6543d229-04d6-4431-89f2-e6aab7818632`, revision 1.
- Sealed plan hash: `1d91a99248bbae4431d82d54ef857944ecde1b17f8371b78d2743fc13c2b1ad2`.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Approved scope: detecting tests for unchanged collaboration heartbeat behavior; material scope false. The active assignment is authorization context, not a separate approval record.
- Delivered test target: `server/__tests__/realtime-auth-adapter-cases.ts`, registered by `server/__tests__/routes.test.ts`.
- Bound validation tier: `test-standard`, including typecheck and unit-tests.

## Requirement map

| Local label | Expected outcome | Actual delivery | Evidence and disposition |
|---|---|---|---|
| R1 | A socket with no native pong is terminated on the heartbeat tick after its unanswered ping, and its presence is removed while another user remains present. | The mounted-route case captures the production 20-second callback, joins an `autoPong: false` owner socket and a separate collaborator socket, and drives two real callback invocations. It checks the owner's disappearance from the latest presence frame and the collaborator's continued presence. | The bound run record attached to this admitted task/revision contains the observed test and step results, outside the sealed plan. |
| R2 | A native-pong peer remains alive and usable. | The test observes a real server-side `pong` event after native ping, verifies the peer stays open on the next heartbeat tick, and confirms an application-level ping still receives a pong. | Same bound run record. |
| R3 | A throwing native ping cleans up the affected test socket and its presence without removing its live peer. | The test replaces `ping` only on a test-owned mounted server socket with a throwing function, then checks its closure and the updated presence frame. | Same bound run record. |
| R4 | Closing the WebSocket server cancels its scheduled heartbeat timer. | The test closes the captured production WebSocket server and asserts that `clearInterval` received the exact captured heartbeat handle. | Same bound run record. |

The handoff is frozen before the final validation run so the bound runner's
source fingerprint covers the delivered test and this record. The runner's
task/revision-associated record is authoritative for the observed tier outcome
and step results; consult that record rather than treating this map as a test
result. Separate read-only verification was not selected.
