# Photo storage diagnosis recheck

## Disposition

**PASS — complete admitted `test-heavy` workload.** This is a fresh validation
of unchanged behavior, not a storage repair or a production-incident attribution.
No application, dependency, lockfile, validation workload, migration, or baseline
was edited. No production photos were read, uploaded, deleted, or deployed.
Separate independent verification: **not selected**.

The historical investigation remains intact in
`docs/validation/photo-storage-timeout-diagnosis-handoff.md`.

## Revision and admission

- Assigned task: 1302, Recheck Photo Storage Diagnosis.
- Stable claim: `photo-storage-timeout-recheck-main-updates`.
- Supported `gate:new` identity: `ad68d71d-a890-4ede-ba9d-4ed5c69acb11`,
  sealed revision **1**, bound only to **test-heavy**.
- Plan: `.local/tasks/ad68d71d-a890-4ede-ba9d-4ed5c69acb11.md`.
- Plan SHA-256:
  `96dda655ff190410f20d8c3979d8c59e4e2318c061ce0d61199bb7b93b88efa2`.
- Unified contract:
  `93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525`.
- Regression Guard contract:
  `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Workload:
  `2e719de508c6cb6ecb2776ba0a18be40f2243ec75132ccd358eca3ab0da13840`;
  `docs/validation/manifest.json`, 19 steps, 2,040,000ms bound.
- Canonical preflight inspected the empty, parseable baseline catalog and actual
  heavy workload. No baseline was ignored, repaired, or waived.
- `gate:guard --tier test-heavy` returned **ADMITTED** before any workload.
  Local guard admission is not native approval authentication; ordinary assigned
  task authorization was checked by the executing Agent.
- Tested source: `1bbc8ec9eed8e8d73aa32c2fd0051f27647a6455`, clean at dispatch;
  runner fingerprint
  `99ac78a98b109c353d5c7d4b09a381d032ea0cb7c4a29b0189451b7071129f63`.
  The runner recorded `dirty:false`, `changed:false`.
- Unchanged `server/routes.ts` SHA-256:
  `85c2b1bc3d5b6716726f543b7924a93454ecfe06b39462d64d0e5d9d9231b48b`.

## R1 — Main and installed dependency state

At preflight, HEAD, local Main, and `main-repl/main` agreed on the tested source.
Its ancestry included the relevant root dependency update `6a60e9e4` and
Mockup Sandbox update `737b30f0`. Both independent package/lock pairs were present
without working-tree changes. Installed versions were inspected without running
an installer or editing any dependency files.

| Dependency | Root declaration | Sandbox declaration | Root lock / installed | Sandbox lock / installed |
|---|---|---|---|---|
| `@hookform/resolvers` | `^5.9.2` | `^5.2.2` | 5.9.2 / 5.9.2 | 5.9.2 / 5.9.2 |
| `zod` | `^4.6.7` | `^4.6.7` | 4.6.7 / 4.6.7 | 4.6.7 / 4.6.7 |

The following are the actual lock and installed versions; each pair agreed:

| Consumer | Root | Sandbox |
|---|---|---|
| Vite | 7.3.8 | 7.3.8 |
| `@tailwindcss/vite` | 4.1.18 | 4.2.2 |
| `@babel/core` | 7.29.7 | 7.29.7 |
| PostCSS | 8.5.31 | 8.5.31 |
| Browserslist | 4.28.9 | 4.29.4 |
| Lodash | 4.18.1 | 4.18.1 |
| Micromatch | 4.0.8 | 4.0.8 |
| Tinyglobby | 0.2.15 | 0.2.15 |
| esbuild | 0.25.12 | 0.28.2 |

A read-only inventory against the dependency-security check's relevant version
floors inspected 28 root copies and 13 sandbox copies, finding no
lock/installed mismatch or floor violation. The complete unfiltered unit workload
then passed, including `scripts/__tests__/dependency-tooling-security.test.mjs`.
Thus the two former sandbox failures did not recur in this run; they were not
treated as catalog baselines.

SHA-256 of the four inspected dependency inputs:

- Root manifest:
  `5a3a4d797691997054be219c78290f4b3398e54404c1012e11a83a22751e6789`
- Root lock:
  `49d6dfb81eb9365949692838a80d65efb2d404b9a56c8b6d182862f7063c0bed`
- Sandbox manifest:
  `0b21e149a8631c455788a6d296a3fe47a58c59e7a1ed9241a7ea26b06ba45c0e`
- Sandbox lock:
  `6213a7889dc820b3a43509c52bc3cbc9d851210cce4ea7143e67eaa36acd4029`

After validation, `main-repl/main` advanced to
`bee8ba413dd0c437bb98e73d6a48cab612be6d58`; a read-only comparison found **no
changes to any of these four dependency files** from the tested source. This
report does not claim validation of that later commit's unrelated photo behavior.
The local post-run commit `170e7d62` contains only this admission/run's registry
records, not application or dependency changes.

## Requirement-to-delivery map

| Requirement | Planned and actual evidence | Disposition |
|---|---|---|
| R1 — Current dependency state | Main ancestry, four dependency input hashes, direct installed-copy inspection above; complete unit workload includes both formerly failing sandbox checks. | PASS. No synchronization or installed-state blocker, and no dependency repair performed. |
| R2 — Controlled photo outcomes | `server/__tests__/routes.test.ts` unconditionally invokes `photo storage timeout diagnosis with isolated route and internal reads`, using `photo-storage-timeout-diagnosis.test.ts`. The actual new, unfiltered `unit-tests` observation exited 0: 447 tests, 446 passed, 0 failed, 0 cancelled, 1 skipped. This diagnosis entry has no skip/filter and awaits all 28 assertion-bearing scenarios. | PASS through the new full-tier execution, not a source-only or earlier-run claim. The retained unit output is a bounded tail plus full-output hash, not an individual scenario transcript; no new per-scenario millisecond measurements are claimed. |
| R3 — Protected user journey | New `browser-tests` observation explicitly records case 221/221 on mobile Chromium: `tests/mobile-photo-upload.spec.ts:619`, “hands a captured photo to Photos Reel and reloads its protected image”. Browser outcome: 219 passed, 2 skipped, no failures. | PASS. This named case ran, rather than being one of the skips. It asserts successful authorized protected GETs, decoded 37×23 dimensions, persisted metadata, a new successful GET after reload, unchanged saved photo state, and an empty queue. |
| R4 — Honest complete result | Run `3d3fde79-570b-4cfe-8a01-cea0212724b3`, revision 1 and plan hash above; all 19 required steps EXECUTED/PASS, omittedSteps 0, no timeout/interruption/recovery/resume, process exit 0. | PASS for the exact tested source/workload. Existing unit/browser skips are reported, not counted as passing cases. No filtered retry, baseline waiver, or substitute run was used. |

## R2 interpretation: unchanged behavior, not repaired behavior

The 28-scenario diagnostic extracts actual route/loader AST bodies and uses
synthetic authorization, fake cloud responses, temporary local fixtures, and
both controlled and real clocks. It does not fetch production objects or prove
real-provider latency. Three boundaries are exercised: protected HTTP, bounded
internal reads, and unbounded internal reads.

| Existence result | Local fallback | Asserted HTTP / internal result | Asserted warning behavior |
|---|---|---|---|
| Fast true | absent or present | 200 cloud bytes / cloud bytes | Timer remains; misleading warning after completion at the controlled five-second deadline |
| Fast false | present | 200 local bytes / local bytes | Misleading timeout warning after completion |
| Fast false | absent | 404 / `ENOENT` | Misleading timeout warning after completion |
| Immediate rejection | present | 200 local bytes / local bytes | Misleading timeout warning after completion |
| Immediate rejection | absent | 404 / `ENOENT` | Misleading timeout warning after completion |
| Unsettled at deadline | present | 200 local bytes / local bytes after deadline | One actual deadline warning |
| Unsettled at deadline | absent | 404 / `ENOENT` after deadline | One deadline warning, not proof the cloud object is missing |
| Access denied | absent | HTTP 403 before any provider call | No timer or warning |

Controlled stalls cover both fallback states on every boundary. Real-clock
stalls cover absent local fallback independently on all three boundaries and
assert completion near the five-second deadline (4.9–14 seconds permitted).
Each stalled provider subsequently resolves true; assertions require no late
cloud read and no repair of the already completed response/read. Fast-result
assertions require no warning before the deadline, a retained timer, and a
warning when that timer is fired. This deliberately characterizes the existing
defects; green diagnostics do not mean these behaviors were fixed.

## R4 full workload record

Invocation:

```sh
TASK_ID=ad68d71d-a890-4ede-ba9d-4ed5c69acb11 \
TASK_PLAN_FILE=.local/tasks/ad68d71d-a890-4ede-ba9d-4ed5c69acb11.md \
npm run gate:run -- --tier test-heavy
```

Run interval: **2026-11-29 03:15:04.023–03:38:38.739 UTC**;
elapsed **1,414,716ms** (23m 34.716s). Runtime Node 20.20.0, Linux x64.

Every following registered step executed and passed:

1. startup-smoke
2. startup-smoke-boundaries
3. schema-check
4. migration-contract
5. release-schema-contract
6. workspace-skill-contract
7. typecheck
8. storage-lint
9. port-reference-scan
10. storage-lint-contract
11. unit-tests — 114,471ms; 446 passed, 1 skipped, 0 failed
12. vite-hmr-tests
13. vite-hmr-recovery-tests
14. serial-lock-tests
15. port-authority-tests
16. manifest-parity
17. nested-tier-regression
18. collision-smoke
19. browser-tests — 1,142,611ms; 219 passed, 2 skipped

The actual current manifest has no separate dependency-audit step. Dependency
security assertions ran within `unit-tests`; this report does not invent an
additional audit execution.

Retrievable evidence:

- Local step observations:
  `.local/failure-gate-unified/runs/3d3fde79-570b-4cfe-8a01-cea0212724b3.jsonl`
- Local complete summary:
  `.local/failure-gate-unified/summaries/3d3fde79-570b-4cfe-8a01-cea0212724b3.json`
- Durable admission/run event:
  `docs/validation/unified-registry-v2/tasks/ad/ad68d71d-a890-4ede-ba9d-4ed5c69acb11/events/00000003.json`
- Durable referenced run object:
  `docs/validation/unified-registry-v2/objects/c5/c5e02ce907e2b29196f651b72030b160bb32358a383c5b07b0493677e130677d.json`
- Unit output SHA-256:
  `b9fb4874ff93aa14b1d0e49551e3ac9239569031727949d79ce962d2ab1a59ce`.
  The JSONL retains the aggregate unit result and named protected-image browser
  execution in its output excerpts. Local run files remain environment-local;
  the registry and this handoff preserve the revision-bound disposition.

## Regression Guard

**Self-satisfying** — verification-only, material scope false. Existing
`photo-storage-timeout-diagnosis.test.ts`, invoked by `routes.test.ts`, and the
protected Photos Reel browser case are the checks themselves. Their assertion
boundaries and actual new run evidence are mapped above. No material behavior
change was included and no additional recurrence guard or independent review
was selected.

## Production uncertainty and remaining scope

No historical warning was correlated here with a deployed source revision,
request, or authorized object association. The earlier report's 38 warnings and
Test 003 incident remain historical context, not newly collected production
evidence. In particular, **there is no claim that these warnings caused the
Test 003 upload**. A late warning can occur after a successful read; an existence
deadline can produce a conditional false 404 without proving missing bytes.

The new run resolves the earlier full-validation blocker. It does not repair the
two characterized storage defects, establish production loss, validate later
Main photo behavior, or authorize any production photo access. No unresolved
execution blocker remains for this assigned recheck.
