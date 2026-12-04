# Full Quality PDFs up to 20 GB

## Status and authorization

The user approved this written specification and clarified that **20 GB is a
maximum only**: a typical PDF may be around 200 MB. This is an approved design,
not an implementation or a claim that 20 GB exports already work.

The earlier investigation remains valid. Its verification-only execution plan
does not authorize implementation of this design. After specification approval,
amend the existing local plan through the supported gate route, preserving its
identity and earlier evidence. No product implementation starts before that
amendment and its guard pass.

No production data or logs, production test writes, deployment, hosting changes,
paid infrastructure provisioning, or replacement storage provider are authorized.
Any necessary hosting change must be presented for separate approval.

## Goal

Generate and download one valid Full Quality PDF of up to **20,000,000,000
bytes**, inclusive. Here GB means decimal GB, not GiB. Preserve original image
resolution, existing orientation handling, report content, filenames, navigation
links and both normal and exploded layouts. Standard Quality remains available.

The ceiling is not a target, minimum size, preallocation or fixed per-job
storage reservation. A naturally 200 MB PDF stays approximately 200 MB. Never
pad reports, inflate their content, or reserve 20 GB upfront merely because
that amount is allowed.

A size ceiling is not a promise that every reader or phone can open such a
large document. Generation and download support must be distinguished from
third-party PDF-reader compatibility.

## Verified constraints

- `server/lib/pdfExportCapacity.ts` currently limits output to 64 MiB and
  reserves that amount per admitted job.
- Both renderers in `server/routes.ts` collect output chunks and concatenate
  them into a single Buffer. Increasing the ceiling would not remove that
  whole-file memory requirement.
- Both export clients fetch completed PDFs into a Blob before initiating a
  download. This is unsuitable as the required 20 GB download mechanism.
- The installed PDFKit finalizer writes classic cross-reference entries using
  `` `0000000000${offset}`.slice(-10) ``. Offsets beyond 9,999,999,999 are
  truncated. Storage streaming alone cannot make this writer produce a valid
  20 GB file.
- PDF jobs currently live in process memory. Cross-instance routing and
  termination of the generating process cannot be treated as durable execution.
- The application already has private Google Cloud Storage access through its
  existing object-storage boundary. Google documents a 5 TiB object limit.
  Replit documents stream-based App Storage operations, but does not document
  an end-to-end 20 GB export guarantee.

References:

- https://docs.replit.com/features/data-and-storage/object-storage
- https://docs.replit.com/features/sdks/object-storage-javascript-sdk
- https://cloud.google.com/storage/quotas
- https://docs.replit.com/features/publishing/deployment-types

## Chosen architecture

### 1. Generate only the chosen quality

Keep the Full/Standard chooser, but start generation after confirmation rather
than generating both versions speculatively. This avoids spending time,
working memory and temporary storage on an unselected multi-gigabyte report.
The same rule applies to Session and Dashboard, normal and exploded exports.
The Session single-quality path uses the same job contract.

Keep the existing generation concurrency ceilings: four globally and two per
account. Do not increase them merely because output files become larger.
Preserve the existing 64/16 global/account job-metadata ceilings.

### 2. Separate output size, buffering and storage accounting

The 20 GB ceiling applies to final output bytes, not to a RAM reservation.
Use a backpressured stream from the renderer to a private temporary object.
Count bytes before forwarding each chunk. At 20 GB + 1 byte, stop generation
and storage transfer and report a dedicated safe size-limit failure.

Never concatenate the complete output, retain it in a Buffer or read it back
to memory for download. Storage clients must use bounded transfer chunks.
Maintain independently bounded encoded-output buffering; do not replace the
current memory protections with a 20 GB memory allocation.

Initially retain the current 256 MiB global / 128 MiB account output-buffer
budget and at most 64 MiB reserved output-buffer allowance per running job.
These are pipeline-buffer budgets, not a claim to bound total process RSS.
Photo decoding, PDF object metadata, image caches and database materialization
need separate measurement and bounded behavior.

Temporary output storage is a distinct allowance, not part of the user's photo
storage quota. Charge actual output bytes plus a bounded in-flight write
allowance, acquired incrementally before forwarding more data. Do not reserve
the 20 GB maximum at admission. Initial aggregate temporary-storage ceilings
remain 80 GB globally and 40 GB per account; these are upper bounds, not
preallocated space. A completed object charges only its actual size until
deleted. Counters and incremental write reservations must be shared across
workers, transactional, and safe under simultaneous writes. Release unused
write allowance without forgetting bytes still held by partial objects.

### 3. Make the PDF writer large-file compatible

Preserve the existing report renderers and PDFKit layout APIs where possible.
Introduce a focused, version-checked writer boundary capable of modern PDF
cross-reference streams with offsets wider than 32 bits and wider than ten
decimal digits.

Do not patch installed node_modules, widen classic xref fields into an invalid
format, mask overflow, or assume setting a PDF version string fixes offsets.
A maintained writer extension is preferable to rewriting both report layouts,
but it must pass the format and reader tests below before selection is final.
If a compatible extension cannot preserve the current report contracts, stop
and present the concrete alternative rather than silently replacing the engine.

Audit internal image/page caches as well as the output stream. Streaming the
destination is insufficient if the renderer keeps all encoded images or page
content alive until completion. Never evict objects before their references
have been written safely.

### 4. Persist jobs and supervise execution

Use the existing PostgreSQL database for job ownership, session/layout/quality,
state, progress, output byte count, private object key, attempt identity,
timestamps and cleanup state. Do not put PDF bytes in the database.

States are queued, running, ready, failed, cancelling, cancelled and expired.
Publish ready only after the object upload has finalized successfully and the
current attempt still owns the job.

Each attempt gets its own private object key and cancellation signal.
Duplicate start/trigger requests must not launch duplicate generation.
Conditional updates fence stale workers from completing or overwriting a
newer attempt. Durable cleanup records retain responsibility for abandoned
objects until deletion is confirmed.

Run generation outside the request-response lifetime through a supervised
execution path. Establish an initial six-hour generation deadline, distinct
from completed-file retention. Cancelling or reaching that deadline stops the
renderer, storage requests and downstream streams.

A missed heartbeat alone is not proof that an old worker stopped: do not
release its running reservation and launch overlapping replacement work based
only on age. Require cancellation acknowledgement or verified worker
termination before reclaiming that running capacity. Clearly report an
interrupted job rather than implying generation can resume from an arbitrary
PDF byte offset.

Before relying on this in the published app, verify that the actual hosting
model supports this execution lifetime and termination handling. Do not
silently assume an Autoscale process is an always-on worker or switch hosting.
An unavailable execution capability blocks activation of 20 GB support and
must be reported with the smallest hosting change needing approval.

### 5. Download without a browser Blob

Keep the existing authenticated download entry point. Before issuing access,
check current identity, job ownership, session access, ready state and expiry.
The browser starts a native download rather than `fetch(...).blob()`.

Prefer a short-lived, read-only storage download grant after that check, with
the filename and attachment disposition preserved. The object stays private:
never turn its ACL public. Treat the grant URL as a bearer capability; exclude
it from logs, analytics, persisted browser state and referrer-bearing pages.

The grant should permit a download that started before expiry to finish.
Support byte-range delivery and return through the authenticated endpoint to
obtain renewed access when a fresh request needs an expired grant. A grant
cannot promise immediate revocation after issuance; its maximum validity is
15 minutes. New grants always recheck current access. Do not claim a browser
can automatically resume a many-hour transfer with an expired grant unless
that exact browser/storage flow has been demonstrated.

If the existing storage-signing capability cannot produce a suitable GET
grant with attachment headers, evaluate an authenticated range-streaming
gateway against actual hosting limits. Do not fall back to whole-file
buffering or promise an unverified 20 GB proxy response.

Do not delete a completed object on the first download response. Retain it
for 24 hours after completion so retries can request fresh authorized access.
Exclude expired jobs from new downloads, then delete their objects through
the tracked cleanup lifecycle.

### 6. Cancellation, cleanup and failure messages

Preserve session/account invalidation and identity isolation. A terminal job
must never publish output after access was removed or cancellation completed.
Keep the existing chooser-close and identity-change cancellation behavior for
jobs not yet handed to the browser's native download manager.

Delete partial objects on failure/cancellation. Retry failed deletions from
durable cleanup state with bounded work per pass. Do not release retained
storage accounting as though deletion succeeded while the object still exists.
Release generator and buffer reservations exactly once when work stops.

Keep admission overload distinct from output too large, unavailable photos,
storage-transfer failures and interrupted generation. Public errors use safe
allowlisted messages, never raw storage errors or private object identifiers.
Progress shows generation/upload state; after native download handoff, say
“Download started,” not “Download complete.”

## Verification and acceptance

Use isolated fixtures, not production sessions or photos.

| Boundary | Required evidence |
|---|---|
| Output ceiling | Accept exactly 20,000,000,000 counted bytes; reject one more. Use virtual/synthetic counters for routine tests without allocating or uploading 20 GB. |
| Ordinary-size reports | A controlled approximately 200 MB output retains its natural byte count and charges actual storage plus only bounded in-flight allowance; admission never reserves 20 GB and no padding is added. |
| PDF validity | Verify offsets beyond 4 GiB and ten decimal digits are represented correctly. Inspect a small real report using an independent PDF parser/checker; separately validate a sparse large-offset PDF fixture with content after 10 GB. Verify both layouts, images and internal links. |
| Streaming | A deliberately slow storage sink backpressures generation without unbounded queued chunks. Cancellation stops real transport setup/body work, not just a wrapper stream. |
| Lifecycle | Concurrent starts, failed storage finalization, cancellation, lost ownership, stale workers and cleanup retries cannot leak capacity, expose partial output or publish a stale result. |
| Authorization | Foreign accounts, revoked session access and expired grants cannot obtain fresh downloads; objects stay private and signed capabilities are absent from logs. |
| Browser flow | Both clients and layouts create only the selected quality, poll progress, handle failures and initiate a native download without a whole-PDF fetch or Blob. |
| Compatibility | Existing Standard and Full reports preserve content, rotation, filenames, page navigation and cancellation behavior. |
| Real large-file operation | A separately authorized controlled large-file generation/storage/download exercise measures actual memory, integrity, elapsed time and hosting behavior. Count-only and sparse-file tests are not an end-to-end 20 GB success claim. |

Actual 20 GB cloud transfers can consume material storage, bandwidth and time.
Do not perform them implicitly while preparing or unit-testing this change.
Obtain approval for the controlled transfer before that acceptance exercise.
If it has not run, report **implementation checked; end-to-end 20 GB operation
unverified**, not “20 GB verified.”

## Execution and delivery boundaries

This is one export capability delivered in ordered, independently checkable
increments: writer/storage primitives; job lifecycle and resource accounting;
both renderers; both clients; integrated validation. Do not create unrelated
services, dashboards, analytics or backlog batches.

Retain the current application structure, existing storage provider,
authorization and report-layout code where compatible. Small focused modules
should own the PDF writer extension, object sink, job lifecycle and client
download handoff; avoid expanding `server/routes.ts` further.

The implementation is a material compatibility, privacy, lifecycle and resource
change. Its amended plan must use normal Regression Guard coverage rather than
the investigation's self-satisfying declaration. Map each material boundary in
the table above to a concrete test case and delivered evidence.

The intended adequate existing tier is **test-heavy**:
`docs/validation/manifest.json` includes unit tests, schema/migration contracts
and browser tests. The valid baseline catalog currently has no records.
The user has approved this written specification. The tier is not yet rebound:
amend and guard the existing execution plan before implementation, including
the maximum-only clarification and incremental storage accounting. Preserve
historical runs.

Shipping code, passing local checks, confirming real 20 GB operation, activating
hosting support and deploying are separate outcomes. Do not mark all of them
complete because a configuration constant changed.
