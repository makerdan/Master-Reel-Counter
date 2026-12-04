# Guest join submission delivery

## Admission and scope

- Native task: 1396; local identity `2e954d6c-eaa4-4cc7-b3b5-3bca0f079732`.
- Sealed revision 1, plan hash `a1cd1435700d5d5f08540d47910fb76304afe73ea4f90919f1479625fe4f7d46`,
  specification hash `484c6e902ef356f2b757b51734a1ea0c7d898d7eeeb4c49f848c4b0cad94851a`.
- Full Unified pin `adf23227add37a8fe513f7907baacfbe63cc9c5cf1eb1bed1b6aaa27401657b5`.
  Regression Guard full-package pin
  `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`
  is retained in the sealed registry record.
- First-action read-only preflight compared current join/server implementation,
  canonical contracts and project Light guidance. Retain the existing cookie,
  transaction and Web Locks architecture; simplify only redundant recovery.
- `gate:new` sealed the complete specification, and `gate:guard --tier test-heavy`
  returned ADMITTED revision 1 before application edits or workloads.
- Baseline catalog parsed: two non-ignored intermittent watch records; neither
  is ignored or owned here. No baseline waiver.
- Assigned workload: `test-heavy`, `docs/validation/manifest.json`; server guest
  cases are imported by routes.test.ts in test:unit; guest browser cases are
  discovered by the browser step. No tier/workload changes.
- Separate independent verification: not selected.

## Requirement map initialized at admission

| Requirement | Planned guard | Actual delivery / evidence | Gaps |
|---|---|---|---|
| R1 valid signed-out HTTPS guest joins correct session and persists name/identity | Existing desktop/mobile `tests/guest-invite.spec.ts` plus confirmed-boundary server case and actual HTTPS preview reproduction/recheck | Implemented exact development-host origin recognition in `server/guest-sessions.ts`; real HTTPS preview returned 200 for lookup, cookie initialization and redemption, reached correct session content and persisted identity/name on reload. Both account-free desktop/mobile join/edit/upload/reload cases passed in the complete bound run below | Delivered; no production or WebKit verification claimed |
| R2 sole-action recovery retains name and enrolls exactly once | Controlled transient enrollment failure, resubmit Join as guest, one membership/use increment, no Retry invitation including preview errors | Removed control; added synchronous submit guard. Both “guest retries a lost enrollment reply once without a separate retry control” browser cases passed: commit first redemption but return 503, retain name, retry with held response/repeated form submissions, reach correct session with one membership/guest/use and successful reload. Invalid preview case passed with zero controls/writes | Delivered |
| R3 origin/identity protections remain intact | Server real-route HTTPS-contract success and cross-site/spoofed-origin rejection, retained idempotency/identity/account assertions | Exact configured development-host match; forwarded headers ignored; Secure creation/clear share origin decision. Whole unit step passed the real HTTP backend/public HTTPS Host case, forbidden-origin matrix, HTTP downgrade rejection and unavailable-invite no-enrollment cases. Signed-in account browser compatibility and existing guest identity/second-invitation rejection cases passed | Delivered; observed preview SameSite rewriting disclosed below |

## Safe reproduction evidence and implementation boundary

Manual probe: `node scripts/verify-guest-join-preview.mjs`, using a fresh
signed-out browser and an owned disposable development session/invitation;
cleanup deleted only the probe session and verified absence.

Before edits: HTTPS lookup 200; Web Locks available; cookie initialization 403
with safe message “Open the invitation in the app.”; redemption/navigation never
reached; guests/memberships/uses all zero. Through the same HTTPS endpoint a
diagnostic HTTPS Origin returned 403 and HTTP Origin returned 200, confirming
Express saw HTTP while retaining the public Host.

After server restart: lookup/cookie/redemption each 200; correct session
content and guest name visible; identity/name/session persisted after reload;
one guest, one membership and one invitation use; owned data cleanup confirmed.
The runtime-provided development hostname already drives the project's HMR
HTTPS topology. Only that exact hostname is recognized; production proxy trust,
account auth and forwarding rules remain unchanged. This is not production
verification or deployment.

Cookie distinction: the app sets HttpOnly, Secure and SameSite=Strict for this
HTTPS topology. The actual preview response/browser were observed with HttpOnly
and Secure but SameSite=None. The platform proxy rewrites SameSite for preview;
no claim that Strict survived that boundary. Explicit cross-site write rejection
remains independently enforced. Official preview documentation does not specify
this rewriting, so this is an observation, not a documented platform guarantee.

Initial focused server diagnostic `8c85ef66-b909-47dd-8912-89b5f31fbfc8` failed
the new topology fixture: Node fetch discarded its custom Host, so it did not
model the preview topology. The fixture now uses native HTTP for explicit Host
requests. Its filtered evidence also has the known imported-case attribution
limitation; it is not a passing check. Whole registered unit-step evidence and
the full tier remain required below.

## Final validation and tested revision

**Result: PASS.** Full admitted `test-heavy` run
`6a112faf-ffa9-4948-a708-4bdb8c5d115b` executed all 19 registered steps, with no
failed or unreached steps, no ignored failures and no intermittent classification.
Started 2026-12-04 21:29:34 UTC; finished 22:00:31 UTC; duration 1,857,283 ms.
Cleanup was confirmed and execution was not interrupted.

Invocation:

```sh
env -u REPLIT_DEV_DOMAIN \
  TASK_ID=2e954d6c-eaa4-4cc7-b3b5-3bca0f079732 \
  TASK_PLAN_FILE=.local/tasks/2e954d6c-eaa4-4cc7-b3b5-3bca0f079732.md \
  npm run gate:run -- --tier test-heavy
```

The development domain was removed only from the isolated validation process,
not from the preview service or project configuration, to avoid routing isolated
HMR to the live development server. Actual HTTPS verification used the configured
preview domain and the running application, not the isolated HTTP test server.

- Tested base HEAD: `bc87c827541495319339114b9ab6dfcad543062b`, with task changes.
- Before/after target fingerprint both:
  `878250b7bf0a6c250a30ac57a8721c5d22e75c9b65968ea9993fabfc8ec1afb9`.
- Workload fingerprint:
  `2e719de508c6cb6ecb2776ba0a18be40f2243ec75132ccd358eca3ab0da13840`.
- Plan revision/hash and both governing pins are recorded above.
- Local detailed evidence:
  `.local/failure-gate-unified/runs/6a112faf-ffa9-4948-a708-4bdb8c5d115b.jsonl`;
  the tracked sealed registry retains the run association and result.
- Whole unit step: 512 cases, 510 passed, zero failed, two existing skips.
- Browser step: 284 passed, two existing skips, zero unexpected failures,
  zero flaky results. All nine collected guest-invite cases executed and passed:
  seven desktop Chromium and two mobile Chromium cases; no guest cases skipped.
- Guest browser results also include malformed identity denial, signed-in
  account enrollment with guest POST rejection, legacy invitation behavior,
  second-invitation isolation, and expired-browser recovery.
- The two watched intermittent failures did not recur.
- Mobile invalid-invitation screenshot inspection showed a clear error,
  disabled Join as guest and no Retry invitation control.

The final result/counts in this document were recorded **after** the run.
This is a document-only evidence update; no tested application or test source
changed after the passing run. Earlier actual-HTTPS observations apply to the
same delivered application code, which remained unchanged during full validation.

## Recurrence detection and limitations

R1's native-HTTP fixture sends the exact public Host with HTTPS Origin to the
HTTP backend. The old protocol-only comparator rejects that request, so restoring
it would fail the success assertion. The actual preview independently reproduced
that rejection before repair and succeeded afterward.

R2 would fail if the removed error button returned, if a lost committed reply
could not be resubmitted, if pending synthetic submits triggered extra requests,
or if retries created another principal/membership/use. R3's forbidden-origin
matrix asserts 403 before any enrollment, with unchanged counts; local-HTTP and
same-cookie idempotency cases remain exercised by the whole unit step.

Production deployment, production writes and production proxy-origin changes were
not performed. The exception is development-host-only, not blanket proxy trust.
WebKit was not selected in this Nix environment; mobile coverage is Chromium.
No independent verification was selected. No invitation lifetime, Mockup Sandbox,
account-auth architecture or global Express trust-proxy setting changed.
