# Skill-projection retirement handoff

## Scope and revision

- Native assignment: 1094; final assessment supplied by the owner as
  `attached_assets/Pasted-Recommendation-retire-projection-operations-retain-opti_1794072045263.txt`.
  Assessment SHA-256: `0efefd8469104fd5de25d7a7c3660fc9ff802957423e4247753b9b56184f3256`.
- Source/config rollback anchor: `1bbe1cedf29be74b2674ff68ea05b6aff89f82de`.
- Admitted identity: `468d5686-7f61-482c-a367-88300ff0d0e0`, current revision 2
  (original retirement and its failed Heavy result remain under revision 1),
  `.local/tasks/468d5686-7f61-482c-a367-88300ff0d0e0.md`.
- Governing Unified full contract:
  `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`;
  Regression Guard:
  `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: material compatibility, privacy and validation-execution
  changes; normal guard in the existing owning suite. Independent review:
  **not selected**.
- Agent-first preflight read the canonical contracts and selected Unified Light.
  The assessment matches the approved task boundary; no replacement service,
  scanner, synchronization layer or gate is needed. `gate:new` provisioned and
  sealed this identity using a stable retry claim; `gate:guard --tier test-heavy`
  returned **ADMITTED**, revision 1. Baseline catalog was valid, schemaVersion 1,
  zero records. No baseline failure may be assumed pre-existing.
- `gate:status` reported checks available in this checkout, plus unrelated
  historical tasks missing their local plan copies. Those records were not
  restored, amended or used as a blanket denial of this new admission.

## Assessment mapping and consumers

| Mechanism | Disposition | Caller evidence / delivered boundary |
|---|---|---|
| Projection lifecycle | Retire | No application/runtime/automation import or loading consumer was found. Remove refresh/validate/audit/load CLI branches and three exported operations, manifest/generation, locking, staging, copying, recovery, installation and rollback helpers. |
| Public commands | Retire four aliases only | Package registration established availability, not use. Status and owning-suite aliases remain under the same filenames. |
| Status | Retain and simplify | Preserve explicit source/revision, recursive path-and-byte SHA-256 fingerprint and exact metadata comparison. No projection dependency or write imports remain. Reject unsafe source/mirror paths; cap slug/output and sidecar size. |
| Owning tests | Simplify | Old lifecycle fixtures were their own consumers, including the App Support Ops copying case. Replace only obsolete cases with status/retirement boundary cases. Keep account-alias exclusion. |
| Validation | Retain registration, amend semantic coverage | Heavy invokes the owning fixture suite; it does not read real private projections. Checked-in CI reaches it through the existing Heavy alias; no remote CI observation or trigger occurred. |
| Current instructions | Simplify | README, replit.md and operator guide select canonical `.agents` packages directly and distinguish system skills from optional metadata status. |
| Capability checklist | Retain as history | Add a historical label; keep every recorded result unchanged. |
| Canonical packages, private state, platform mirrors and ignore rules | Retain untouched | No source installation, cleanup, mirror repair, sidecar fabrication or ignore-rule change. |
| Inaccessible/external consumers | Defer claims | Assessment records the owner's confirmation of no known external consumers, not universal proof of absence. A newly identified consumer requires reassessment, not automatic restoration. |
| Existing safety proposals | Owner disposition deferred | Existing 854 and 855 overlap the retired subsystem. Neither was edited, closed or duplicated. |

## Explicit workload-policy maintenance

The assigned task's step 4 authorizes the assessment's bounded amendment:
`workspace-skill-contract` now covers surviving status/privacy and retirement,
not the removed projection lifecycle. Its **name, command and position remain
identical**. The entire manifest is byte-identical, including Heavy priority 3,
resource, timeoutMs 900000, every unrelated step and ordering. No tier is moved
or weakened to obtain a result.

This is a semantic workload amendment despite the unchanged dispatch definition.
The new execution spec records the changed coverage before implementation.
No old executable plan is reused for this task. Existing plans expecting the
former lifecycle must use supported coverage/seal amendment before future reuse;
their old seals, runs, reservations and bindings are not bulk-rewritten.
Gate-only checks are maintenance results, never the ordinary task-tier PASS.
There is no gate-code or manifest patch to activate.

## Requirement-to-delivery map

All cases below are in `scripts/workspace-skill-sync.test.mjs`.

| Requirement | Planned / actual guard and detecting assertion | Evidence status |
|---|---|---|
| R1 consumer-safe disposition | Retired aliases/exports absent; direct retired CLI invocations produce fixed failure before any state changes. Active code/instruction caller assertions reject the retired names. | Delivered; execution results recorded below. |
| R2 optional status privacy and read-only safety | Independent fingerprint oracle; all four exact outcomes/codes; text and JSON privacy; complete entry/byte/mode/mtime snapshots, with no projection and with existing projection/staging/backup/uncertain lock. Symlinked root/ancestor/skill/sidecar and unsafe source fixtures fail closed. Invalid/oversized input and sidecar fixtures cannot echo private data. Different runtime body can still yield metadata match, explicitly not loading proof. | Delivered; execution results recorded below. |
| R3 unrelated coverage, ignores and history | Exact manifest and ignore byte assertions; unchanged unrelated npm script map; Heavy owning registration, priority and timeout assertions. Preserve old registry events through supported append-only operations and compare before/after evidence outside the suite. | Delivered; maintenance and bound-tier evidence remain distinct below. |
| R4 direct canonical source selection | Current guide/README/replit instructions need no projection for ordinary custom or platform system skills. Optional status stays explicit-source-only and fail-closed. Caller assertions cover these surfaces. | Delivered instructions; actual platform loading unverified. |
| R5 owner-authorized advisory repair | Existing dependency guards now reject 1.16.1, resolve patched follow-redirects from its http-proxy consumer and verify a disposable clean locked install. Local HTTP cases use actual VM-created sensitiveHeaders arrays; positive controls prove the source receives credentials, the different-origin target strips them, and unrelated headers survive. | Delivered under revision 2; checks recorded below. |

The fingerprint oracle and invalid sidecar/input controls exercise actual
filesystem/CLI boundaries rather than only matching implementation text.
Snapshot checks detect newly created entries as well as changed/deleted bytes.
Static caller checks do not prove platform consumption or future Agent compliance.

## Observed checks

- Gate-maintenance suite:
  `timeout --signal=TERM --kill-after=3s 120s node --test scripts/__tests__/unified-gate.test.mjs`
  — **37/37 passed**, no failures/skips/cancellations, 30.1 seconds. This is
  maintenance evidence only, not task-tier PASS.
- Guarded owning-step diagnostic:
  `TASK_ID=468d5686-7f61-482c-a367-88300ff0d0e0 TASK_PLAN_FILE=.local/tasks/468d5686-7f61-482c-a367-88300ff0d0e0.md npm run gate:run -- --tier test-heavy --step workspace-skill-contract`
  — run `2ad21502-05a0-463d-8161-36dfd5a7969d`, **18/18 tests passed**,
  step exit 0, cleanup complete, no truncation; source fingerprint unchanged.
  Aggregate **INCOMPLETE** is expected for a filtered diagnostic, not Heavy PASS.
  The first dispatch attempt exceeded the shell's 60-second observation budget
  before a run record or workload dispatch existed; the subsequent invocation
  used the existing identity and a sufficient observation budget.
- Full bound Heavy run `147a6568-6843-4e6b-a5db-4869fbfd0702`:
  **INCOMPLETE**, no tier PASS. Startup smoke and startup boundary checks passed;
  `security-audit` **failed**, exit 1, cleanup complete, untruncated evidence.
  It reported installed `follow-redirects` 1.16.1 affected by high-severity
  `GHSA-mrwp-f3q8-3g9p`, plus four moderate findings (glob/minimatch and dependents).
  All later steps were not reached. The gate's aggregate reason was
  `tested source changed during execution`: the host added `exposeLocalhost`
  metadata for existing port 5001 during startup checks. Both the failed audit
  and target drift remain recorded, not converted to PASS.
  Evidence: `.local/failure-gate-unified/runs/147a6568-6843-4e6b-a5db-4869fbfd0702.jsonl`;
  the registry retains the revision, plan/workload hashes and before/after target.
- Audit provenance: current package.json was structurally compared with the
  rollback anchor after removing exactly the four retired aliases; the entire
  remaining object is identical, including dependencies and overrides.
  Lockfile bytes also match the anchor exactly (SHA-256
  `8912c3757224466cc294b573ea4347a44d8008e35d5741911ca5435ba157ec6e`).
  Installed `follow-redirects` is 1.16.1. This supports contextual
  **SELF_CLASSIFIED_PRE_EXISTING** for the dependency advisory, not an ignored
  baseline, successful audit or successful Heavy run.
  An audit-kind step has no supported isolated retry route here; no bypass or
  unguarded audit retry was used. No baseline entry was added.
  Supported `gate:classify` recorded this result as
  `e6b300fd-873f-4120-a8c5-2b8edec07f2a`, **INCOMPLETE**: classification is not
  required-tier validation or proof of PASS.
- Maintenance manifest parity: **PASS**, four tiers/package scripts verified.
  `gate:merge-guard`: **READY**. Before/after registry comparison preserved all
  recorded historical prefixes and tombstones. No unrelated task was amended.
  `git diff --check`: clean.

Before task-bound validation, the already queued ad-hoc Heavy workflow was stopped
through its managed control, and the other validation workflows finished.
No existing lease was removed or pre-existing process manually signalled.
No application code changed, so no application restart is required.
After execution, the unrelated host-added port-exposure field was removed through
the validated configuration replacement route; no port mapping or command changed.
The original drift and failed run were preserved rather than rewritten.
No follow-up batch was published: the existing overlapping safety proposals are
left to the owner, and the required Heavy failure stays with this assignment.

## Revision 1 stop point

**Implementation delivered; completion BLOCKED.** The assigned full validation
did not pass. Dependency repair is expressly out of scope, so no audit fix,
dependency update, baseline suppression, weaker tier or skipped workload was
introduced. The smallest next step is authorized repair of the existing
dependency advisory, followed by the complete admitted Heavy run from settled
preview metadata. Native task completion has not been claimed. The focused
retirement checks remain passing evidence for their tested source snapshot;
later handoff-only updates do not change the tested helper or suite.

## Owner-authorized dependency amendment

The owner answered **Authorize dependency repair** to the scoped expansion
question. Supported `gate:amend` preserved identity/history and sealed revision 2;
`gate:guard --tier test-heavy` returned **ADMITTED**, revision 2, before edits.
The original dependency exclusion is amended only for the blocking high-severity
`follow-redirects` advisory and its guards. No unrelated dependency repair, audit
threshold reduction or workload change is authorized.

The existing `http-proxy` override is raised from `^1.16.1` to `^1.16.2`.
Managed installation reapplied the existing direct parent
`http-proxy-middleware@3.0.7` without changing that dependency declaration.
Consumer resolution now reports `http-proxy` → `follow-redirects@1.16.2`.
The only effective lock delta is that leaf's version, integrity and matching
public npm tarball URL. Managed-install internal registry URLs were normalized
back to portable public URLs, preserving integrities and unrelated records.

The existing tooling/network security tests gained the new version floor,
negative controls rejecting 1.16.1, a clean-install consumer-relative assertion,
and same-/cross-realm sensitive-header cases. No production application source
was changed. The unchanged Heavy workload already owns these tests under
`unit-tests` and retains the real `security-audit` step.

Current revision 2 completion: **PASS**, full admitted Heavy validation succeeded.
The earlier incomplete observations remain historical facts, not discarded failures.

Revision 2 guarded network diagnostic
`5a6ec139-fe73-4a84-864a-1c9210c57e38`: **11/11 passed**, zero failed/skipped,
including both cross-realm credential-stripping cases; diagnostic outcome
**SUCCEEDED**, aggregate **INCOMPLETE** as expected for a selected file.
This uses the registered `unit-tests` adapter under the unchanged Heavy binding,
not an unguarded direct suite. Full Heavy remains required.

For the successful full run, the host's settled `exposeLocalhost` metadata was preserved
for existing port 5001 rather than removing it before a lifecycle check that
recreates it. This is development-preview metadata only: no port mapping,
application command, deployment or source-fingerprint policy is changed.

## Final revision 2 validation

Command, with the admitted identity and exact sealed plan:

```sh
env -u REPLIT_DEV_DOMAIN \
  TASK_ID=468d5686-7f61-482c-a367-88300ff0d0e0 \
  TASK_PLAN_FILE=.local/tasks/468d5686-7f61-482c-a367-88300ff0d0e0.md \
  npm run gate:run -- --tier test-heavy
```

The local-only environment adjustment prevents the isolated browser server from
using the proxied development origin; no persistent environment setting changed.

- Run: `96648b4e-f739-4b8b-90f8-119c4889a8a5`, **PASS**, revision 2.
- Sealed plan hash:
  `3f35dd0bea0b3251f36b9f5188af8da10afe2f87a6a12e08f39cb13874d9c71b`.
- Unchanged workload hash:
  `b97e7282b502b201b5dbce053c829127ef14266c924b0389eaf253ecbcd358a5`.
- Tested HEAD: `70338d114ffc7f8790ba3435fa92ea256fc0ab19` plus recorded working
  changes. Before/after filesHash:
  `18c5b2e2805a1e4769445f3c8b3321e9edbbd8a03dae9189d38ac417f4c36adf`
  on both sides; no tested input drift.
- All **19 registered steps passed**, no unreached steps. Elapsed 870,979 ms,
  within Heavy's unchanged 900,000 ms budget. Cleanup complete; no timeout,
  interruption or output truncation.
- `workspace-skill-contract`: **18/18 passed**; covers R1–R4.
- `unit-tests`: **322 passed**, no failures or skips; includes R5's actual local
  redirect cases, installed/locked version checks and disposable clean-install
  consumer assertion.
- `security-audit`: **PASS** at the unchanged high threshold. Four moderate
  findings remain in the unchanged glob/minimatch dependency chain; no high
  findings remain. This is not a claim of zero vulnerabilities.
- Browser tests: **131 passed, 2 existing conditional skips**. Skips were
  `isolated anonymous pageview diagnostic @security` and
  `POST /api/track/pageview returns 429 after threshold`; they were not enabled or
  removed for this task. No claim of executing those skipped cases.
- Public landing-page screenshot loaded successfully during browser validation;
  anonymous auth returned the expected 401. This screenshot is not skill-loading
  evidence.
- Raw step evidence:
  `.local/failure-gate-unified/runs/96648b4e-f739-4b8b-90f8-119c4889a8a5.jsonl`;
  the append-only registry retains the run and plan/workload/target context.

All R1–R5 required implementation and guards are delivered. No additional
retirement consumers were found. The PASS above describes its exact recorded
target, not subsequent main-project changes.

### Subsequent main-project integration

The incoming dependency-security change independently patches glob, minimatch and
the same follow-redirects issue. Its lockfile and security assertions are retained;
no dependencies were downgraded. The redirect cases are equivalent: both exercise
array/object headers with same/foreign-realm sensitive-name arrays, prove actual
foreign-realm identity, and check source receipt and cross-origin stripping.
The combined suite keeps the incoming implementation and this task's additional
negative version assertion rejecting follow-redirects 1.16.1. The four moderate
findings above describe the earlier tested target, not a fresh audit of this
combined state.

Registry conflicts were resolved through the existing validated registry save
mechanism, comparing the result against both parents. All identities, histories,
seals, results and tombstones from both parents remain intact. The authoritative
registry was not discarded as transient runtime state. Completion checks must
evaluate the combined state; the earlier PASS is not relabelled as a new run.

## Source/config rollback

If an authorized retirement rollback is needed, apply only the inverse of this
task's projection-tooling changes through a normal source change, using the anchor
above as reference rather than blindly replacing whole files:

- `scripts/workspace-skill-sync.mjs`, `scripts/workspace-skill-sync.test.mjs`
- The four removed aliases in `package.json`, plus task-owned instruction changes
  in `README.md` and `replit.md`
- `docs/skill-mirror-sync.md`, `docs/skill-mirror-sync-capability-checklist.md`

Preserve all subsequent main-project edits. Keep current patched dependencies,
lockfile and security tests, including follow-redirects 1.16.2 and incoming
glob/minimatch repairs; do not restore vulnerable dependencies to undo unrelated
projection retirement. Preserve this handoff as historical evidence; append a
rollback disposition.
Reassess current executable coverage and use `gate:amend` with complete specs
before reuse of affected plans. Do not reset Git or the gate registry, remove
identities, overwrite old seals/results, regenerate private projections, restore
stale generated state, remove uncertain locks, or repair platform mirrors.
No authored canonical package or runtime copy is part of the rollback.

## Limits

No real source-to-platform metadata parity, runtime-body equality, Agent loading,
remote workflow behavior, deployment or cross-workspace propagation was verified.
No secret values were read. No publishing occurred. This is repository-tooling
retirement, not deletion of any private generated state.
