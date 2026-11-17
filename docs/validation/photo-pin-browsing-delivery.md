# Reliable photo pin browsing

## Governing scope and admission

Task 1198, admitted Unified identity `1bcb46ab-3f3b-41a5-ad93-e1c9de751c89`,
revision 1; plan hash
`f43bc779b5ca6b41b8503a6900e4aa6034d3c7d721328cc370d33687c7dded08`.
Pre-implementation `gate:guard --tier test-heavy` returned `ADMITTED`.
The empty failure-baseline catalog was inspected; no ignored or owned baseline
was selected. No scope amendment or separate read-only verifier was selected.

Unified full contract:
`5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
Regression Guard full contract:
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
Classification: material recovery, reliability, concurrency and draft-integrity
changes; normal recurrence coverage.

The selected Light guidance is satisfied by retaining the current photo browser,
request version guards and draft state rather than introducing another fetching
framework. One small LRU owns fetched pin snapshots only. Active drafts remain
outside the cache. The existing invalidate-on-edit and invalidate-on-departure
behavior is retained. Request generations use a monotonic component-local
sequence so releasing completed/cancelled bookkeeping cannot reuse an old request
identity. Completed work and superseded prefetches release their tracking entries;
late responses cannot repopulate cache from an abandoned prefetch window.

## Requirement-to-delivery map

All cases below are in `tests/photo-pin-load-race.spec.ts`. Tests exercise the
actual React photo browser against isolated authenticated fixtures. The cache
contract case imports the same Vite module used by the component, not a copy.

| Label | Trigger and required outcome | Delivery and detecting assertion |
| --- | --- | --- |
| R1 | Nearby pin GET fails while an active draft exists; retry must not clear the draft or switch its photo. | `PhotoMode.tsx` records nearby loading/error/success separately, scopes state to the displayed photo, hides stale nearby markers while loading, and retries only the nearby request. `nearby pin failure and retry preserve the active photo draft` asserts the error, retry, nearby committed marker, unchanged active photo number and draft row, preserved edited count after returning, correct server persistence, and zero nearby draft writes. |
| R2a | Cache grows during browsing; keep at most 12 server snapshots with LRU eviction. | `client/src/lib/photoPinCache.ts` bounds every insertion, refreshes recency on get, and supports deletion/clearing. `the production pin cache stays bounded and evicts the least recently used snapshot` asserts the maximum size across four capacities, hit promotion, eviction, empty-success caching, same-key replacement, deletion and clearing. |
| R2b | Revisit an evicted prefetched photo after its server pins change; fetch and render the current count. | `revisiting an evicted prefetched photo loads changed server pins` jumps across twice the cache capacity, awaiting all relevant prefetches, changes a never-active prefetched pin through the API, then asserts a fresh GET and rendered count 9. Using an unvisited prefetched photo is essential: revisiting an old active photo alone would pass the original invalidate-on-departure behavior without detecting an unbounded cache. |
| R3 | Delayed active/preload success or failure must not replace another photo's current pins or save them to the wrong photo. | The four pre-existing race/retry cases remain in the same browser suite with their pin identity, count and persistence assertions. Prefetch de-duplication skips the active photo when wrapping a two-photo collection so it cannot supersede an active request generation. |

## Validation route and evidence

Bound tier: `test-heavy`, defined by `docs/validation/manifest.json`.
The `browser-tests` step runs the file above through the existing isolated
database and typechecked Playwright wrapper. Lower tiers do not run these
browser assertions.

```sh
TASK_ID=1bcb46ab-3f3b-41a5-ad93-e1c9de751c89 \
TASK_PLAN_FILE=.local/tasks/1bcb46ab-3f3b-41a5-ad93-e1c9de751c89.md \
npm run gate:run -- --id 1bcb46ab-3f3b-41a5-ad93-e1c9de751c89 --tier test-heavy
```

The same admitted command with
`--step browser-tests --file tests/photo-pin-load-race.spec.ts` is the supported
focused diagnostic route. A successful focused diagnostic does not constitute
a full-tier PASS.

Run outcomes and tested target fingerprints are recorded by the gate in the
task's append-only registry history and local run evidence; consult that history
for the observed final status rather than inferring success from this delivery
map. No production deployment, data migration or authentication change is part
of this delivery.

Focused evidence before the full tier:

- Diagnostic `9e7be2fe-c767-4387-866f-8600dd3b587f`: six of seven cases passed,
  including nearby retry/draft preservation, the LRU contract and all four
  existing race cases. The eviction browser case exposed a test input-focus
  issue and then an authenticated forwarding-fixture issue, not passing evidence.
- The corrected eviction-only diagnostic completed with `SUCCEEDED`, one case
  executed and passed, with cleanup confirmed. Its tested files fingerprint is
  `1b3490014f23b7d8d96e29eaaccd6bacb15fe35eeb75edda4900c2b1ff7589ba`.
  Passive request/response observation replaced unnecessary GET forwarding; the
  test keeps the actual browser transport and asserts the fresh response succeeds.
  These focused results do not substitute for the bound full tier.
- Final complete focused-file diagnostic
  `c9c324dd-eb97-4b2a-97b9-689b916a6515` executed **7/7 cases successfully**,
  with zero failed/skipped/cancelled cases and cleanup confirmed. It includes
  both task scenarios and all retained race checks together. The tested files
  fingerprint is
  `6841f50971eca85d9b430cf226964e6cea50b5ba68c56ad1138d2a6d8aef9de4`.
  The wrapper's diagnostic-only exit/status remains INCOMPLETE by design; the
  browser test-level outcome is SUCCEEDED. The compiler-gated browser entrypoint
  also completed the application's and browser harness's TypeScript checks.

## Full-tier outcome and remaining validation limit

`gate:run --tier test-heavy`, run
`51f6acea-c2f7-43f2-88a9-6e4ddf2f6366`, returned **FAIL** at
`workspace-skill-contract`. Startup smoke, startup boundaries, security audit,
schema check, migration contract and release-schema contract passed before it.
The later steps were not reached; the full tier is **not PASS**.

The failing test is
`all unrelated scripts, validation order/budgets and private-state ignore bytes are preserved`
in `scripts/workspace-skill-sync.test.mjs`. It expects package-script SHA-256
`e6e6ae4d60296699603b21931824012c4984a9c737cb9730ee1c0cc78d66eecb`,
but the starting commit and current tree both calculate
`ed4c4c4f4be51b6f61426cdb0615e342eec02aee51f57daf40ca333a7dd53ce5`.
The test, `package.json`, validation manifest, `.gitignore` and `.replitignore`
were compared byte-for-byte with HEAD and are unchanged by this task. The
supported isolated `workspace-skill-contract` retry reproduced the same failure.
This is a self-classified pre-existing deterministic checksum mismatch, not
evidence that a retry passed and not a waiver of the full tier.

No stale digest, baseline record, tier, ignore file or validation command was
changed to work around it. Repairing/reconciling that separate contract requires
its own authorized scope. The task's focused browser evidence remains distinct
from this full-validation limitation.
