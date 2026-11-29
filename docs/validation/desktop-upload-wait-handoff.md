# Desktop upload busy-wait delivery

## Context and scope

Task association: 1293. Local plan ID: `45bc2660-6e65-45a8-ac0e-fef726fcf271`,
revision 1, sealed plan SHA-256
`87d49b4efd74e5b4271bd2ea491accada53668695de486c44bcc07304c7594ba`.
Regression Guard contract:
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
The pre-implementation guard reported ADMITTED for this plan and `test-heavy`.
Ordinary task assignment authorizes this scope; local admission is not independent
approval. No independent verifier was selected.

This material error-path/lifecycle repair covers only the direct desktop upload
hook and Photos Reel/Single Entry consumers. Existing cooldown task 1271 owns
Mobile Flow and the background durable queue. This delivery reuses their shared
backoff function without changing either queue, server admission, auth, or limits.
Following Unified Light, retain the existing direct multipart architecture rather
than introduce a second persistent queue or an upload-session protocol.

## Upload contract and constraints

- Existing authenticated same-origin HTTP multipart ingest, object storage and
  session-photo registration remain authoritative. Existing server file validation,
  ownership, content policy, CSRF and storage cleanup are unchanged.
- The hook retains the same `File` and `FormData` while waiting. Consumer-local
  registration keys and uploaded object paths survive through the same selection.
  Only 503/429 retry, using the shared bounded, jittered backoff and Retry-After
  parser. Other HTTP/network errors retain their existing failure/offline behavior.
- State is uploading → waiting → uploading → success or ordinary failure.
  Cancellation aborts the request/timer, returns a distinct cancelled result and
  never triggers error callbacks or offline queue insertion. Unmount aborts hook
  work. Photos Reel cancellation stops the remaining selected batch.
- Waiting is announced through a status region, upload buttons stay disabled,
  and an accessible Cancel upload button remains available.
- This is in-memory desktop waiting, not durable recovery after browser reload.
  Reload/navigation recovery remains outside scope. Busy attempts retain one
  file and one request/timer at a time; the retry interval caps at the existing
  shared policy. An indefinite busy service remains cancellable.
- Cancellation is client-local, not a server-side rollback. A response lost after
  the server accepts bytes can leave an unregistered object, as before. No
  production writes, new infrastructure or new storage retention policy is added.

## Requirement-to-delivery map

| Label | Recurrence and planned guard | Actual delivery and detecting assertion | Evidence / disposition |
| --- | --- | --- | --- |
| R1 | Desktop selections fail or disappear on busy 503/429; cancelled waits keep retrying or continue the batch; recovered uploads duplicate registrations | `tests/photo-workflow.spec.ts`, parameterized for Photos Reel and Single Entry: injected 503 then 429 preserve selected filename and multipart bytes, no failure toast during waits, disabled selection controls, at least Retry-After between attempts; lost first registration confirmation followed by reselection reuses the same registration key and uploaded object, and the server lists exactly one photo. Cancellation waits beyond the deadline+jitter, then asserts one request, no saved photo/error toast and no second batch file. HTTP 400 asserts ordinary failure without retry. | Delivered coverage. The task's bound and focused run records below establish observed outcomes, not this document alone. |

The old hook would emit an error toast and clear the selection after the first
503, so the waiting/selection assertions fail under the old behavior. Registration
keys are established before the hook call and not mutated in its retry loop.
The lost-confirmation check also detects replacing that identity or uploading a
second object when the same file is reselected.

## Validation evidence

Registered workload: `docs/validation/manifest.json`, `test-heavy`, including
unit checks, type checks and authenticated browser tests.

Supported invocation:

```sh
TASK_ID=45bc2660-6e65-45a8-ac0e-fef726fcf271 \
TASK_PLAN_FILE=.local/tasks/45bc2660-6e65-45a8-ac0e-fef726fcf271.md \
npm run gate:run -- --tier test-heavy
```

Focused diagnostics add `--step browser-tests --file tests/photo-workflow.spec.ts`
and do not replace the full bound tier. Focused run
`a410b3ac-dbab-4d7d-9311-cceb3d150a29` executed all six cases successfully
(six passed, zero failed/skipped); its type checks also passed. The first focused
attempt exposed an unauthorized test-only registration replay. Reusing the
existing live-cookie registration replay and deterministic collaboration-room
fixture resolved that test setup error; no application auth changes were made.
The focused run remains diagnostic/INCOMPLETE by design, not a full-tier PASS.

Observed outcomes, tested target hashes,
exact plan revision, per-case evidence and any remaining failures are recorded
by the gate under this local identity in
`docs/validation/unified-registry-v2/`; `npm run gate:history` provides the run
summaries. This handoff does not claim a test PASS in advance of those records.
The signed-in UI is verified by browser tests rather than unauthenticated
screenshots, which can only show the sign-in/landing screen.
