# Audio and image AI resource hardening

## Context and scope

Assigned security repair; local plan `95865b82-0a49-4c8d-980e-17204756bf2a`,
revision 1. `gate:new` sealed the plan and `gate:guard --tier test-standard`
returned ADMITTED before application edits. Governing full contract pins:
`docs/validation/unified-pin.json` and `docs/validation/regression-guard-pin.json`.
Specification: `ai-resource-abuse.spec.json`. Baseline catalog was readable and empty.
Material classification: security and resource reliability; normal guard form.
No scope or tier amendment. Independent verification: not selected.

Retain existing rate-limit and bounded-resource helpers, as recommended by the
selected Unified Light guidance; no new framework, provider, UI, database table,
capability, or deployment changes. Both production route registrations acquire
the same app-scoped protection even when registered separately. Existing approval
and authentication remain required. All accounts, including Admins, are limited.

## Delivered policy

- Audio: 5 attempts per minute per authenticated account, across conversation IDs.
- Images: 3 attempts per minute per authenticated account.
- Shared audio/image allowance: 100 attempts per 24-hour window per account.
  Failed requests consume allowance; endpoint-rejected attempts do not reach the
  daily limiter and cannot trigger provider work.
- Shared nonqueued concurrency: one operation per account, two per server process.
- Rate rejection returns HTTP 429 and standard limit/retry headers. Concurrency
  rejection returns HTTP 429 and Retry-After. No IP or E2E-header bypass.
- Audio throttling precedes its large JSON parser. Concurrency protection wraps
  conversion, transcription and the full stream; image protection wraps provider
  generation. Slots release in finally, not on response close, so disconnecting
  cannot admit extra work while an operation is still running.

Limits are deliberately process-local, matching the existing application pattern.
Restarting resets allowances; independent replicas have independent allowances.
This is bounded request abuse mitigation, not a durable billing or monetary cap.
The 24-hour window starts with the account's first counted attempt.
Image JSON retains the application's existing parser/body limit; existing upload
validation, conversion cancellation and provider retry behavior are unchanged.

## Requirement-to-delivery map

All cases are in `server/__tests__/ai-resource-abuse-cases.ts`, imported by
the registered `server/__tests__/ai-provider-safety.test.ts` unit workload.
Counted fake providers prevent real charges; requests exercise actual HTTP
middleware and route handlers, not mocked limiter decisions.

| Requirement | Detecting assertion | Delivery |
|---|---|---|
| R1 endpoint/account limits | One extra request returns 429 with Retry-After without increasing conversion or provider counts; different conversation/IP/test header cannot bypass; another account succeeds | Audio and image account-rate cases |
| R1 shared daily allowance and recovery | Mixed audio/image requests exhaust 100 attempts across minute windows; both endpoints reject without side effects; another account and next daily window succeed | Shared daily-cap case with controlled Date |
| R2 shared concurrency | Held image operation rejects same-account audio; second account can convert audio; third account is rejected without provider work until release | Cross-endpoint account and server-slot case |
| R3 failures and cleanup | Provider failures consume endpoint allowance but release shared slots; subsequent audio succeeds | Provider-failure case |
| R3 disconnect lifecycle | Both image and audio disconnects retain slots while work is held; release permits another endpoint; aborted audio never transcribes or generates | Image and audio disconnect cases |
| R3 authentication and compatibility | Unauthenticated requests return 401 and consume neither allowance nor provider calls; ordinary authenticated requests complete; existing validation/model tests remain included | Authentication case and existing AI safety suite |

If the route limiter or shared wrapper were removed, the corresponding over-limit
or held-operation HTTP assertion would observe 200/provider work instead of 429.
Removing finally cleanup would reject the post-release permitted request.

## Validation

Assigned tier: `test-standard` (`docs/validation/manifest.json`), including
typecheck, unit tests, storage lint/contracts, port scan, Clerk release contracts,
live Vite HMR and manifest parity. Supported execution:

```sh
TASK_ID=95865b82-0a49-4c8d-980e-17204756bf2a \
TASK_PLAN_FILE=.local/tasks/95865b82-0a49-4c8d-980e-17204756bf2a.md \
npm run gate:run -- --tier test-standard
```

Observed run results are retained by the gate's revision-bound run history;
no outcome is inferred from the command alone. Source deliverables comprise this
handoff/specification, the shared AI protection, the two route integrations,
the compatible optional limiter-window argument, and HTTP regression cases.

### Observed outcome

Bound-tier run `44e467a1-8ed4-4620-8abf-21773545f400` returned **PASS**
(107,530 ms): all eight registered steps passed; the unit step reported
328 tests passed, zero failed. Evidence:
`.local/failure-gate-unified/runs/44e467a1-8ed4-4620-8abf-21773545f400.jsonl`.
Its before/after source fingerprints matched. This results-only addition was
made after the run; no tested application or test code changed afterward.
`gate:merge-guard` also returned READY.

The development workflow subsequently started successfully, and a screenshot
confirmed the public landing page renders. The protected signed-in UI was not
visually verified; the changed backend boundaries were exercised through HTTP
tests. No paid provider calls were made during validation.

An unrelated, already-running independent `test-heavy` workflow stopped at
`npm audit --audit-level=high` for dependency advisories, including
`follow-redirects` GHSA-mrwp-f3q8-3g9p. Neither dependency manifests nor lockfiles
were changed by this task. That independent workload is not reported as passing
and does not replace this task's assigned `test-standard` evidence.
