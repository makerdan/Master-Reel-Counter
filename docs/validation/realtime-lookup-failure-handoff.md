# Realtime account lookup failure guard

## Context

- Native assignment: 1031. Local identity: `96da7805-a0ef-48c4-9b8c-4c4eb5b87958`, revision 1.
- Sealed plan hash: `0aafd2a30db1b3c01730c946624f5aae7730554c467929b6e535db0617e4465b`.
- Unified contract: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: self-satisfying, non-material, test-only. No application behavior changes.
- Preflight: stable-claim admission sealed revision 1; `gate:guard` returned ADMITTED before edits. Empty baseline catalog inspected.
- Retain the existing signed-cookie SDK fixture and canonical unit-test registration. No new harness, provider changes, live faults, preview restart or separate verification.

## Requirement map

| Label | Expected outcome | Actual guard | Evidence / disposition |
| --- | --- | --- | --- |
| HTTP | Lookup outages are unavailable, not signed out | Both outage subtests call actual `/api/auth/user`, assert 503 and exact `identity_bridge_unavailable` JSON, and count the failing canonical-account lookup | PASS in bound run below |
| Initial | Failed SDK identity resolution cannot admit a socket | Initial outage subtest sends join immediately, waits for policy closure, asserts no `joined`, and confirms socket lookup reached the fault | PASS in bound run below |
| Periodic | Established socket fails closed on lookup outage | Periodic outage subtest first proves joined presence, then invokes its captured production interval callback and requires policy closure | PASS in bound run below |
| Cleanup | No rejection escapes and no failed account remains online | Distinct observer requires fresh removal broadcast after periodic closure; fresh recovered probe in both cases sees only observer identity; rejection counter remains zero | PASS in bound run below |

All cases live in `server/__tests__/realtime-auth-adapter-cases.ts`, already registered by `server/__tests__/routes.test.ts`. Faults affect only the disposable identity's storage lookup; Clerk signature verification and both transport adapters remain real. Each fault is restored in `finally`.

## Bound validation

`TASK_ID=96da7805-a0ef-48c4-9b8c-4c4eb5b87958 TASK_PLAN_FILE=.local/tasks/96da7805-a0ef-48c4-9b8c-4c4eb5b87958.md npm run gate:run -- --tier test-standard`

Manifest: `docs/validation/manifest.json`; `unit-tests` includes the registering suite, and `typecheck` includes the imported helper. Finite budget: 300000 ms. Run records in `docs/validation/unified-registry.json` bind results to the tested source fingerprint and sealed revision. This document is prepared before dispatch; no PASS is asserted in advance.

Separate read-only verification: **not selected**.

## Observed delivery

- Full bound run `ab3b618e-85f4-46f8-9b29-656e0932d578`: **PASS**, all eight steps reached and passed, 170121 ms, clean supervision and unchanged tested target.
- Tested target: HEAD `7289b31e19c0837d97689ba48d649f7b3021fa2e`, files fingerprint `763ca57abff8f13cde12791a1315e63a46e67b397fed22e95317e92c7d20253e`.
- Delivered helper SHA-256: `1726cf20ba3e2ef8827a32b61c165f5dd67efcd76f8fab2c3808762178a803a8`.
- Initial run `7b88a009-f658-4232-8cdb-5f916ef919a9` failed typecheck because the new test used `fault.restore()` rather than Node's `fault.mock.restore()`. Corrected only the test and reran the full bound tier; the failure remains in history.
- This final result update is documentation-only, after validation completed. No tested application/test source changed after the passing run.
- No unmet assigned requirement or application repair discovered. No production/provider operation, live-record change or preview restart performed.

## Main synchronization

Main added native-heartbeat tests in the same fixture. Preserved their real
server/socket instrumentation and every assertion; defer execution of the
server-closing heartbeat case until after the outage cases. Registry merge
preserves both branches' complete per-identity history and tombstones, rejecting
divergent shared histories. Preservation guard passed after resolution.
The earlier PASS remains historical evidence for the pre-sync target.

Renewed full bound run `ccd6d243-2399-40ce-916a-e022757669a1`: **PASS**,
all eight steps passed with clean supervision in 166386 ms. Tested HEAD:
`3bfdf18e7495c0dbad9d29e323f7766ee956172c`; unchanged run target fingerprint:
`90d53e3fe8be0ae43a6c5317f0f845b352b6fcb4e8a598e0c64a8aca134f9fd6`.
Combined helper SHA-256:
`cf078210bb897fca05937d8a7a81f32a54b50c83c591710bbed13ab9264d721d`.
Only this document's result entry changed after that run; tested code is unchanged.
