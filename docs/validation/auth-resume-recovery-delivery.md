# App-switch authentication recovery delivery

## Scope and admitted revision

Native task 1118; local identity `14801e49-4ce0-4c66-b6b3-429bc6ee2d42`,
sealed revision 1, plan hash
`91039850cf347bf95b726a8d590cc6792c050000b453e7bf37d55971d2601b91`.
Unified full contract:
`5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
Regression Guard full contract:
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
Normal guard; material authentication error-path, identity-isolation and lifecycle
repair. Separate independent verification was not selected.

Preflight compared the approved scope with the actual hook, router, account
endpoint, query defaults, canonical contracts and Unified Light guidance. Retain
managed Clerk, the existing QueryClient/focus observer, server approval and queue
ownership barrier. Simplify only the conflated 401/rejection handling; no new
provider, framework, global API retry policy, workload or account mutation.
The supported provisioner admitted the stable claim; `gate:guard` returned
ADMITTED before application edits and diagnostic workloads. The empty baseline
catalog supplied no ignored or owned failures. Historical missing plans reported
by `gate:status` concern other identities, not this admission.

## Delivery

- `client/src/hooks/use-auth.ts`: identity-and-session-keyed, cancellable
  account checks; signed-in 401 is session-unconfirmed, not rejection.
  The shared TanStack query performs at most one automatic retry per cycle,
  after public Clerk `session.touch()`. No explicit token handling is added.
- `client/src/lib/auth-recovery.ts`: request deadline 8 seconds, SDK touch
  deadline 4 seconds; retry delay 200 ms. Query retries cannot pause indefinitely
  while offline. A touch cannot itself be aborted through Clerk's public API,
  but its late completion cannot dispatch an obsolete account check.
- `client/src/App.tsx` and `client/src/pages/pending-approval.tsx`: accurate
  bounded recovery feedback, manual retry and sign-in-again with safe return path.
  Protected route remains unchanged; confirmed rejection alone gets Access Denied.
- Cached account data cannot override a failed fresh check. Queue consumers
  receive only server-confirmed local identity/aliases, not unverified Clerk IDs.
  Temporary disagreement retains the last confirmed cleanup baseline, not
  permission to render or drain. Genuine identity/admission changes still remove
  protected hints/data; the auth query resolving the new identity survives.
- `tests/auth-resume-recovery.spec.ts` uses the real App/router/auth hook/query
  and recovery card. Only the Clerk boundary, protected Settings page and API
  responses are fixtures. IndexedDB queue operations and browser state are real.

## Requirement-to-delivery map

| Requirement | Actual cases / detecting assertions | Evidence and limits |
|---|---|---|
| R1 temporary foreground 401 | Approved Settings → bubbling native-style visibility event → 401 → fresh approved check; no observed rejected card, same protected URL restored, same-owner failed offline entry and dashboard hint retained, one SDK touch | R1 case in the browser suite. Original implementation safely failed the no-rejected-card assertion; see negative control below. |
| R2 bounded persistent session failure | Persistent 401 from an already-approved account makes exactly two account requests, blocks Settings, enables retry/sign-in, and repeated foreground events make no new requests; manual retry succeeds at the same query-string route | Persistent-401 and sign-in-again cases; sign-in-again verifies safe redirect and genuine logout cleanup. |
| R2 authoritative restrictions and service failure | Initial rejected/pending/not-provisioned/503 responses render their original restrictions; rejected suppresses Check status. Fresh pending/rejected after approval cannot reuse cached access and clears protected hints. Hung account request reaches retryable service feedback within its deadline | Four initial status cases, two fresh-denial cases and stalled-request case. Server authorization code and records are unchanged. |
| R3 stale identity and duplicate triggers | Hold old recovery's second response, fire ten foreground events, assert two requests/one touch and no protected page; switch Clerk identity, authorize new owner, resolve old response late; old data cannot render and protected cache/hints are cleared | Delayed old-account case. Touch-hang case separately proves finite readiness waiting and no second account request after timeout. |

## Executed evidence and validation route

- Negative control `70b2cc79-1a79-468f-a74f-4917f6351cd1`, governed diagnostic:
  the original implementation rendered a rejected card after the controlled
  foreground 401. The failing assertion observed `["rejected"]`, not `[]`.
  Two earlier fixture attempts did not deliver a foreground event to the
  window listener and are retained as unsuccessful fixture attempts, not product
  evidence or pre-existing failures. Synthetic visibility events must bubble.
- Focused diagnostic `32905b3a-950b-4e35-832e-0aa51952d5d9`: all nine then-present
  browser cases executed and passed, clean supervision. This is diagnostic
  success only (`INCOMPLETE` by design), not full-tier PASS. The stalled-request
  and fresh pending/rejected cases were added afterward for the final tier.
- Full bound run `c68afba3-4e42-4079-89f5-2a49fb6d0e38`: FAIL at
  `workspace-skill-contract` after 47 seconds. Startup, empty-database boundaries,
  dependency audit, schema check and release schema contract passed; later steps
  were not reached. The unchanged preservation test expects the scripts hash from
  before the committed `gate:migrate-storage` alias. Committed and working
  scripts have identical hashes; excluding only that alias in memory reproduces
  its exact expected hash. Manifest and ignore fingerprints still match. Isolated
  governed retry `a06275b6-01bd-4563-9a09-1578d08eb0c3` reproduced the same failure.
  Repairing this unrelated validation assertion needs owner-directed maintenance;
  no baseline, workload or fingerprint was weakened to bypass it.
- Final-scope focused diagnostic `3f14eae4-f17c-4cf4-bffd-6ffdb481d3a7`:
  all twelve auth-recovery cases executed and passed, clean supervision.
  This confirms the task's assertions, not the required full-tier PASS. The
  required workload remains incomplete until the validation prerequisite is
  repaired and the complete bound tier succeeds.
- Required full bound workload, unchanged:

  ```sh
  env -u REPLIT_DEV_DOMAIN \
    TASK_ID=14801e49-4ce0-4c66-b6b3-429bc6ee2d42 \
    TASK_PLAN_FILE=.local/tasks/14801e49-4ce0-4c66-b6b3-429bc6ee2d42.md \
    PORT=5123 npm run gate:run -- --tier test-heavy
  ```

## Owner-directed validation maintenance

After the failed bound run and isolated reproduction, the owner selected
“Repair and rerun validation” in the active conversation. The repair updates only
the stale scripts hash and its explanatory comment in
`scripts/workspace-skill-sync.test.mjs`. The previously committed migration alias
is the sole difference from the old expected hash; removing it in memory
reproduced that old hash exactly. Manifest, ignore-file hashes, check order and
timeout assertions are unchanged. No ledger reset, new admission, baseline entry,
workload change or permission change is part of this maintenance.

The scoped maintenance check
`timeout --signal=TERM --kill-after=3s 45s node --test scripts/workspace-skill-sync.test.mjs`
passed all 18 cases, no failures/skips/cancellations, in 3.57 seconds. This
is maintenance evidence, not application-tier PASS. The unchanged revision-1
Agent-first guard returned ADMITTED again after maintenance. The subsequent full
`test-heavy` record for the same admitted identity provides the application
validation outcome. The earlier failed and diagnostic records remain retained.

## Final bound result

Run `3cb91ef1-48a6-4647-b5cb-c7b9bae4ab92`: **PASS**, all 19 steps, no steps
not reached, 895.10 seconds. Browser suite: **143 passed, 2 skipped** (the
suite's existing skips); all twelve auth-resume cases executed successfully.
Every step reports clean bounded supervision/cleanup.

Tested implementation head:
`5e6488b7374be2f4272d7d3789341fadd2587320`; before/after source fingerprint:
`ace850189355372326d920db75978db17cf0fa46ed05c827b49ecf780fe14a36`.
The full append-only run retains the unchanged workload hash and every step
observation. This result paragraph was added after completion as reporting only;
no tested application, test, dependency, configuration or workload input changed.
R1–R3 are delivered with passing browser evidence. The device-specific limitations
below remain unverified, not passed.

Actual full-run state, per-step observations, implementation target hashes,
workload hash, reporter evidence and cleanup results are retained in this
identity's append-only registry history under
`docs/validation/unified-registry-v2/`, with local logs under
`.local/failure-gate-unified/runs/`. Use `npm run gate:history` for the derived
run index. A command shown here is not a PASS claim; completion requires the
actual final bound-tier record, not a filtered success. No sealed plan is edited
to record delivery results.

## Unverified device boundary

Controlled Chromium visibility/response ordering establishes the proven client
error path and regression assertions, not the exact production HTTP sequence
after an iOS app suspension. Real iOS suspension, OS cookie lifecycle and
production session recovery were not reproduced or passed. Local WebKit is not
enabled in the default matrix. No production deployment, production writes,
tenant/key change, approval change or live-account mutation was performed.
