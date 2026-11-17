# Admin Permission Transaction Safety

## Goal

Make approval, rejection, and capability changes for one user serialize against
each other. A lock timeout or database write failure must leave persisted state
unchanged, emit no authorization-change event, and release transaction locks so
a later valid Admin change can proceed.

## Design

Use PostgreSQL transactions and target-user row locks as the shared serialization
boundary for every approval, rejection, and capability mutation. Read the
current user only after acquiring that lock, make decisions from that locked
state, and write only the fields required by the operation. Preserve the
transaction-scoped advisory lock protecting the final usable Admin invariant.
Database transaction rollback remains responsible for releasing locks on
timeouts and write errors; do not add process-local lock state.

The capability route may perform validation before entering storage, but its
authoritative target-role check must remain inside the locked transaction so a
concurrent role or approval change cannot make a stale pre-read authoritative.
Authorization-change events remain outside storage and are emitted only after
the storage transaction succeeds.

## Regression coverage

Use the existing isolated PostgreSQL schema and mounted HTTP routes to control
concurrent writes and observe persisted state and emitted authorization events.

- Interleave approval or rejection with a capability save to the same user.
  Assert the final approval and capability values reflect serialized order,
  unrelated approval fields are preserved, and events correspond only to
  successful authorization changes.
- Interleave capability patches to the same user and ensure each patch merges
  with the latest locked row rather than replacing another committed change.
- Hold a conflicting database row lock until the request reaches the configured
  lock timeout. Assert no row changes or event is produced, then release the
  lock and verify a later valid update succeeds.
- Force a database update failure within a transaction. Assert rollback leaves
  the row unchanged and emits no event; remove the failure and verify a later
  valid update succeeds.

## Alternatives considered

- A process-local keyed mutex would not coordinate separate application
  processes and would introduce in-memory cleanup concerns.
- Separate advisory locks for approval and capabilities would add lock ordering
  and release complexity without improving the existing row-lock boundary.

The existing PostgreSQL row-lock approach is the recommended implementation.
