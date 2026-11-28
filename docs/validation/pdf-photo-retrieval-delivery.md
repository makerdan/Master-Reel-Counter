# PDF photo retrieval delivery

## Scope and admission

Backend repair of silent PDF photo omissions, plus the owner-approved compatible
Vite patch needed to unblock required locked-install validation. No production access,
deployment, storage permissions, Excel or navigation redesign is included.
Material reliability, error-path and fallback compatibility repair; normal
Regression Guard declaration. Separate independent verification: not selected.

- Admitted identity: `6e427998-c894-4c6d-9569-d5ddeef56809`, current revision 2.
- Sealed plan: `.local/tasks/6e427998-c894-4c6d-9569-d5ddeef56809.md`.
- Unified full-contract pin: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Regression Guard pin: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Approved scope matched current source and Unified Light guidance: simplify by
  removing the bucket prerequisite; retain batches, access checks and layouts.
- Stable retry claim reconciled by supported provisioner; sealed preflight
  returned ADMITTED before application edits.
- Baseline catalog inspected: schemaVersion 1, no records; no ignored failures.
- Bound tier: `test-standard`, current `docs/validation/manifest.json`.

## Requirement map

All cases below are registered by `server/__tests__/routes.test.ts` through
`server/__tests__/pdf-photo-cases.ts`. They mount real authenticated production
routes with isolated PostgreSQL schemas and mocked cloud sources, not live storage.
Additional loopback HTTP transport cases exercise the production signing/read
adapter with real sockets; only the sidecar destination is remapped to a fixture.

| Label | Expected outcome and recurrence | Delivery and detecting assertions |
| --- | --- | --- |
| R1 / F-001 | Readable cloud photos survive denied or indefinitely stalled metadata | Both metadata variants generate real standard/full PDFs; page `Do` instructions resolve through page resources to fixture image streams. Assert rotated original, detail and flagged dimensions and expected JPEG hashes in both qualities, repeated flagged drawing, captions and pin label. Assert zero bucket metadata calls. Old bucket gating fails these assertions because no local fixture exists. |
| R2 / F-002 | Canonical and legacy aliases reach legitimate local fallback | Actual isolated local JPEG, rejected cloud stream, canonical and `/objects` alias exports: exactly one drawn image with identical stream hash. Non-upload and traversal keys remain rejected by the existing path resolver. |
| R3 | Missing, corrupt or stalled photos cannot yield incomplete successful reports | Mixed good/bad fixtures assert direct HTTP 500 with safe actionable photo ID; background progress completes with the same error and download returns 500. Stream timeout/premature-close cases assert bounded failure. Real HTTP cases stall signing, object response headers or body, then assert server-side disconnection, zero active requests and no repeated requests. A 503 case also rejects without retrying. Whole batches settle before generation unwinds; PDF document and output are destroyed on failure. |
| R4 | Preserve placements, quality, rotation, pins, navigation and access | Real standard/full PDFs draw original/detail/flagged fixtures, retain captions, flag badge and section/flag destinations. Quality transforms remain standard 1600×1200/82 and full resolution; unsupported legacy encodings normalize losslessly for PDFKit. Existing PDF authorization suite remains unchanged. Photo-free export succeeds with no storage reads. |

## Validation evidence and limitations

Run the bound workload using:

```sh
TASK_ID=6e427998-c894-4c6d-9569-d5ddeef56809 \
TASK_PLAN_FILE=.local/tasks/6e427998-c894-4c6d-9569-d5ddeef56809.md \
npm run gate:run -- --tier test-standard
```

The gate's immutable run record is the authoritative observed result, with the
revision, contract/workload pin and content-based tested snapshot. This document
does not turn a planned command into a PASS. The final handoff reports the observed
run outcome separately so this file need not change during validation.

Initial run `50036026-4660-449e-b5d0-2c75f16d1926` failed unit tests.
Diagnostic `6554d936-a77d-4d89-b79a-ee043d099564` recorded all eight PDF cases
passing; its overall evidence was unavailable because imported cases have their
own module attribution (not a bound-tier PASS).
Route diagnostic `0b4b78b5-2e20-4909-85fd-27574fbd358a` identified the existing
upload-content case as failing after new PDF requests consumed its shared IP quota.
The PDF content fixtures now use the existing development-test request exemption;
production rate-limit code is unchanged. No failure is classified as pre-existing.

The development workflow was started after the repair and served its public
landing page without a startup failure; the screenshot cannot verify signed-in
export UI. It was stopped before the final bound run to keep optional dev-server
tests and port exposure from changing the backend validation target.

### Earlier observed outcome: BLOCKED, not complete

Bound run `b2635d96-f9d2-48f7-a1cf-5c527d7a37a8` returned **FAIL** on the
final application/test implementation snapshot
`ae0a18a5635736871752367dddbc6e200c0921935554076dea074f5bbf69d3ca`
(HEAD `307c48171accc279dc108539788b8f087c285289`).
Typecheck, storage lint, port-reference scan and storage-lint contract passed.
The unit step reported 421 passing, 2 failing and 1 skipped tests; later tier
steps were not reached. This paragraph is a documentation-only addition after
that run, not a claim that the run tested this paragraph.

Supported isolated diagnostics identified these clean-install failures:

- `portable locked installs retain fixed Zod and compatible adapters` in
  `scripts/__tests__/dependency-tooling-security.test.mjs`;
  diagnostic `2452820f-e154-40ff-8d99-ec281ba2a24e`.
- `portable locked install resolves only patched Multer copies` in
  `server/__tests__/dependency-media-security.test.ts`;
  diagnostic `5b47626c-1b91-4f3b-a19a-4bb549e113fe`.

Both temporary clean installations are refused with HTTP 403 / E403 for
`vite-7.3.7.tgz`, explicitly “Blocked by Security Policy.” No firewall bypass,
dependency update, baseline waiver, skipped required check or alternate tier was
used. No result is classified as pre-existing. The source/lockfiles for these
dependency checks are unchanged by this PDF repair, but that alone is not proof
of provenance. Required validation remains unsatisfied.

The read-only merge-preservation guard returned READY (84 identities and
tombstones preserved). Native completion has not been requested. A scoped
dependency repair requires approval beyond this PDF-only plan before amendment
and another bound-tier run. The implemented requirement map above is retained;
R1–R4 still lack a successful complete bound-tier result.

## Approved dependency amendment

The owner subsequently approved the scoped dependency repair in the active
conversation. Supported amendment retained the same identity and `test-standard`,
sealed revision 2, and preflight returned ADMITTED before dependency edits.
All revision-1 PDF implementation and failure records are preserved; this is not
retrospective admission or a waiver of those failures.

R5 adds the existing locked-install, security-version, application/sandbox build
and HMR assertions as the recurrence guard for dependency repair. No existing
workload step or security assertion is removed. The Vite minimum and its negative
control now include the blocked 7.3.7 release.

The managed installer attempted latest Vite (8.4.0), which failed dependency
resolution against the current React/Tailwind plugin and esbuild peers without
changing the manifest. The registry also offers compatible patch 7.3.8; its
managed root installation succeeded without force, legacy-peer flags or a
security-policy bypass. Both manifests/lockfiles select 7.3.8 and retain portable
public registry URLs and the installer-observed package integrity. The managed
installer could not synchronize the sandbox: it only targets
the root and explicitly rejected a nested-prefix token. No application behavior
or framework migration was introduced to work around that capability limit.

The owner ran the scoped sandbox installation successfully; subsequent inspection
confirmed that both installed Vite copies are 7.3.8. The main development workflow
also restarted successfully and served its public page after this patch, then was
stopped before backend validation. Signed-in UI was not visually verified.

Current state: dependency setup unblocked; the required revision-2
`test-standard` run is next. Its immutable record and final handoff, not this
pre-run statement, establish the observed outcome and tested snapshot.

## Completion feedback: transport cancellation

The first complete revision-2 tier passed in run
`703cabdb-e9bc-42c8-bde6-7fb40fad8397`; completion nevertheless identified a
transport-lifecycle gap. Destroying the GCS SDK output wrapper does not necessarily
cancel its authentication/pre-header request. That passing run therefore does
not validate the subsequent correction described here.

PDF photo reads now use the existing sidecar signed-GET facility and native fetch,
with one report-owned AbortSignal covering signing, response headers and body.
The read deadline starts before source setup; it aborts actual fetch requests
and destroys any opened body/local stream. No application retry loop is used,
redirects on the object read are refused, and URLs remain server-side. Other
SDK consumers are unchanged; the existing signer merely accepts an optional
signal. Cancellation errors remain handled through stream close.

The registered route entry additionally runs real HTTP transport regressions
for stalled signing, stalled object headers, stalled body, rejected reads and a
successful body read. They also assert the signed request's GET method and
bucket/object coordinates.
They observe the fixture server's request closing and request counts after the
deadline, not merely a wrapper's `destroyed` flag. These supplement, rather than
replace, all generated-document and direct/background assertions.

The earlier complete run also encountered one intermittent temporary-database
cleanup timeout in `clerk-release-contract` (run
`49e1dfdc-aaa4-49bd-be9a-9d40faa8f936`); the isolated case and then the entire tier
passed without changing or waiving that test. This is not classified as
pre-existing. A fresh complete bound run must validate the transport correction.

Post-rebase run `1f6f64d8-fa01-44c5-b070-b9d926c79191` passed typecheck and
storage checks but reported three tooling-unit failures. Diagnostic
`f0716928-06dc-42d0-a8f9-4f2c07961f70` reproduced all three XML parser/version
cases; the main branch lockfile required 5.12.1 while the installed SDK consumer
still resolved 5.7.3. A managed root installation synchronized the existing
manifest and lockfile without selecting new versions. The sole installer-created
lockfile URL change was restored to its portable public registry spelling.
No source/test bypass or baseline classification was used.

Diagnostic `3a4276cf-395b-4b12-80d9-9028eee9d544` executed all 13 PDF cases
successfully, including all five actual HTTP transport modes. As with earlier
imported-case diagnostics, its aggregate evidence is unavailable and does not
substitute for the required complete tier.

Per-photo cloud and local stream reads each have a 10-second wall-clock budget,
64 MiB byte cap and stream destruction on all exits. Sharp decode has a 10-second
processing limit and its normal pixel limit. A failed cloud read can use legitimate
local fallback; corrupt bytes fail explicitly. Existing section batching is retained.
No live production incident cause, production image inclusion, browser interaction,
workspace restart or deployment is claimed by these deterministic backend checks.
