# Upload wait timing guard delivery

## Context

- Admitted identity: `340b1b68-211f-4604-9649-551311f1c998`, revision 2.
- Sealed plan hash: `070a5b4dee0dcfaa47ecd9efb251d0318ccf1ae1d6deff3e9b8a325327345b4e`.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Scope: deterministic pure timing tests and registration in the existing unit
  workload. No production code or tier definition changes.
- Preflight: `gate:new` sealed revision 1; `gate:guard --tier test-heavy`
  returned `ADMITTED` before implementation. Empty baseline catalog inspected.
- The first bound run (`8ff8b592-49ef-4256-8302-65053ecc958d`) and isolated
  diagnostic (`39704fbc-8662-47e4-bb62-7b875032f0f4`) failed at the package-script
  preservation hash because the authorized new test changes `test:unit`.
  This was task-caused, not classified as pre-existing. After confirmed cleanup,
  `gate:amend` sealed revision 2 and `gate:guard` returned `ADMITTED` before
  updating that exact hash/comment in `scripts/workspace-skill-sync.test.mjs`.
  All other preservation assertions, manifest bytes and tier budgets are retained.
- Retain the existing helper and workload structure: injected clock/random
  sources already provide the required boundary; no new framework is needed.
- Separate read-only verification: not selected.

## Requirement map

| Label | Planned recurrence guard | Actual delivery | Evidence / gaps |
| --- | --- | --- | --- |
| R1 | Numeric/date parsing, malformed fallback, caps, jitter and exponential steps | `client/src/lib/__tests__/uploadBackoff.test.ts`: eight pure cases with literal expected values, fixed UTC clock and explicit random samples in `[0,1)`. Registered in `package.json` `test:unit`. | Bound `test-heavy` execution records for the admitted identity provide the observed result and target fingerprint. No passing result is claimed by this document. |

Literal expected milliseconds detect unit/cap changes rather than deriving all
expectations from production constants. Exact lower and upper sampled values
detect changed jitter direction/ranges, omitted flooring, wrong exponent growth,
and fallback selected in place of a valid zero. Date checks with an offset clock
detect accidental use of wall time. All tests avoid timers, network, and global
clock/random replacement.

## Preserved policy

- Numeric/date advertised waits cap at 300,000ms **before** additive jitter;
  resulting waits may reach 300,999ms.
- Jitter is nonnegative, not strictly positive: random zero adds zero.
  An explicit zero or elapsed HTTP date can therefore return zero.
- Fallback waits are positive, between half the step inclusive and the full
  step exclusive, with a 30,000ms capped step.
- Ambiguous numeric-looking strings accepted by JavaScript's `Date.parse`
  are not newly declared invalid. Tightening the accepted header grammar or
  imposing a minimum advertised wait would require separate policy approval.
