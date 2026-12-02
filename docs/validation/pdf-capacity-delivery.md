# Bounded PDF export capacity

## Admission and scope

- Assigned work: prevent repeated PDF exports exhausting server memory.
- Local identity: `9803face-1b42-475b-817e-b2b07c303715`, sealed revision 1.
- Stable claim: `native-1349-pdf-export-capacity`; specification:
  `docs/validation/pdf-capacity.spec.json`.
- Agent-first `gate:guard --tier test-heavy`: **ADMITTED**, before application edits.
- Unified full-contract pin:
  `adf23227add37a8fe513f7907baacfbe63cc9c5cf1eb1bed1b6aaa27401657b5`.
- Regression Guard: normal, material reliability/error-path/resource-lifecycle
  changes; contract
  `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Baseline catalog inspected successfully: schema version 1, empty records.
- No quality, layout, production-data, deployment, or owner-only job-control
  authorization change. Separate read-only verification was not selected.

## Delivered policy

`server/lib/pdfExportCapacity.ts` owns process-local reservations across standard,
exploded, and direct PDF generation. Each account can reserve two generators,
preserving the existing speculative Full + Standard chooser. The server can
reserve four. Start admission reserves up to 64 MiB output per job before
generation; combined reservations and retained output cannot exceed 256 MiB
globally or 128 MiB per account. Retained metadata is capped at 64 jobs globally,
16 per account. These are output budgets, not a claim to cap total process RSS:
PDFKit, photo decoding, transient concatenation and socket buffers also use memory.
No cross-process quota or durable billing allowance is implied.

Output chunks are checked before collection; over-budget output is discarded
with an allowlisted failure. Repeated generation requests for one job do not run
the generator again. Pending jobs expire after 15 minutes; completed metadata and
output expire after two minutes. Admission and the existing minute sweep remove
expired jobs. Failure releases reservations in `finally`; completion releases the
active slot and charges actual retained bytes. Downloads hold their reservation
until the stream finishes or fails, not merely until removal from the job map.

Authorized invalidation and expiry detach running jobs so they cannot publish
output. A still-running generator keeps its reservation until its `finally`
settles; expiry must not create capacity by pretending live work has stopped.
Photo boundaries and final retention reject detached jobs. Pending/settled jobs
release immediately on invalidation. No per-account history grows indefinitely.

Start refusal is HTTP 503 with `Retry-After: 5` and the shared
`PDF_EXPORT_BUSY` failure. Public busy responses contain no resource counters,
paths, provider details or echoed error messages. Session and Dashboard use the
allowlisted message, retain both quality options and reopen fresh paired starts
from Try Again. The single-quality session path also handles start refusal.
Late start responses cannot replace the current chooser's job references.

## Requirement-to-delivery map

| Label | Required recurrence protection | Delivered assertions and boundary | Observations |
|---|---|---|---|
| R1 | Repeated requests cannot allocate unlimited generators, retained bytes or job metadata; terminal paths release once | `server/__tests__/pdf-capacity-cases.ts`, imported by `server/__tests__/routes.test.ts`: independent active/byte/metadata ceilings, paired account admission, global/account refusal, pending/completed expiry, held invalidation, no early download release, duplicate settlement, chunk-size rejection, no restarted completed jobs. Actual HTTP routes hold generation pending, assert no allocation on account/global/direct refusal, prevent duplicate generation, fail and recover, invalidate pending work, generate a real successful PDF and download it before fresh admission. | Focused diagnostic `ca75d661-9e1e-4fce-badd-af3a76d9a7b7`: three cases passed, zero failed. The filtered evidence adapter reported INCOMPLETE because native cases are attributed to the imported module rather than the entry file. Full-tier unit execution is required; this is not a tier PASS. |
| R2 | Session and Dashboard show safe busy guidance and recover with fresh paired quality jobs | `tests/pdf-capacity-helpers.ts`, called by `tests/export.spec.ts` and `tests/dashboard-actions.spec.ts`: standard and exploded starts return busy with a sensitive sentinel; both options remain available, no generator starts, safe guidance excludes sentinel, Try Again obtains two fresh jobs, Standard selection downloads successfully. | Session cases both passed on attempt zero in diagnostic `425183e6-bd30-4d01-aa45-dec43ace3488`; full-tier browser execution covers Dashboard and all existing export cases. |

The original unbounded map cannot reject the third account request before
allocation; the previous generation route also runs the same job twice. The
former UI discards non-OK start payloads and cannot display the expected busy
message. These observable differences make the guards detect the recurrence
without mutating production or running unsafe negative controls.

## Validation records

Bound workload: `docs/validation/manifest.json`, `test-heavy`, 2,040,000 ms.

```sh
env -u REPLIT_DEV_DOMAIN \
  TASK_ID=9803face-1b42-475b-817e-b2b07c303715 \
  TASK_PLAN_FILE=.local/tasks/9803face-1b42-475b-817e-b2b07c303715.md \
  npm run gate:run -- --tier test-heavy
```

The first complete bound run `42b7b1f7-f2cf-4a80-9e4e-d87618080daa` reached all
18 non-browser steps successfully. Browser-tests executed 246 tests: 243 passed,
2 skipped, and one existing session-PDF-retry case failed because Retry Again
reopened the chooser without repeating the unpinned-entry warning. The assigned
browser workload also includes the previously observed mobile photo cooldown
case; it passed in this run. The warning-loss case was then rerun through the
supported bound diagnostic as `f2e84b3a-6223-479b-9f20-4ec089f53a7b` and failed
again, confirming recurrence rather than intermittency. The retry callback now
returns through the existing export preflight so the warning is shown before
fresh paired jobs. The same case then passed in diagnostic run
`484219ee-ccfb-4bc2-9674-7c6931603e5c` (one selected, executed and passed); the
gate correctly labels filtered diagnostics INCOMPLETE. Final bound run
`13739fef-9055-48f0-ae1a-2fbc65b0de6e` passed all 19 registered steps with no
omitted steps. Its browser step passed 244 tests and skipped 2; the previously
observed mobile photo cooldown case passed. The full run took 27m 13s, with
browser-tests taking 22m 19s. Local Chromium and mobile Chromium are enabled;
WebKit is CI-only unless explicitly enabled.

That PASS preceded the task's final sync with `main`. The sync brought in
existing PDF cancellation lifecycle work; the merge keeps both the cancellation
signal and per-job capacity settlement paths, plus both busy-retry and
cancel/reopen browser cases. A fresh bound `test-heavy` run is required against
this rebased tree before task completion; the earlier PASS does not cover it.

Prior diagnostics:

- `141b47cf-5df6-47a3-bf3b-7b7c28825d22`: the previously reported mobile durable
  429 cooldown case passed its assertions, but the diagnostic was INCOMPLETE
  because source edits overlapped execution. No baseline exemption was created;
  the full tier rechecks it.
- `7c86649c-0c94-45e3-a18d-319cf5184b0f`: compiler caught literal-inferred
  constructor limit types in test fixtures. Fixed with an explicit numeric
  limits type; later compiler-first session diagnostics passed.
- `git diff --check`: passed before full-tier dispatch.

## Remaining boundaries

The finite budgets deliberately reject unusually large PDFs instead of reducing
their quality. A busy user can wait for completion/expiry or export a smaller
session. Generator reservations are process-local, not shared across autoscale
instances. Socket-disconnect stress and delayed old-response browser coverage
are supplementary test-only follow-up candidates, not deferred R1/R2 delivery.
