# Incomplete photo upload investigation

## Result

**Confirmed:** an HTTP-complete multipart request missing its closing boundary
can produce `Unexpected end of form` and a generic HTTP 500 before the direct
upload handler runs. This is an error-classification defect, not evidence that
the server stored a partial image.

**Supported cleanup evidence:** isolated malformed/aborted requests did not
persist files or rows; parser/disconnect admission was released and later
requests remained admissible.

**Not established:** the production incident's originating client, Test 003
attribution, iOS background behavior, deployed-source equivalence, or successful
durable browser recovery from this particular interruption.

**Validation state: FAIL.** `test-heavy` stopped at four dependency-guard
failures. Browser diagnostics also failed. This report is an investigation
delivery, **not a successful release-validation or completion claim**.

## Scope, admission and revision

- Assigned task: 1265, investigation only; no application repairs authorized.
- Local identity: `0e511a0f-c8a3-4a9a-9fcc-125e40a80b63`, sealed revision 1.
- Plan SHA-256: `dfd33e2a49e148b880b533f1bea2e176ba13b64b22cfd448b579b08729a4cf2a`.
- Failure Gate package: `93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525`.
- Regression Guard package: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Base HEAD: `e41d04c605ece530f7895a05cc01be9642fe362e`.
- `gate:new` reused a stable retry claim; `gate:guard --tier test-heavy`
  returned ADMITTED before workloads. The baseline catalog was valid and empty.
- Guard form: self-satisfying verification only. Separate verification: not selected.

Delivered source change: one characterization case in
`server/__tests__/routes.test.ts`. Final SHA-256:
`8eebe207c5849bba11b1542217df1b0aad0900a29f87b89569acca8c58fba2f5`.
The browser experiments were removed after failing; the original browser suite
is unchanged, SHA-256
`bee037eaf7aff8e4b5ad3f4da7fe48bd64fecca779634fd0f4abbfc5d635fd38`.
No parser, middleware, application behavior, dependency metadata, production
resources, original queued photo, or deployment was changed.

Light assessment: retain existing admission, storage deadlines and durable queue;
do not add a replacement parser, resumable architecture, service or extra tier.
Merged recoverable-upload work was present, including commit `5fcfb93e`;
it was inspected rather than reimplemented. Retained suggestions 1174/1175
are not duplicated as new proposals.

## R1 — Bound the incident evidence

The assigned production investigation supplied these observations:

| Observation | Count | UTC interval on 2026-11-27 |
|---|---:|---|
| `POST /api/uploads/direct` status 500 | 25 | 19:46:27–19:48:25 |
| `Unexpected end of form` errors | 29 | 19:46:27–19:48:26 |

They overlap in time but are **not request-level joined**. They do not prove
the same requests, Test 003 retries, a particular image, or loss of its queued
copy. The original production logs and deployed-build identity were not available
as revision-bound artifacts in this checkout. No fresh production requests were
made. Exact deployed-source equivalence therefore remains unavailable.

`server/index.ts` generates/echoes `x-request-id` and logs `rid` on response
`finish`. `createApiErrorHandler` logs errors without request context.
Aborted connections may never emit response `finish`. Error-line counts and
completed 500 counts therefore need not match; timestamps alone cannot repair
this missing join.

## Upload architecture, contract and constraints

1. **Architecture choice:** preserve the existing React → Express → Multer
   memory-storage whole-file upload. This is HTTP multipart framing, not a
   resumable multipart-storage session. No replacement architecture is selected.
2. **Assumptions and constraints:** normal web requests use Clerk cookies,
   persisted approval/capability checks and rate middleware. Upload admission
   is one request per process, not a distributed global quota. Limits remain
   50 MiB per image file, JPEG/PNG/WebP, 20 MP decode, and a 10-second storage
   operation deadline. Proxy behavior, real iOS lifetime and deployed versions
   remain unknown.
3. **Upload/session contract:** IndexedDB retains the prepared blob, owner,
   session and stable registration key before transfer. Successful direct upload
   writes an object and upload intent and returns an object path. A separate
   photo-registration request uses the stable key for idempotency. There are
   no chunk offsets, per-part digests or resumable-session status endpoint.
4. **Validation/error policy:** the normal multipart body bypasses the global
   JSON/urlencoded parsers. Authentication, approval/capability and rate checks
   precede `withImageUploadAdmission(upload.single("file"))`. The parser runs
   before the direct handler's image validation, storage and intent creation.
5. **Security controls:** production auth and storage ownership controls remain
   intact. Route fixtures isolate the parser boundary without bypassing auth in
   the application. All transfer data was synthetic; no original queue or
   production bucket was accessed. No grants, CORS changes or public serving
   changes were introduced.
6. **Recovery surface:** Mobile Flow clears its in-flight claim on failure,
   retains the blob, and retries up to three times with its existing backoff.
   Queue deletion follows successful registration, not a parser rejection.
   This source trace is not a passing browser interruption test.
7. **Cleanup/operations:** parser errors release admission before forwarding.
   Request `aborted` and unfinished response `close` abort the signal and release
   admission idempotently. Multer unpipes/destroys parser work and removes
   completed buffers. Tests establish route exclusion, stream closure,
   persistence absence and subsequent admission—not precise heap reclamation,
   native allocator behavior or cluster-wide capacity.

## Actual parser/error trace

Installed and locked Multer is 2.5.0; Busboy is 1.6.0.
Busboy's multipart `_final` produces plain
`Error("Unexpected end of form")` when its closing boundary is absent.
Multer forwards it through the admission wrapper to the shared error handler.

The shared classifier recognizes typed body-parser errors such as
`request.aborted` and named Multer limit errors. This Busboy framing error has
neither shape, so it falls through to generic 500 with safe
`{"message":"Internal Server Error"}`. The direct handler's catch and all
object/intent work are skipped.

A socket destroyed before HTTP body completion is a different condition.
Multer observes request failure; the disconnected client cannot receive an
HTTP response. It must not be counted as a delivered 500 solely because shared
error handling attempted to run.

## R2 — Adversarial fixture evidence

New route case:
`incomplete multipart bodies are classified and release admission without reaching upload work`.
It uses actual Express, parser, admission and shared errors, synthetic PNG
bytes, an ephemeral server and bounded requests/cleanup.

| Input | Observed current behavior | State/resource assertion |
|---|---|---|
| HTTP-complete body ending five bytes into accepted image data | Generic 500; plain `Unexpected end of form` | No route entry or completed attached file; next valid request 200 |
| HTTP-complete body containing intact image bytes but no closing boundary | Same error/500 | Same exclusion and immediate subsequent 200 |
| Real client socket destroyed mid-body, with full declared content length | Server observes `aborted`; client receives no HTTP response | Competing request first gets 503 while partial upload holds admission; no route entry; next valid request 200 |

The route case does not instantiate the production storage/database; no route
entry proves exclusion of that downstream work at this boundary.

Retained real-parser fixtures in
`server/__tests__/dependency-media-security.test.ts` independently passed:

- `malformed multipart and unexpected fields never reach persistence`:
  zero storage callbacks, no blobs and no rows.
- `aborting an in-flight multipart request closes it without persistence`:
  server file stream starts before client destruction, stream closes,
  no storage callback/blob/row; later request remains responsive.
- `client teardown during a pending filter releases resources and allows a later authenticated upload`:
  cancellation settles and a later authenticated upload succeeds.

These three selected cases have supported diagnostic outcome **SUCCEEDED**,
not a full-tier PASS.

### Browser boundary — specific limitation, not a passing test

A temporary Mobile Flow experiment attempted to verify three real parser
rejections, a retained blob/key, zero registrations, then exactly one successful
registration after reload. The existing registration-response-loss case was
also assessed. None established the required successful browser recovery:

| Diagnostic run | Approach/outcome |
|---|---|
| `0ccfb7c4-0b42-469b-b75a-cfabe114131c` | Forwarded multipart request returned 401, not expected parser 500; existing response-loss case observed zero registrations instead of two |
| `37a5bab9-5f30-4327-bbaa-e2b5df61d77b` | Native body rewrite timed out at 30 seconds; response-body observation also failed |
| `7fa0fd11-7fa1-40f6-b792-3c66825e347b` | Explicit shortened Content-Length approach failed with closed browser context and failed test-session cleanup |

Each runner completed with FAILED and recorded owned-process cleanup.
The browser experiments are not evidence of iOS background behavior or a
production queue defect. Their temporary test was removed rather than shipping
an unverified failing guard. The exact missing capability is a reliable,
authenticated browser interruption fixture that completes its transport and
registration assertions in this checkout. The existing browser recovery case
must also be rerun successfully before claiming this boundary works.

## R3 — Smallest supported resolution and next action

**Proposed product repair, not implemented:** at the upload-parser boundary,
normalize known multipart framing failures into a stable typed invalid-upload
400. Do not globally map arbitrary Error messages to 400, suppress unknown
server failures, alter queue ownership/retries, or fabricate a response for
a closed client. Preserve unknown-error 500 and file-size 413 behavior.

**Detecting assertion:** change the two incomplete-body characterization
assertions from 500 to safe 400; retain no handler entry, no completed attached
file and immediate next-valid-request 200. Add unknown-error 500 and size-limit
413 controls at the same layer.

**Separate operational proposal:** correlate privacy-minimized parser/abort
events with access records through a bounded safe request identifier and
explicit connection outcome. Test interleaved requests and private canaries.
Do not log image bytes, names, queue keys, cookies, credentials or identity data.
Better future logs cannot reconstruct the historical missing request join.

**Validation prerequisite outside this scope:** root and sandbox lockfiles
require Vite 7.3.8, but read-only inspection found 7.3.7 installed in both actual
consumer trees. Package/lock files and dependency guards were untouched here.
Restoring the locked installations requires separate authorization; no
dependency update, threshold weakening or baseline waiver was applied.

## Validation and requirement map

Bound invocation:
`env -u REPLIT_DEV_DOMAIN TASK_ID=0e511a0f-c8a3-4a9a-9fcc-125e40a80b63 TASK_PLAN_FILE=.local/tasks/0e511a0f-c8a3-4a9a-9fcc-125e40a80b63.md npm run gate:run -- --tier test-heavy`.

Full run `ce352273-24d5-45d7-ba64-d7b187ea90e5`:
11 steps passed; `unit-tests` failed (431 passed, four failed, one skipped).
The eight later steps, including browser tests, were not reached. The tested
source fingerprint stayed unchanged during this full run.

Isolated dependency-file retry `c48e571b-c24d-4c8f-8da4-18bd528a91fe`:
23 cases passed; the following four failed in
`scripts/__tests__/dependency-tooling-security.test.mjs`:

1. `tooling consumers and every installed lockfile copy exclude affected versions`
2. `root/ lockfile and installed copies exclude all active assigned vulnerabilities`
3. `artifacts/mockup-sandbox/ lockfile and installed copies exclude all active assigned vulnerabilities`
4. `sandbox Vite, CSS and Babel consumers resolve patched dependencies`

The Vite installed/locked mismatch explains their relevant version assertions.
No ignored baseline was added, no original failure was erased, and no raw FAIL
was converted to PASS. Successful audit output alone does not satisfy these
stronger consumer-version guards.

Initial route diagnosis `44830c6b-39aa-486b-b746-623b1db2c3a8` recorded both
selected case bodies as passed. Its diagnostic recorder was INCOMPLETE/
EVIDENCE_UNAVAILABLE, with source drift while the browser experiment was being
added. This is not admitted diagnostic success or full-tier PASS.

Supported media diagnosis `50c8af64-05ef-442c-b5b1-b7f858331713`: the three
selected case bodies passed with SUCCEEDED; its local evidence is
`.local/failure-gate-unified/runs/50c8af64-05ef-442c-b5b1-b7f858331713.jsonl`.
All results are recorded through the bound `test-heavy` diagnostic route;
filtered diagnostics remain INCOMPLETE for full-tier purposes.

| Requirement | Delivery | Disposition |
|---|---|---|
| R1 Incident evidence and correlation limits | Exact inherited counts/UTC ranges; no request join or deployed revision available | Bounded evidence delivered; attribution unavailable |
| R2 Parser/disconnect behavior and cleanup | Characterization observations plus three successful retained parser fixtures | Server boundary supported; browser recovery specifically unverified |
| R3 Evidence-backed resolution | Parser-boundary 400 proposal and detecting assertion; correlation proposal; named validation prerequisite | Proposals only; no speculative product repair |

This final documentation was written after the test runs. It does not alter
tested application code. Removal of the failed temporary browser fixture and
reporting changes are disclosed; no full validation of that final delivery
snapshot is claimed.
