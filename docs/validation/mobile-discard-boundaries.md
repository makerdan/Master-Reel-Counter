# Mobile discard boundaries: requirement-to-delivery handoff

## Scope and governing revision

This delivery repairs session/owner-bound discard confirmation, durable deletion,
failure recovery and local upload continuation ordering. It preserves upload policy,
server registration and already committed server photos.

Unified execution identity: `544932a6-ed61-449c-a090-58176c73b1bc`, revision 2.
The original assignment authorized the discard repair. The owner subsequently
authorized a test-only correction to the existing contradictory controlled-429
browser fixture. The supported amendment retained the same identity and
`test-heavy` binding; the revision-2 preflight returned ADMITTED before that edit.

Regression classification is normal/material for destructive action,
data integrity, concurrency and recovery. The companion contract is
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
Separate independent review was not selected.

## Requirement map

All browser cases below live in `tests/mobile-photo-upload.spec.ts`.

| Requirement | Implementation | Detecting browser case and assertions |
| --- | --- | --- |
| R1: Delete exactly the confirmed session/owner set | MobileCaptureView snapshots queue IDs, owner and session. `clearQueuedPhotos` deletes only that exact set in one IndexedDB transaction and rejects ownership/session mismatches. | `discards only the confirmed session and owner photos and preserves them after reload`: seed A, same-owner B and a foreign-owner sentinel; confirm A; compare every remaining ID, metadata field and byte before and after reload. |
| R2: Acknowledge only durable success; retain retry on failure | The confirmation stays open during cleanup. Failed cleanup retains the queue and displays an actionable inline error; retry targets the same snapshot. Only committed cleanup removes the UI rows and previews. | `keeps failed discard visible and retryable until IndexedDB deletion succeeds`: abort the real owning transaction; assert retained record and error, then retry and assert durable/UI agreement after reload. |
| R3: Preserve cancel, later captures and local upload ordering | Cancellation does not delete anything. Preparing/later captures are outside the dialog snapshot. The component aborts selected local work and a context-local fence prevents global drainer continuations from registering discarded IDs. Server commits are not rolled back. | `icon-only discard button still requires confirmation before deleting queued photos`; `does not discard a capture still preparing across the confirmation snapshot`; `stops an active local upload before it can register a discarded photo`: assert cancel retention, later capture survival after reload, and zero registration/server photos after controlled upload cancellation. |
| R4: Deterministic real-browser regressions and complete bound workload | Existing authenticated browser suite with real IndexedDB; controlled preparation, upload and transaction boundaries. No new services or production data. | Five focused discard cases passed in diagnostic `aeee840c-6b83-4c6d-b756-ad945e67963f`. The corrected 429 case passed in diagnostic `f128e931-c4d6-46d4-b0a4-5f669e4aba0d`. Full-tier acceptance is recorded in run `c91a8cc7-7b5c-4ea4-9734-adc83df82f75` below. |

## Authorized test-only correction

The existing controlled-429 test advertised a 120-second delay but required a
second request within 20 seconds. Revision 2 changes only its fixture to a
three-second advertised delay and asserts that the next attempt waits at least
three seconds, while retaining identity/byte-preservation and successful-recovery
assertions. Production cooldown/retry behavior is unchanged.

The corrected case passed on mobile Chromium in diagnostic
`f128e931-c4d6-46d4-b0a4-5f669e4aba0d`, against HEAD
`0fc67908d4e94245a0a05ebb04f6e19f1677041b` plus the test-only diff, fingerprint
`d6ee2ce419c07ec82ac1d70a8f36072ae2c0e5f1739826ce69b368d8cf68382f`.
That diagnostic was complete with one executed/passed case; its overall
INCOMPLETE state explicitly means filtered evidence is not full-tier acceptance.

## Durable validation evidence

The authoritative revision-bound run records are retained in
`docs/validation/unified-registry-v2/tasks/54/544932a6-ed61-449c-a090-58176c73b1bc/`
and their content-addressed objects under `docs/validation/unified-registry-v2/objects/`.
Each recorded run binds its plan revision, target HEAD/fingerprint, workload,
individual step outcomes and overall result. Environment-local expanded evidence
is under `.local/failure-gate-unified/runs/`.

The initial full run `5934530b-0391-4769-a37b-4c7ff75e8e7b` failed: all 18
non-browser checks passed; browser results were 237 passed, one failed and two
skipped. The sole failure was the contradictory 429 assertion described above.
It was not waived as a pre-existing failure. A later full run
`8dddfbb4-5bb3-4b6f-a6a2-1cae1f17c704` was interrupted before browser results;
the supported recovery recorded it as INCOMPLETE after the workspace restart
proved the runner had stopped. Neither run is treated as acceptance.

The final revision-2 full `test-heavy` run
`c91a8cc7-7b5c-4ea4-9734-adc83df82f75` **PASS**ed all 19 manifest steps:
all 18 non-browser checks and `browser-tests`. Browser results were 238 passed,
2 skipped, 0 failed (240 total); duration was 21.6 minutes. Target HEAD was
`3e88a9b000a53224580115985a5f65e78acf895c`, fingerprint
`904daf8eb1562aa9fee4c34e0dcc59f0cfd1feeab54a0fb717a3d642d3be74b9`,
with no target changes during execution. This handoff was updated after the run
to record its observed result; the update is documentation-only and changed no
application code, tests, configuration or workload.

The complete required dispatch remains:

```sh
TASK_ID=544932a6-ed61-449c-a090-58176c73b1bc \
TASK_PLAN_FILE=.local/tasks/544932a6-ed61-449c-a090-58176c73b1bc.md \
npm run gate:run -- --id 544932a6-ed61-449c-a090-58176c73b1bc --tier test-heavy
```

## Limits

No production/device queues, deployment or physical-device testing were used.
Mobile WebKit is CI-only in this environment. Cross-tab cancellation redesign and
browser termination during cleanup are separate follow-up work, not claims of this
delivery. Already registered server photos and uploaded objects are not deleted.
