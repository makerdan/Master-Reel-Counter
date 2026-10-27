# Admitted heartbeat browser coverage

## Execution context

- Approved scope: detecting browser tests only, using the production hook in a
  disposable document. Production behavior, authentication and protocol unchanged.
- Local identity: `91716147-ed4c-46f6-9815-a61cf2e25dbc`, sealed revision 1;
  plan hash `4ddfd7c7d6897d0f46d9b554d465344baa942afa0ae67225b72ba00ce8488440`.
- Unified contract:
  `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Regression Guard contract:
  `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: self-satisfying pure detecting tests, non-material scope.
- Preflight: provisioned via `gate:new` with stable retry claim, then
  `gate:guard --tier test-heavy` returned `ADMITTED` before implementation.
  No amendments. Baseline catalog inspected and empty.
- Separate read-only verification: not selected.

## Requirement-to-delivery map

All cases are in `tests/mobile-layout.spec.ts`, in the existing disposable
`room admission client contract` fixture, importing the real production hook.

| Label | Planned contract | Delivered assertion / recurrence detection |
| --- | --- | --- |
| H1 | Admitted silence deadline and recovery | No ping at 24,999 ms, exactly one at 25,000 ms; open at 44,999 ms and close once at 45,000 ms. Retry absent at 999 ms and present at 1,000 ms. Open/pong/wrong-room joined do not refresh or admit; matching joined plus duplicate joined/pong produce exactly the six expected invalidations and one bounded refresh indicator. |
| H2 | Pong extends only silence | Pong at 30,000 ms keeps the connection alive past the original deadline and any restarted admission deadline. Second ping remains at 50,000 ms. No join or cache refresh repeats; close occurs exactly at 75,000 ms, not before. |
| H3 | Replacement ownership | Replace an admitted socket at 20,000 ms. Pass its old ping/silence deadlines; replay its captured timer callbacks, saved message callback, error and close. No extra send, close, invalidation or socket appears. A stale pong cannot postpone the replacement's own exact 65,000 ms deadline. |
| H3 | Admitted teardown | Unmount immediately before the first ping, replay queued heartbeat/message/error/close callbacks, then advance 90,000 ms. Exactly one close, no ping, cache refresh or new socket. |

The fixture records only the existing 25-second interval and 45-second timeout
callbacks and delegates scheduling to Playwright's clock. Replaying canceled
callbacks exercises the production ownership guards even if a callback had
already been queued before cancellation. Ordinary clock advancement independently
checks actual cancellation. No production source is replaced or modified.

## Validation and evidence

Bound tier: `test-heavy`, as defined in `docs/validation/manifest.json`;
`browser-tests` runs this spec, with compiler and unit checks also included.
Tier timeout: 900,000 ms. No filtered run substitutes for the full workload.

Supported invocation:

```sh
PORT=5123 TASK_ID=91716147-ed4c-46f6-9815-a61cf2e25dbc \
TASK_PLAN_FILE=.local/tasks/91716147-ed4c-46f6-9815-a61cf2e25dbc.md \
npm run gate:run -- --tier test-heavy
```

Use the existing configured port 5123 only after confirming it is free, to avoid
interrupting or reusing an existing service. Browser validation provisions its own temporary database. Run outcomes,
tested target fingerprints and per-step evidence are stored by the supervised
runner in `docs/validation/unified-registry.json` and its referenced local run
artifacts, outside the sealed plan. This handoff describes delivered assertions;
only a completed bound-tier run establishes validation PASS.

### Interrupted first attempt

Run `2f0ea5fa-fc73-4b55-8241-cb3270ca7986` reached PASS on all 18 non-browser
steps. It was intentionally canceled through the runner's SIGTERM handling after
an independently running heavy workflow was discovered sharing browser-auth
fixture files. The runner recorded `INCOMPLETE`, confirmed cleanup, and preserved
the same before/after target fingerprint. This is not a passing validation run
or baseline provenance. No existing workflow was stopped. Its incidental port
5200 mapping was removed after owned-server cleanup; subsequent execution uses
an existing configured port. Final results remain in the runner's records.

### Delivered-case and full-run results

Full run `d8abbd8d-123c-4264-a360-59231ee89734` executed all 19 heavy steps:
all 18 non-browser steps passed with confirmed cleanup. The browser report
recorded **99 passed, 2 failed, 2 skipped**. All four H1/H2/H3 cases above passed.
Local browser coverage is Chromium and mobile Chromium; WebKit is CI-only here.

The two unchanged cases also failed when retried alone through the bound-tier
browser diagnostic route:

| Case | Full-run failure | Isolated diagnostic |
| --- | --- | --- |
| `clerk-preview-bootstrap.spec.ts` / real preview loads Clerk JavaScript over valid HTTPS with bounded CSP | Unexpected page error `Error` | `fee91855-2ec4-4fe6-85aa-27a2f32d3b0a`: FAILED, one selected/executed case |
| `offline-queue.spec.ts` / public cache writes survive offline use and handled storage failures | Two `WebSocket closed without opened.` page errors | `64e91915-cdc5-4f39-8030-21c9899aa846`: FAILED, one selected/executed case |

Executor assessment: self-classified pre-existing using unchanged-diff and
execution-boundary evidence. Neither test nor the production code, service
worker, authentication or dependencies changed. The new fake WebSocket and
timer recording run only inside the disposable route in a different spec/page;
the preview case runs before that spec, and both isolated diagnostics reproduce
their errors without executing it. This is contextual evidence, not a catalog
baseline or a claim that an isolated pass proved provenance.

The full runner result remains **INCOMPLETE**, not PASS: the host automatically
reinserted the incidental port-5200 mapping during execution, changing the target
fingerprint, in addition to the browser step's failures. Its before/after target
fingerprints and all failures remain preserved. The clean source delivery removes
that unrelated mapping; no application/test behavior was changed after the run.
No production repair, validation-policy weakening or baseline edit was made.

The four assigned detecting cases are delivered and observed passing. Overall
heavy validation remains unsuccessful; diagnostic runs do not replace it.
The full browser report was preserved outside the sealed plan at
`.local/failure-gate-unified/runs/d8abbd8d-123c-4264-a360-59231ee89734.browser-report.json`.
The two failure-classification records are retained in the same task's runner
history.
