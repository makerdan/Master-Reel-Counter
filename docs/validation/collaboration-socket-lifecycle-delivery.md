# Collaboration socket lifecycle delivery handoff

## Context

- Native assignment: task #1155.
- Classification: material resource-lifecycle and realtime-presence reliability repair.
- Scope: HTTP shutdown ownership of the route-mounted collaboration WebSocket server, plus roster refresh after fallback stale-socket pruning.
- Separate read-only verification was not selected.

## Requirement map

| Label | Expected outcome | Delivery |
|---|---|---|
| R1 | HTTP shutdown refuses further collaboration upgrades, closes active sockets within a fixed bound, closes the route-owned WebSocket server, and cancels heartbeat and ghost-pruner intervals. | `server/routes.ts` starts collaboration shutdown before delegating to `httpServer.close()`, requests a restart close, terminates sockets that do not close within five seconds, and clears both intervals. `server/websocket-upgrade.ts` returns HTTP 503 after shutdown begins. The mounted integration case in `server/__tests__/realtime-auth-adapter-cases.ts` drives HTTP close with live sockets, includes a socket that ignores graceful close, checks the WebSocket-server close event and both captured interval handles, and emits a synthetic upgrade after shutdown to verify refusal. |
| R2 | Stale pruning sends one refreshed roster to peers in each changed room, retains live peers, and leaves unrelated rooms unchanged. | The fallback pruner collects affected session IDs, removes stale entries from both registries, and broadcasts once per affected ID. The mounted integration case invokes the captured pruner with two stale sockets in one room and a surviving socket for the same user plus another collaborator; it asserts one fresh roster with both live users and no new presence frame in an unrelated room. |

## Validation evidence

- `npm run typecheck`: passed within `npm run test-standard`.
- Standard checks before unit tests (storage lint, port-reference scan, storage-lint contract): passed.
- The mounted WebSocket lifecycle integration case passed in the standard unit-test run.
- `npm run test-standard`: did not pass overall. Its unit tests reported one unrelated failure: `production upload routes validate image content before all persistence and replacement effects` expected one upload intent but observed five (`server/__tests__/routes.test.ts:3317`). This failure is not in `docs/validation/failure-baseline.json` and is not treated as an ignored baseline. Later standard-tier steps were not reached.
- `git diff --check`: passed.
