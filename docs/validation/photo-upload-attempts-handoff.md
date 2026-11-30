# Photo upload attempts — local delivery handoff

## Scope, admission and tested revision

This is the standalone local diagnosis of the two named upload scenarios, not
production upload verification or capacity testing. Separate independent
verification was **not selected**.

- Admission: `ee1c1feb-09d1-488c-b99e-67d8c7c912ab`, current revision 2.
- Current plan SHA-256: `a30612cd9d4a7d183ca0b36d6f5e0bfdb65938841a5deff1dc9b70932e4e8294`.
- Original upload diagnostics used revision 1, plan SHA-256
  `ef3c53c31edfaaa94ffea5ea29b3f40cb87ba7707fb2053ca6008b3f8ab74c4a`.
  The supported revision-2 amendment explicitly adds only the necessary
  manifest-fixture compatibility assertion described below.
- Full Unified contract: `93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525`.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Bound tier: `test-heavy`; manifest workload hash
  `2e719de508c6cb6ecb2776ba0a18be40f2243ec75132ccd358eca3ab0da13840`.
- Execution checkout started at `c5fe79f6a2b91d6f074b2059ec7294c34c9eb516`.
  Each run records its own HEAD and complete tested source fingerprint.
- Agent-first guard: ADMITTED, before application edits or test workloads.
  Baseline catalog was valid and empty; no failures were ignored.
- No other task's result or admission supplied evidence for this work.

The complete specification conditionally authorized small demonstrated repairs.
Both original cases passed before changes. Consequently there is **no application
repair**: changes strengthen the existing browser guards, retain observations,
and reconcile one stale validation fixture hash.
Existing multipart upload, owner isolation, registration identity and retry
implementation are retained. No rate, access, capacity, gate or tier policy changed.

## Fresh observations versus historical claims

The historical three-attempt failures were not reproduced on the synchronized
checkout. Their missing isolated assertion details were not reconstructed or
assumed to have a common cause.

| Run | Actual observation |
|---|---|
| `85dac6e0-5154-4d24-bbdc-eae94becf743` | Original restored-queue case: 1 executed, 1 passed |
| `82edf612-f912-4455-9ee8-72f3ab06c82e` | Original collaborator case: 1 executed, 1 passed |
| `992fb0f0-3cb6-44a5-b103-8d4df4b197a5` | Restoration, lost registration response, busy/429 wait: 3 executed, 3 passed |
| `7a09f38c-f806-4c5f-a930-3d6ed329429b` | Final restoration guard with byte attribution: 1 executed, 1 passed |
| `8f882406-e404-4720-8d19-85e9828d88df` | Final collaborator guard with byte attribution: 1 executed, 1 passed |
| `96140833-d3fc-4163-afb2-c47ec852dff8` | Revision-2 repaired manifest fixture: 1 executed, 1 passed, 17 filtered |

All listed runs had stable source fingerprints, confirmed supervision cleanup,
zero failing cases, zero skipped cases and diagnostic outcome `SUCCEEDED`.
Their enclosing state is correctly `INCOMPLETE`: filtered diagnostics are never
full-tier PASS. Additional successful intermediate runs remain in the same
task's append-only registry; no failed run was discarded.

The final focused request evidence is under
`generated-artifacts/photo-upload-attempts/`:

- Restoration: `c55f4690-bec5-41ba-ba84-e9ba57a50c83.json`.
  Two different JPEG digests, 769 and 766 bytes. Upload responses in request
  order: **200, 503, 200**. The rejected 766-byte capture retried the identical
  bytes 527 ms after its 503 response. Exactly two registration responses: 200.
- Collaborator owner: `6fa22021-c1b1-41c3-aa0f-fa43c7e3a8da.json`.
  Responses **503, 200**, identical 771-byte digest, retry after 580 ms,
  exactly one registration: 200.
- Collaborator editor: `5b224db2-844f-4e9d-a5d1-e132d070b74c.json`.
  One 780-byte upload: **200**, one registration: **200**.

The owner's observed rejection also produced a later request transport-failure
event. Both facts are retained (`status: 503`, `transportFailed: true`); that
event must not erase the known rejection or be misreported as another object
write. Failed transport following 2xx is instead classified as failed, not
silently successful. There were no unexplained extra attempts, duplicate
successful uploads, duplicate registrations or missing photos in these runs.

These fresh observations establish legitimate busy retries **in these local
runs**. They do not prove why every historical request occurred.

### Full-workload blocker and minimal fixture repair

The first complete bound dispatch, `9587ae39-acec-46b3-9f15-168298b4d19f`,
ended **FAIL** on stable inputs with cleanup confirmed: the first five steps
passed, `workspace-skill-contract` failed, and the remaining 13 steps were not
reached. Its retained excerpt contains the actual assertion error, not an
inference from a reporter summary:

```text
all unrelated scripts, validation order/budgets and private-state ignore bytes are preserved
docs/validation/manifest.json
expected: 4dc1ebecf9262b12003889a486073eb82a7dc4ceba0ed27c2a60b73a7411951f
actual:   64199b599fd349c641ecc5cf2aa43ba87afd97931e386a6112ebeec67cc7f1b1
```

Supported isolated run `650182cf-b800-4d2a-8572-3e5ec77de488` independently
executed that single assertion and failed with stable inputs and cleanup.
Both files were unchanged from this task's initial HEAD. Git history and direct
byte comparison proved an earlier merge added **only the manifest's final
newline**: appending one newline to the preceding bytes reproduces the current
file exactly; parsed JSON and all workload/budget values are identical.

Classification `67fd9474-5e5a-44cf-8a88-8f885252305b` retained that pre-existing
provenance. This is **not a waiver or ignored baseline**. Revision 2 was sealed
and guarded before changing the fixture; original R5 authorization covers
necessary small local fixture repairs. A one-literal change in
`scripts/workspace-skill-sync.test.mjs` updates the expected digest to the
existing manifest bytes. No normalization, manifest edit, step removal, tier
change, budget change or gate-policy change occurred. The same isolated
assertion then passed in `96140833-d3fc-4163-afb2-c47ec852dff8`, providing a
real red/green control for this test-only compatibility repair. The entire
bound workload is rerun from the beginning.

## R1–R5 requirement map

| Requirement | Actual guard / evidence | Disposition |
|---|---|---|
| R1: reproduce independently; account all requests | Both named cases passed unchanged, then passed with request/response/failure ledgers. The test-only helper records status, timing and a synthetic file digest, never bodies, credentials, URLs or user identity. | Fresh retrievable results above; no current assertion failure to diagnose. |
| R2: interrupted restoration preserves identity and bytes | `tests/mobile-photo-upload.spec.ts`, named conversion/queue-clear case: exact before/after durable-record comparison, SHA-256/size/type of each blob, unchanged owner/session/metadata/key, unchanged fresh claims after recovery, then controlled expiry and real periodic drain. Successful upload digests must equal the two saved blob digests; registration keys must equal the saved keys. | Final focused case passed; exactly two distinct persisted photos and empty queue; encoded dimensions and quality remain checked. |
| R3: real two-identity overlap and convergence | `tests/multi-user-photo-concurrency.spec.ts`: existing independent approved contexts/editor grant and upload barrier, per-actor byte identity across attempts, exactly one successful upload and registration per actor, complete raw-body/response accounting, existing metadata/ownership, shared photos/pins/entries and reload readback assertions. | Final focused case passed with distinct captures and correct shared state. |
| R4: justified waits, no hidden successful duplicate | Every ledger item must be a completed 200 success or observed 503/429 rejection; all attempts and registrations counted. Repeat attempts retain the capture digest and must follow a rejection with at least the current 500 ms fallback minimum. Existing controlled busy/429 case verifies the advertised three-second deadline and four consecutive waits without losing its registration key; existing lost-registration-response case reuses its durable uploaded path and key. | Focused three-case diagnostic passed; final ledgers account for each extra request. |
| R5: recurrence guard and complete bound validation | All delivered changes are tests/evidence, not production behavior. Manifest fixture red/green evidence is above. Entire 19-step registered `test-heavy` workload remains required, unchanged. | First full dispatch failed honestly; final full-tier outcome must be read from the revision-2 bound-run record below, not inferred from the focused cases. |

### Detecting evidence without manufacturing an application bug

No negative control reintroduced a product defect and no test-of-a-test was
added. The actual assertions provide explicit detection:

- Any altered durable byte, owner, session, metadata or registration key makes
  the exact restoration snapshot comparison fail.
- Fresh-claim reset makes the before/after claim equality fail; continued
  premature submission violates zero upload attempts before controlled expiry.
- A third successful object write fails both the successful-count and digest
  multiset checks, even if registration later deduplicates it.
- A repeated registration fails exact per-actor registration cardinality.
- An absent response, unexplained cancellation or non-busy error fails outcome
  accounting; an untracked route request fails raw-body/ledger cardinality.
- A changed retry payload or early retry fails digest equality or the response-
  to-next-request timing assertion.
- The existing lost-registration-response case deliberately commits once and
  drops its reply; it verifies retry convergence rather than counting a dropped
  response as success. The controlled busy case supplies actual 503/429 replies.

## Full bound validation and final outcome

Run from settled source, without selectors or skip flags:

```sh
env -u REPLIT_DEV_DOMAIN \
  TASK_ID=ee1c1feb-09d1-488c-b99e-67d8c7c912ab \
  TASK_PLAN_FILE=.local/tasks/ee1c1feb-09d1-488c-b99e-67d8c7c912ab.md \
  npm run gate:run -- --tier test-heavy
```

The authoritative final result is the latest **bound-tier**, revision-2 run for
this identity in the tracked registry:
`docs/validation/unified-registry-v2/tasks/ee/ee1c1feb-09d1-488c-b99e-67d8c7c912ab/`.
Its immutable events reference retained result objects containing all 19 step
outcomes, tested HEAD/source fingerprints, cleanup and drift observations.
Local `.local/failure-gate-unified/runs/<run-id>.jsonl` files retain supervised
step excerpts. `generated-artifacts/photo-upload-attempts/final-validation.json`
is the executor's final readable summary with the exact run ID, results and
remaining gaps. **If that final run is absent, failed or incomplete, R5 is not
satisfied. This document does not predeclare a full-tier PASS.**

Locally enabled projects are `chromium` and `mobile-chromium`. The two named
cases run in desktop Chromium under existing project grep policy; mobile
orientation cases run in mobile Chromium. `mobile-webkit` remains CI-only unless
explicitly enabled; no local WebKit execution or remote CI result is claimed.

## Upload architecture, constraints and residual risks

1. **Architecture:** retained real foreground/background browser consumers,
   authenticated Express multipart, IndexedDB, PostgreSQL and storage.
   No chunks, grants, resumable protocol or global collaborator serialization.
2. **Constraints:** inspected limits remain 50 MiB, 20 million decoded pixels,
   ten-second decode and storage-operation bounds, and one process-local image
   slot. JPEG/PNG/WebP signatures/full decode remain required. Production
   topology and capacity are unverified.
3. **Durable contract:** atomic item claims, stale recovery, original owner/
   session/key/bytes, persisted returned object path before registration, and
   removal only after successful registration are unchanged.
4. **Errors:** 503 admission occurs before multipart parsing/write; clients
   preserve the item and wait. Existing 429/Retry-After handling remains bounded.
   An unknown upload outcome is not recategorized as successful.
5. **Security:** no credentials or protected image bodies appear in the new
   evidence. Approval, session authorization, parser protections, protected
   serving and quotas are retained, not comprehensively re-certified.
6. **Recovery/UI:** progress, retry/discard, accessibility and identity
   transitions are unchanged. No original-device queue was accessed.
7. **Cleanup:** supported temporary databases, test-session permanent deletion,
   second-identity cleanup and provider fixture teardown were used. Focused
   supervisors confirmed cleanup. Generated evidence is ignored by Git and
   deployment and deliberately retained, not mistaken for orphan resources.
8. **Adversarial coverage:** fresh/expired claims, real competing consumers,
   overlap barrier, busy/429 deadlines, and lost registration replies were
   exercised. No changed product boundary requires a new cancellation/account-
   transition protocol. Lost direct-upload replies and broader sharing changes
   are not newly certified by these two scenarios.
9. **Decision:** retain the current application implementation. Strengthen its
   detecting browser assertions, not raw-attempt limits. No production writes,
   deployment, abuse-control relaxation, baseline waiver or independent review.
