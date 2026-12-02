# User-requested PDF cancellation

## Admission and scope

- Native assignment: 1350; local identity `07a0080f-4408-4641-b870-cc4a4502da03`,
  sealed revision 1, bound to **test-heavy**.
- Pre-implementation `gate:guard`: **ADMITTED**. Baseline catalog was valid
  and empty; no ignored failures were authorized.
- Failure Gate contract:
  `adf23227add37a8fe513f7907baacfbe63cc9c5cf1eb1bed1b6aaa27401657b5`.
- Regression Guard contract:
  `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Scope remains user-requested cancellation, not owner administration or the
  separate export memory-budget task. No deployment, quality or layout change.
- Light assessment: retained the existing job map, authorization, photo transport,
  task tracker and validation workloads; shared only the client attempt lifecycle.
  No new worker framework, persistence service or review requirement was added.
- Separate read-only verification: not selected.

## Delivery map

| Label | Recurrence | Delivered guard and detecting assertion |
|---|---|---|
| R1 | Cancelling a report leaves reads/rendering active, retains results, or affects another account/session | `server/__tests__/routes.test.ts`, `PDF cancellation stops owned reads, releases work and rejects foreign users and sessions`: real standard/exploded routes, held readable sources, observed transport abort and source destruction, renderer destruction, settled task counters, absent progress/download/generation after cancellation, and an untouched job owned by a different approved collaborator. Wrong-user and wrong-session cancellation return the same 404. |
| R2 | A cancelled attempt's late response overwrites a fresh export or initiates a download | `tests/export.spec.ts` and `tests/dashboard-actions.spec.ts`, named `PDF cancellation fences late starts and progress after reopening` cases via `tests/pdf-cancellation-helpers.ts`: release stale start replies only after reopening, require cancellation rather than generation of those IDs, cancel held polling, release stale completion, require the fresh dialog to remain open without feedback/download, then complete only the fresh chosen job and cancel its unused quality sibling. Existing `session PDF retry reconfirms unpinned entries and downloads a fresh job` also guards warning re-confirmation and a fresh download. |

The old client behavior would generate late-start IDs, never issue owned-job
DELETE requests, and resume stale confirm continuations. The old server lacked
the DELETE route and did not propagate user cancellation to the photo source.
These assertions therefore detect the original recurrence at its owning layers.

## Runtime behavior and limits

- `DELETE /api/sessions/:id/export/pdf/:jobId` requires current session access
  and the exact requesting account's job, without exposing foreign job metadata.
- Both qualities are tracked per attempt. Closing, replacing, changing identity,
  unmounting, or page hiding aborts local work and sends best-effort authenticated
  keepalive cancellation. Late start replies are cancelled rather than generated.
- Report-only photo reads propagate cancellation through signing and transfer.
  Local streams are destroyed, photo batches and rendering yield cooperatively,
  and cancellation clears output chunks and retained job buffers.
- Native image conversion is cooperative, not preemptive: stream destruction,
  the existing finite conversion timeout, and post-conversion checks prevent
  subsequent rendering/publication. Database calls retain their existing bounds.
- Generators check job identity before publishing and do not convert cancellation
  into a failed downloadable result. Cleanup settles the existing active counters.
- Dashboard's existing dropdown closes and releases its modal/focus locks before
  opening the quality dialog. Session retry actions re-enter the normal export
  path, preserving the existing warning for entries without photos.
- Browser/process crashes and lost network messages cannot guarantee delivery of
  a cancellation request. Existing server expiry remains the final cleanup path.

## Validation evidence

Canonical workload: `docs/validation/manifest.json`, **test-heavy**, including
`unit-tests` and `browser-tests`. Use:

```sh
TASK_ID=07a0080f-4408-4641-b870-cc4a4502da03 \
TASK_PLAN_FILE=.local/tasks/07a0080f-4408-4641-b870-cc4a4502da03.md \
npm run gate:run -- --tier test-heavy
```

Authoritative observed results, target fingerprints, revision and bounded cleanup
evidence are recorded by the gate under this identity in the portable registry.
Filtered diagnostics do not establish a full-tier PASS. An attempted standalone
typecheck diagnostic was rejected as an unsupported diagnostic step; no unguarded
workload was substituted. Early server diagnostics exposed a fixture teardown
ordering error: deleting a fixture session after its isolated schema had already
been dropped. The redundant delete was removed; schema-owned cleanup remains.

First full run `55eb1e4e-22be-4402-bab9-c31295c23c8e`: **FAIL**. All first 18
registered steps passed, including the new backend lifecycle/ownership case.
Browser results: **240 passed, 2 failed, 2 skipped, 0 flaky**. The failures were
Dashboard's blocked clicks after cancelling its modal and Session retry skipping
the expected entries-without-photos warning. Both are handled within R2 and the
approved requirement to preserve fresh-job retries; neither was ignored.

The previously reported mobile-photo-upload cooldown mismatch is **not** ignored:
that case passed in the first full run while retaining the real persisted
120-second deadline assertions. The full workload remains unchanged. Later
diagnostics and the required final full-tier result are retrievable under the
same local identity; only a full run against the delivered target can establish
completion.

The Dashboard correction was exercised by diagnostic
`cdbb0b69-fbe7-41ac-a42e-376783a4914d`: its one selected browser case executed
and passed with zero failures/skips. The diagnostic itself is **INCOMPLETE**,
because this handoff was edited while it ran; it is not full-tier evidence.
The final full run must use a stable target, including documentation.

Session diagnostic `da97e97a-06df-4305-b1f9-29c717936ed0`: **SUCCEEDED** at the
case level, two selected/executed/passed cases, no failures or skips. These were
cancel–reopen and warning-preserving retry with a fresh download. Its overall
gate status is **INCOMPLETE** by design because a filtered diagnostic cannot
replace the full tier.

The development workflow was restarted after the completed code changes and
served the public landing page successfully. Authenticated export behavior is
verified by the browser cases, not by that signed-out preview screenshot.
