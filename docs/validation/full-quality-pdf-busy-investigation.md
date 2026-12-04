# Full Quality PDF “busy” investigation

## Finding and limits

**Verified locally:** the existing resource enforcement intentionally refuses
admission when capacity is unavailable and rejects generated output above
67,108,864 bytes (64 MiB). Both paths use `PDF_EXPORT_BUSY`. Describing a
deterministically oversized report as temporarily “busy” is misleading: waiting
does not make the same oversized output fit. This is an error-classification /
recovery-guidance defect, not evidence that the output ceiling should increase.

**Production trigger remains unverified.** No production requests, data, logs,
deployment tools, or external services were used for this investigation. No
production behavior, capacity, quality, content, deployment, or user data changed.
The tests use disposable route schemas, synthetic photos and test-only output
injection; they do not reproduce the reported user's report.

The investigated checkout began at
`972c3ce6f8c451b36b2c192525bdd4cd0529f4e6`. Its commit subject says “Published
your App”; that label does **not** establish which revision served the reported
failure. No authoritative deployment-to-runtime revision evidence was available
in the inspected local records. Historical validation handoffs describe earlier
local implementations, not the current deployed instance.

The exact remaining questions are: which revision served the failure; whether
the selected quality's start returned 503 or an admitted job later reported a
terminal failure; and, for that job, the actual admission reason or rejected byte
count. A terminal busy code alone is not a production size measurement.

## Failure-path trace

| Stage | Observable contract | Owning implementation |
|---|---|---|
| Background admission | `POST /api/sessions/:id/export/pdf/start` or `/pdf/exploded/start` returns **503**, `Retry-After: 5`, `{failure: {code: "PDF_EXPORT_BUSY", message: ...}}`, **no job ID**, before allocating report data. | `server/routes.ts`, both start handlers; `PdfExportJobStore.admit` in `server/lib/pdfExportCapacity.ts` |
| Successful admission | HTTP **200** `{jobId}`; the generation GET returns **200** `{started: true}` immediately. Admission is independent of the quality query. | Same routes, plus generation GETs |
| Output collection | Every chunk is checked **before** adding it to retained chunks. Total output exactly 64 MiB is allowed; 64 MiB + 1 byte throws `PdfExportBusyError`. The collector drops chunks, destroys the output/document and rejects completion. | `assertOutput`; both route output `data` handlers |
| Terminal mapping | `safePdfFailureForError` maps that exception to `PDF_EXPORT_BUSY`; the job sets `complete: true`, failure and completion time. Progress returns HTTP **200** with this failure; failed download returns **500** with it, not an admission 503 and not `Retry-After`. Direct, non-job generation instead returns **500** with the mapped failure when headers have not been sent. | `server/routes.ts`, safe mapping, progress, download and generation catch blocks |
| Settlement | `finally` settles the generator. Failed output has no retained buffer, so active count and reserved bytes are released; bounded failure metadata remains until deletion or expiry. Successful jobs charge actual retained bytes. Download detaches the job but holds its buffer reservation until streaming settles. | Both generation finally blocks; download finally; `PdfExportJobStore.settle/delete/holdDownload` |

Admission checks include duplicate IDs, job metadata counts, active generators
and reserved/retained bytes, both globally and per account. Current bounds:
four active globally, two per account; 64/16 metadata jobs; 256/128 MiB
reserved/retained bytes; each admitted generator reserves 64 MiB in advance.
Completed outputs can therefore restrict admission even when no generator is
active. These process-local output budgets are not total process-memory bounds.
Retain them unchanged.

`assertOutput` also throws the same exception for missing or detached leases.
Authorized cancellation/invalidation generally removes the job and fences
publication; a terminal busy result is not, by itself, a uniquely named
output-limit reason. The controlled tests below establish the precise output
cause in their own fixtures only.

### Quality and client displays

`server/lib/pdfPhoto.ts`, `loadPdfPhoto`, rotates/normalizes input. **Standard**
fits it inside 1600 × 1200 without enlargement and encodes JPEG at quality 82.
**Full** keeps image resolution (subject to orientation/rotation); JPEG/PNG stay
in a supported encoding, while other encodings are normalized to PNG. Full is
not a guarantee of original byte-for-byte embedding. Neither quality has a
different PDF output ceiling. Source-photo reads have a separate 64 MiB limit;
read/decode failures map to `PHOTO_UNAVAILABLE`, not this output-capacity path.

Both the Session chooser (`client/src/pages/session.tsx`) and Dashboard chooser
(`client/src/pages/dashboard/hooks/useDashboardExports.ts`) start **both**
qualities speculatively and trigger each admitted job. Selecting Standard does
not mean a Full job was never started. The two account slots deliberately
support this pair; other tabs, retained PDFs, other users or metadata can still
affect admission.

Both clients:

- Save an unsuccessful start's allowlisted failure code per quality, then show
  it if the selected quality has no job after the chooser's short wait.
- Poll admitted jobs and return their terminal failure; download errors also
  parse the safe failure payload.
- Reconstruct the displayed message through `getPdfExportFailure` in
  `shared/pdf-export-errors.ts`, ignoring server-provided message text.
- Show **PDF Export Failed**, the same busy description, and a **Try Again**
  action that returns through the appropriate export flow with fresh jobs.

The Session single-quality path (`doExportPdf`) likewise maps start and
terminal failures through the shared allowlist. Neither client uses the
HTTP phase to distinguish a size failure in its displayed guidance.

Existing browser cases in `tests/export.spec.ts`,
`tests/dashboard-actions.spec.ts` and `tests/pdf-capacity-helpers.ts` cover safe
busy admission/retry and allowlisted terminal failures, but do not establish
the cause of a real production report failure. This task changes no client UI;
no new signed-in browser rendering verification is claimed.

## Controlled verification

All new cases are in `server/__tests__/pdf-capacity-cases.ts`, already imported
and registered by the unit entry `server/__tests__/routes.test.ts`.

1. **Real-boundary store case:** accepts 67,108,864 bytes, rejects 67,108,865,
   settles without deleting failed metadata, and admits a fresh Full/Standard
   pair. A third reservation is still refused.
2. **Photo-quality control:** loads the same generated 2400 × 1800 JPEG through
   the real `loadPdfPhoto`; Full stays 2400 × 1800 and Standard becomes
   1600 × 1200 with fewer encoded bytes.
3. **Actual route cases, standard and exploded layouts:** fill both account
   reservations and verify the third start returns 503/Retry-After with no
   generation. Cancel the held control, run the admitted Full job, inject
   controlled bytes through PDFKit's real output pipe at document completion
   to reach exactly 64 MiB, then emit one extra byte. Observe the actual
   collector, error mapping, progress and download contracts. Admit a fresh
   pair while failed metadata remains to prove no active/byte reservation is
   stranded. Run the same synthetic photo as Standard without injected bytes,
   download a real PDF successfully and prove paired admission recovers again.

No capacity method, threshold, admission outcome or failure mapper is replaced
with a canned result. The output assertion wrapper delegates to the original
method and records accepted/rejected totals. Only the Full document's output
is padded. **This is a controlled output-accounting probe, not proof that this
small synthetic photo naturally produces a 64 MiB report or a measured
Full-versus-Standard reduction ratio for production.**

The assertions detect an exclusive/inclusive boundary regression, a changed
admission or terminal HTTP contract, loss of safe failure mapping, or stranded
capacity. No unsafe negative control is needed.

## Bounded next actions

1. **Correct oversized-output classification separately.** Add a dedicated
   allowlisted size failure (for example `PDF_EXPORT_TOO_LARGE`) only when
   output exceeds the existing ceiling. Preserve admission 503/busy/retry
   behavior and cancellation fencing. Guide the user to Standard Quality or
   a smaller session; do not suggest that waiting alone fixes oversized Full
   output. Cover both renderers, direct/background routes and both clients
   with recurrence assertions. Do not alter quality or capacity limits.
2. **Make future capacity diagnosis precise without exposing report data.**
   In a separate bounded change, distinguish internal admission/output/lease
   rejection reasons in existing server diagnostics using a fixed allowlist
   and numeric output totals. Do not add images, captions, account/session
   identifiers, request bodies or credentials to logs; avoid new public
   counters, analytics surfaces or infrastructure. Cover privacy, constant
   event volume and unchanged reservation cleanup. This addresses the
   presently generic exception/log shape, not an asserted production cause.

If separately authorized production investigation is later requested, obtain
only the deployed revision and selected job's start/progress status and safe
capacity reason/byte count. That authorization is not part of this task.

## Admission and requirement-to-delivery handoff

- Native task: 1357. Local admission:
  `bf98910b-7627-42d9-807e-c4b0b62c2cb7`, sealed revision 1.
- Unified full-contract pin:
  `adf23227add37a8fe513f7907baacfbe63cc9c5cf1eb1bed1b6aaa27401657b5`.
- Regression Guard contract:
  `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: **self-satisfying**, investigation/test-only; no separate
  product behavior change. Existing assigned declaration remains adequate.
- Pre-implementation provisioner and `gate:guard` returned **ADMITTED**.
  No scope/tier amendment. Baseline catalog was valid and empty.
- Light comparison: retain the existing store, resource protections and route
  fixture; extend the owning suite rather than add runtime machinery. Defer
  classification/diagnostic changes to separate implementation proposals.
- Separate independent verification: **not selected**.

| Requirement | Delivered evidence | Disposition / limit |
|---|---|---|
| R1: Distinguish admission versus generation | Trace table; layout-parametrized route cases assert 503/no job versus admitted 200, terminal busy progress 200 and failed download 500 | Local synthetic paths covered; production phase unknown |
| R2: Full-sized output boundary and Standard control settle capacity | Inclusive real-limit store test, real photo-quality test, both route layout cases assert rejection at 64 MiB + 1 and successful Standard download; new paired starts succeed after both paths | Output injection is explicit; no claim of a natural production-size reproduction |
| R3: Assess enforcement and recommend bounded correction | Findings, uncertainty statement and two separately scoped next actions above | No speculative product fix or production access |

Bound tier: **test-standard**, `docs/validation/manifest.json`; its `unit-tests`
step runs the cases above through `npm run test:unit`. The `test-fast` workload
does not execute route tests and would be insufficient. Supported full command:

```sh
TASK_ID=bf98910b-7627-42d9-807e-c4b0b62c2cb7 \
TASK_PLAN_FILE=.local/tasks/bf98910b-7627-42d9-807e-c4b0b62c2cb7.md \
npm run gate:run -- --tier test-standard
```

Validation outcomes, target fingerprint, step results and bounded output are
recorded against this exact admitted revision in the append-only
`docs/validation/unified-registry-v2/` task/run evidence, with local readable
summaries under `.local/failure-gate-unified/`. The recorded run state is the
authority for PASS/FAIL; this document does not predeclare an unobserved result.

The initial guarded file-filtered diagnostic
`13dfe862-5106-4390-b843-deecebae0613` executed seven capacity/quality cases:
**seven passed, zero failed**. Its native test evidence is complete and
attributes them to `pdf-capacity-cases.ts`. The entry-file selector's evidence
adapter rejects imported-module attribution, so the diagnostic correctly
remains **INCOMPLETE / EVIDENCE_UNAVAILABLE**, not a full-tier PASS.
The whole bound tier above is required for completion.

The first full bound run `95da4dce-1f5c-4e82-bd90-1067af88221d` ran
all eight registered steps successfully (including the entire unit suite,
type checks, storage contracts, Clerk release contracts and live HMR). Overall
it is **INCOMPLETE**, not PASS: the host removed an inactive development
port's `exposeLocalhost` flag in `.replit` while the workload ran, changing the
source fingerprint. Preview tooling also reordered its generated component
list; that incidental order-only edit was restored. No PDF application source
changed. The next full run uses settled development metadata rather than
pretending the first fingerprint remained unchanged. The exposure flag is
development-only host metadata, not a PDF budget or production configuration
change.
