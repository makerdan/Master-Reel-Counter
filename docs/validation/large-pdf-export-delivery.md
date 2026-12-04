# Large PDF export implementation and validation

## Authorization and execution context

The owner approved the streamed design in
`docs/superpowers/specs/2026-12-03-large-full-quality-pdf-design.md`, clarified
that 20 GB is a maximum only (a report may naturally be around 200 MB), and
explicitly requested implementation and testing.

The original investigation is retained in
`full-quality-pdf-busy-investigation.md`. Implementation uses revision 2 of
Unified task `bf98910b-7627-42d9-807e-c4b0b62c2cb7`, admitted before application
edits. Its earlier verification-only revision and results are preserved.
Classification is material compatibility, privacy, lifecycle, resource and
existing-workflow change; normal Regression Guard applies. The current
Regression Guard package identity is
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.

The lightest adequate registered workload is **test-heavy**, combining schema,
migrations, types, unit tests and browser tests. Invocation:

```
TASK_ID=bf98910b-7627-42d9-807e-c4b0b62c2cb7 \
TASK_PLAN_FILE=.local/tasks/bf98910b-7627-42d9-807e-c4b0b62c2cb7.md \
npm run gate:run -- --id bf98910b-7627-42d9-807e-c4b0b62c2cb7 --tier test-heavy
```

The bound revision's committed results and tested fingerprint are recorded by
the existing runner in
`docs/validation/unified-registry-v2/tasks/bf/bf98910b-7627-42d9-807e-c4b0b62c2cb7/manifest.json`
and its referenced immutable events/objects. Consult those observed results,
not the existence of this handoff, for validation status. Filtered diagnostics
do not satisfy the full tier. The empty baseline catalog remains unchanged.
Separate read-only verification was not selected.

Controlled diagnostics observed before the complete tier:

- The real SDK cancellation case passed for credential retrieval, token
  exchange, resumable setup and an active body request (diagnostic run
  `aaf5604e-a842-48aa-bc48-b096a8e16d3c`).
- The explicitly enabled private-storage probe passed with a synthetic PDF
  smaller than 1 MiB: upload finalization, exact HEAD size, attachment filename,
  a 64-byte HTTP 206 range and confirmed DELETE cleanup (diagnostic run
  `638fa61e-6b15-4df3-8577-323e76ed7f74`). It used no user photos/session data.

These are observed individual case outcomes, not full-tier PASS claims. The
runner's imported-case attribution limitation can mark a filtered diagnostic's
overall evidence incomplete even while its native case record says passed;
the required complete tier is still authoritative.

## Requirement-to-delivery map

| Requirement | Delivered boundary and detecting guard | Evidence and limits |
|---|---|---|
| R1: maximum only, valid PDF offsets | `pdfOutput.ts` counts before forwarding, accepts 20,000,000,000 and rejects one more with `PDF_EXPORT_TOO_LARGE`. `largePdfDocument.ts` version-checks PDFKit and writes 8-byte xref-stream offsets. `large-pdf-cases.ts` checks exact/invalid counts, natural 200 MiB output, offsets above 4 GiB/ten digits, and small/sparse PDFs using `pdfinfo`. | Routine tests reuse bounded chunks or sparse files, not 20 GB allocations/transfers. The prior classic xref ten-digit truncation fails these offset assertions. |
| R2: streaming and resource accounting | `pdfGenerationOutput.ts`, `pdfJobRepository.ts`, and migration `0034_pdf_export_jobs.sql` persist ownership/attempt/state/progress/output and reserve actual written bytes plus a bounded window. Existing four/two generation limits and separate 256/128 MiB encoded-buffer budgets remain. Durable queued/remote metadata does not reserve local buffers; a claimed local generator must acquire them. The bounded metadata cache can replace remote entries without evicting a local reservation. Tests cover these distinctions, slow sinks, cancellation, duplicate starts, stale completion, deletion outage/backoff and accounting settlement. | No whole-output concat in either renderer. A 200 MiB synthetic stream is consumed without retaining its complete output. A missed deadline alone never frees unknown running work. |
| R2: worker and cleanup lifecycle | A six-hour deadline aborts each renderer; shutdown aborts owned exports before the existing bounded drain. Local restart recovery requires matching kernel/PID namespace plus proof the recorded process identity no longer exists. Unknown remote ownership remains held, not falsely reclaimed. Private attempt keys are never reused. Durable cleanup retries retain charges until deletion succeeds. | Same-namespace dead-process recovery and unknown-namespace refusal are covered by isolated database fixtures. This does not prove arbitrary remote-host termination or multi-hour hosting lifetime. |
| R3: protected native downloads | Current ownership/session access and expiry are checked before each 15-minute GET grant. Output stays in the configured private storage namespace. Stored PDF attachment metadata preserves the selected filename. Ready output remains available for 24 hours. Status exposes only safe progress/failure fields, not storage paths or grants. | Existing authorization routes/tests remain; download success now returns a small access grant or redirects rather than streaming a Buffer. Failed storage/signing has a safe dedicated code. No grant is logged or persisted by the client. |
| R3: both clients/layouts | Session and Dashboard start only the confirmed quality, track/cancel late starts and stale progress, fetch a small grant, then hand off to the native download manager. Handed-off jobs are detached before dialog cleanup. `export.spec.ts`, `dashboard-actions.spec.ts` and shared helpers assert selected-only starts, busy retry, late-result fencing, native download and no PDF Blob. | The UI says “PDF download started,” not “complete.” This does not claim browser completion, automatic resume after signed-URL expiry, or universal reader support for a 20 GB PDF. |
| R3: report content and working memory | Existing normal/exploded layout primitives and Full/Standard photo transforms are preserved. Rendering checkpoints drain output between images. Normal linked details load individually, rather than retaining an unbounded parent/detail image group. The synchronous exploded-renderer compatibility API remains available for existing consumers. | Existing photo, rotation, caption, content/link and exploded-layout cases run alongside the new writer/stream cases. Output-buffer ceilings do not purport to bound all native image-decoding RSS. |
| R4: honest delivery | Existing local runner records observed results. An explicitly enabled, sub-1-MiB private-storage probe checks real upload finalization, attachment headers and byte ranges; routine portable units do not require cloud credentials. | No production sessions, photos, database, logs or deployments are used. There is no actual 20 GB cloud-transfer evidence in this task. |

## Architecture and operations

- Coordinator and renderer are the existing Express application; PostgreSQL is
  authoritative across instances, with short transactions and a shared
  transaction-level lock for admission and incremental storage accounting.
  Local maps hold only live controllers and bounded metadata.
- The transfer agent is the existing Google Cloud Storage SDK's resumable,
  CRC32C-validated write stream with 1 MiB chunks. HEAD verification and
  deletion use bounded, signed requests through the existing storage boundary.
  Read grants rely on stored attachment metadata; no public ACL is introduced.
- Each active writer uses its own SDK/auth client with job-scoped cancellation
  on subject-token retrieval, token exchange, resumable-session setup and body
  requests. A loopback HTTP fixture exercises the real SDK in all four phases,
  rather than equating destruction of a wrapper stream with cancellation.
- PDFKit page buffering is explicitly disabled. Buffer-backed images do not
  enter its filename registry; pending asynchronous image references are
  counted until their data is safely written, and checkpoints wait for them
  before continuing. The cache guard checks streaming pages and alpha-image
  reference settlement without evicting unwritten objects.
- States are queued, running, ready, failed, cancelling, cancelled and expired.
  Ready requires successful finalization, exact size verification, and a
  conditional current-runner transition. Cancellation cannot free a running
  slot before writer/transport-close acknowledgement. A ready file is not
  deleted on its first download.
- Untriggered admissions retain the previous 15-minute queue lifetime, not a
  six-hour capacity hold. The six-hour generation deadline starts on a
  successful claim. Separate clock-controlled local and database guards cover
  abandoned admissions and a late-but-valid generation start.
- Temporary-output ceilings are 80 GB global and 40 GB per account, distinct
  from photo quotas. They are ceilings, not preallocation. Admission reserves
  no 20 GB storage allocation. Incomplete storage responsibilities and retry
  state are durable. Cleanup is single-flight per process, bounded per pass,
  with retry backoff; expired files stop receiving fresh grants.
  A database fixture races two virtual 20 GB reservations against retained
  output and verifies that only one can fit the account ceiling, with charges
  settling after confirmed cleanup. No matching cloud data is allocated.
- Existing owner-only PDF diagnostics/cancellation remain owner-protected and
  use durable job metadata, without publishing storage keys or read grants.
- No replacement database, new provider, hosting service, paid provisioning,
  startup DDL or production migration hook was added. The physical schema is
  represented in Drizzle and the normal migration files.

## Remaining boundaries, not success claims

### Isolated schema transition proof

The exported candidate was created in a run-owned disposable PostgreSQL
database, inspected using the application's canonical `readReleaseSchema` /
`releaseSchemaFingerprint`, then compared after executing migration 0034 on the
exact prior candidate. Its fingerprint is
`fe35208d9f888fec8283e0235b8efc13dc829fec78685a2778ea662114c0f329`.
Dropping only `pdf_export_jobs` restores the prior candidate
`475a6fcbb49db6c20a9cf93c9c773934d94cab5eb6dc3cdaa5ba5e80cc28783f`.
The table and its primary-key/owner/expiry indexes are the complete delta.
No prior reviewed fingerprint was rewritten. Publication preflight accepts
only this exact pair or its exact composition with an already-reviewed prior
pair; mutated source/candidate metadata and explicit old-only overrides still
fail closed. This is an isolated compatibility proof, not production schema
discovery or permission to publish.

### Hosting and transfer

The checked-in deployment configuration selects Autoscale. That does **not**
establish that its actual runtime will keep a six-hour background export alive.
No published revision, runtime configuration or production behavior was probed.
Do not activate or advertise guaranteed multi-hour production generation solely
from local tests. If the existing host cannot provide the needed lifetime,
present the smallest always-on execution option for separate approval; do not
silently change hosting.

A remote worker whose termination cannot be proved keeps its running capacity.
This is intentional fail-closed behavior, not an automatic cross-host recovery
claim. Operations must establish termination before reclaiming that ownership.

An actual 20 GB generation/storage/download exercise needs separate approval
because of transfer time, storage and bandwidth. Count-only, 200 MiB discarded
streams, sparse-offset documents and a small cloud probe are not that exercise.
Likewise, starting a native download does not prove the user's disk, connection,
browser, or PDF reader can complete/open every file below the maximum.
