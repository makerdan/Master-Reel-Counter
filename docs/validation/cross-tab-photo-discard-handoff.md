# Cross-tab photo discard delivery

## Context

- Assigned scope: prevent a second tab's held upload from registering after a
  successful exact-ID discard, preserving committed server photos and unrelated
  session/owner records. No remote object cleanup or retry policy change.
- Local plan: `e642ffc3-ec08-4e34-93cf-a9de7902a03c`, revision 1.
- Plan hash: `f5f62ff779d5c810b6b0679529a3d4886ddfea964757e469c1ec21dc78db0bc9`.
- Regression Guard contract:
  `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: material concurrency/lifecycle and data-integrity repair;
  normal-form guard. Pre-implementation `gate:guard`: ADMITTED.
- Tier: `test-heavy`, `docs/validation/manifest.json`, including `browser-tests`,
  compiler, unit tests and the remaining canonical heavy checks.
- Separate read-only verification: not selected.

## Requirement map

| Label | Expected outcome | Actual guard and detecting assertion | Disposition |
| --- | --- | --- | --- |
| R1 | A held Mobile Flow upload cannot register after another tab discards its queue ID | `tests/mobile-photo-upload.spec.ts`, `cross-tab discard during held upload stops the mobile consumer`: two authenticated pages share IndexedDB; discard through the first page's confirmation dialog, release the second page's held upload, await registration-lock completion and removal of its local upload UI, assert zero registration requests | Passed in both focused and full-tier browser runs |
| R2 | The background queue drainer respects the same durable cancellation | Same file, `cross-tab discard during held upload stops the background consumer`: second page starts on the dashboard and drains an offline capture; release after successful discard and await its completed registration check; assert zero registration requests | Passed in both focused and full-tier browser runs |
| R3 | Exact-ID discard preserves other owners/sessions and committed server photos | Both cases compare full durable survivor snapshots before/after release and reload, and query the server to assert that only the previously committed photo remains | All survivor assertions passed in both focused cases |

## Implementation boundary

Both existing consumers call `registerQueuedPhoto` before their registration
request. That helper and `clearQueuedPhotos` share an origin-wide Web Lock scoped
to owner and session. Inside the lock the helper rereads durable queue presence
and registration identity. Discard that wins first deletes the record and prevents
registration; registration that wins first settles its server request before
discard can report success. Blob transfer does not hold the lock. Failed discard
transactions retain the record and remain retryable.

Web Locks requires a supported secure browser context. If unavailable, registration
and discard fail explicitly rather than silently reverting to unsafe tab-local
coordination. Cross-tab notifications are not the cancellation authority, and no
tombstone retention or queue schema migration is needed. Already dispatched
registration is allowed to settle before discard completes; server photos are
never deleted by this change. Uploaded but unregistered objects are not remotely
cleaned up, as required by scope.

## Validation evidence

Bound invocation:
`TASK_ID=e642ffc3-ec08-4e34-93cf-a9de7902a03c TASK_PLAN_FILE=.local/tasks/e642ffc3-ec08-4e34-93cf-a9de7902a03c.md npm run gate:run -- --tier test-heavy`.

Focused diagnostic run `8a613ae7-a764-46f7-9a05-e6cbd088b6fd` executed both
new browser cases: 2 passed, 0 failed/skipped. Its detecting assertions exercise
the actual consumers, not a replacement uploader. Without the durable
pre-registration check, the other tab's local fences remain empty and its
released upload proceeds to POST registration; the new cases detect that
recurrence. The diagnostic is not a full-tier PASS.

The runner records plan revision, tested target fingerprint, actual full-tier
outcome and per-step evidence in the portable task registry under
`docs/validation/unified-registry-v2/tasks/e6/e642ffc3-ec08-4e34-93cf-a9de7902a03c/`.
These run records are the delivery's authoritative, revision-bound validation
results, outside the sealed plan; inspect the latest bound-tier result rather
than treating the focused run as completion. No full-tier result is asserted
in advance here. Local browser coverage includes desktop and mobile Chromium;
WebKit remains CI-only unless explicitly enabled.

## Final observed result

**Local gate state: FAIL**, not PASS or administrative closure.

Full bound run `03bad7e9-2cd8-49ea-a2a6-99ad63b1b991` finished on
2026-12-04. All 18 non-browser steps passed. Browser totals: **260 passed,
4 failed, 2 skipped**, including passes for both new cross-tab cases.
The tested source was base revision
`d3b1227e887211ead0e3d965b2bc4a35cd854c88` plus this task's dirty implementation,
fingerprint `5a732fcb58cb0e2028e4170594564648bf973717d46e4060388354f3cfbf042d`.
The runner confirmed the target did not change during the full run or retries.
Only this evidence appendix was updated afterward; application and test source
remain the tested source.

All four failures are in unchanged `tests/dashboard-actions.spec.ts`:

| Case | Detecting failure | Exact isolated retry |
| --- | --- | --- |
| individual completion honors a saved unassigned photo decision after reload and reopen | Expected session status `completed`, received `active` | `de8fdde2-73b4-4ea6-afe1-02a074b56346`: failed again |
| sessions without unresolved detail photos complete without a review prompt | Expected session status `completed`, received `active` | `17e2c81f-607b-4c61-b561-6d6a6c52e664`: failed again |
| completion remains possible while a linked photo is still unresolved | Expected session status `completed`, received `active` | `d2ce078b-d844-4d29-a695-8f53069363e0`: failed again |
| completion review opens the existing editor to assign a detail photo pin | Expected visible `Pin P035`, received `Detail of P035` | `71bb9ca1-b763-4c12-a819-725987560cda`: failed again |

Each retry used the admitted task's `test-heavy` browser step, one exact native
case, isolated database and normal compiler prerequisite. Every selected case
executed; none passed or was skipped. No passing-retry provenance or intermittent
exception is claimed.

Each failure was recorded through `gate:classify` as
`SELF_CLASSIFIED_PRE_EXISTING`, based on contextual source evidence, not merely
the retry result:

- The dashboard tests, dashboard page, session-action hook, session card, backend
  routes/storage and PhotoStrip were verified byte-identical to pre-task HEAD.
- Those dashboard cases create server sessions/photos via API, not queued
  captures. The modified upload/discard branches are dormant when their queue
  is empty. The no-photo case does not create any photo at all.
- The label mismatch has direct static evidence: unchanged PhotoStrip explicitly
  returns `Detail of` plus the pin reference while the unchanged test expects
  `Pin P035` in visible text (the title attribute still includes that pin).

These are accountable pre-existing classifications, not a historical baseline
control run or a claim that classification makes the aggregate green. No ignored
baseline was added, no tier changed, and unrelated dashboard behavior was not
modified. The raw required-tier failure remains visible in the portable registry.

The development workflow restarted successfully, and the public landing page
rendered in the screenshot check. Signed-in discard behavior was exercised by
the authenticated browser cases above; the screenshot itself was signed out.
