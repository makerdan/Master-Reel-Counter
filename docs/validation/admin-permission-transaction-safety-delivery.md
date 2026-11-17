# Admin Permission Transaction Safety Delivery

## Context and admission

- Assigned task: 1204, Admin Permission Transaction Safety.
- Local Unified identity:
  `04dbab0b-cf7e-4d94-a095-38753768bd76`, revision 2.
- Sealed plan SHA-256:
  `e8069389f129ea2e6cacac31eaaf5cc3c17a660cea58fe0c6764a392e262965b`.
- Unified contract pin:
  `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Regression Guard contract pin:
  `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: self-satisfying, non-material test work. The transaction
  implementation already serializes the relevant writes; the task adds
  deterministic PostgreSQL regression coverage and does not change production
  behavior.
- Revision 1 was admitted before the Admin transaction tests were run. The first
  bound `test-standard` attempt exposed a deterministic failure in an existing
  upload-route test: its fixture compared a cumulative intent count of five with
  a per-loop count of one. After the user authorized resolving the gate-readiness
  blocker, revision 2 retained the same `test-standard` binding and added the
  narrow fixture-baseline correction. No baseline was ignored.
- Temporary bounded failure diagnostics were removed after identifying the
  assertion. Filtered retry reports were diagnostic-only and did not establish
  PASS; the final full-tier event is authoritative.

## Requirement map

| Label | Recurrence and expected outcome | Actual guard | Evidence and disposition |
|---|---|---|---|
| R1 — approval and rejection ordering | An approval removal or rejection must not restore stale permissions or alter the wrong approval flags when a capability update is already holding the user row. | `server/__tests__/routes.test.ts` — `R2 approval removal after a capability grant clears stale grants` and `R2 rejection preserves a concurrent capability reduction`. The tests hold a real PostgreSQL row write, wait for the mounted HTTP request to block, then assert final approval/rejection flags, persisted capabilities, and the sole valid authorization event. | Covered by the final bound `test-standard` run. |
| R2 — same-key capability writes | Two permission saves that both read the same stale capability snapshot must finish in serialized order without restoring the earlier value. | `server/__tests__/routes.test.ts` — `capability R1 same-key concurrent updates finish in serialized response order`. Both mounted requests read the same value; controlled storage gates establish write order; the test checks both responses, persisted value, and both events. | Covered by the final bound `test-standard` run. |
| R3 — lock-timeout recovery | A capability update waiting on a held PostgreSQL row lock must roll back without an event, release the lock, and allow a later valid save. | `server/__tests__/routes.test.ts` — `capability R3 lock timeout rolls back and a later update succeeds`. A dedicated pool uses a bounded lock timeout; the test verifies unchanged row/event state, releases the lock, then verifies a successful update. | Covered by the final bound `test-standard` run. |
| R4 — database-update failure recovery | A database error during a capability update must roll back without a false event and allow a later valid save. | `server/__tests__/routes.test.ts` — `capability R3 database update failure rolls back and releases the row lock`. A temporary PostgreSQL trigger injects the failure; the test checks rollback and no event, removes the trigger, then verifies recovery. | Covered by the final bound `test-standard` run. |
| R5 — registered unit-tier readiness | The upload-route assertion must count only intents added by its direct-upload loop, not successful requests earlier in the same test. | `server/__tests__/routes.test.ts` — `production upload routes validate image content before all persistence and replacement effects` snapshots the intent count before that loop and asserts the per-loop delta. | Narrow test-fixture correction only; no upload behavior changed. The final bound `test-standard` run covers it. |

## Validation record

The assigned tier remains `test-standard`, the lightest registered tier that
includes typechecking and `server/__tests__/routes.test.ts`. The authoritative
full-tier run ID, target fingerprint, per-step results and cleanup status are
recorded in the latest bound-tier event for this task under:

`docs/validation/unified-registry-v2/tasks/04/04dbab0b-cf7e-4d94-a095-38753768bd76/events/`

The event records the exact test target; filtered diagnostics are not acceptance
evidence. Separate read-only verification was not selected.
