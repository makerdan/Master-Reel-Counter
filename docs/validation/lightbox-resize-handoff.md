# Lightbox resize coverage handoff

## Governing scope

- Native task: 1131.
- Admitted local identity: `2141f2b4-dfc3-4061-9888-6234c3b85377`, revision 1.
- Sealed plan hash: `80f608f2d98a3609aea1108fd11071cdcd2f00fa20201f237749b00894edb69d`.
- Unified contract: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Form: self-satisfying, non-material pure browser coverage. No production behavior changes, gestures or product repairs are included.
- The supported provisioner created one claim and binding; `gate:guard` admitted revision 1 before the test edit. No amendment was needed.
- Baseline catalog has no entries; none are ignored or owned.
- Separate read-only verification: not selected.

## Delivered requirement map

All new assertions are in `tests/photos-reel-lightbox.spec.ts`, case
“stays bounded, pin-aligned, resettable and navigable after viewport resizes while zoomed.”

| Requirement | Actual detecting assertions | Observed result |
| --- | --- | --- |
| Zoom and drag before resizing | Five real zoom-button clicks; mouse drag; rendered image moves 40px horizontally and 30px vertically | Passed |
| Narrow and wide compatibility | Start at 1400×900, resize while zoomed/panned to 390×700, 1600×900 and 480×640; numeric zoom stays within 1–8 | Passed |
| Normalized pin attachment | Marker center matches image-relative (35%, 64%) coordinates within 2px on both axes, before/after resizes and reset | Passed |
| Centered 1× reset | DOMMatrix scale 1 and translation 0/0; image center within 2px of resized viewport center; positive image size and all image edges inside viewport | Passed |
| Reset remains fitted across another resize | Repeat centered/fitted 1× assertions at 1400×900 and 390×700 | Passed |
| Controls remain usable | Visible close button after zoomed resizes; click reset, next, previous and close after resizing; assert exact photo sources, centered navigation and removed overlay | Passed |

These results come from the guarded diagnostic run
`b4f9dcf0-6e79-44d2-b59b-910d8f7c249b`, revision 1. All four cases in
the lightbox file executed and passed, with no skipped or cancelled cases.
The run's target fingerprint and exact selected cases are retained in
`.local/failure-gate-unified/runs/b4f9dcf0-6e79-44d2-b59b-910d8f7c249b.jsonl`
and its adjacent `.tests.json` evidence. Diagnostic results are not full-tier acceptance.

## Required full-tier validation

Assigned tier: `test-heavy`, using `docs/validation/manifest.json`.
Workload hash: `47aef38ccbaca05f4a89e0dec8244608be4b4dec17049de8e31c3444a93af9e1`.

```sh
export TASK_ID=2141f2b4-dfc3-4061-9888-6234c3b85377
export TASK_PLAN_FILE=.local/tasks/2141f2b4-dfc3-4061-9888-6234c3b85377.md
npm run gate:guard -- --tier test-heavy
npm run gate:run -- --tier test-heavy
```

Preserved earlier attempts:

- `e671f1a2-202d-4df2-b61d-017f0ee90f34`: INCOMPLETE, interrupted by an outer shell timeout. Not a pass.
- `ac400ae1-78aa-4ede-a1dc-94f43c72b21b`: INCOMPLETE, heavy-tier timeout while browser tests were running, with cleanup complete. All preceding 18 steps passed; browser completion was not established. This attempt preceded the final drag/fit assertion strengthening.

Final full-tier attempt:

- `3b2750de-1825-4ead-9d24-d026bb93abd8`: **INCOMPLETE**, timed out at the same heavy-tier budget; all preceding 18 steps passed and browser cleanup completed. The browser output reached case 156/162 before termination. No full-browser PASS is established.
- Tested target: HEAD `bb69bd4ba500f7e01d6784f21e08ac5b86dea02c`, files hash `4ab42f496037345911b89fbe128896e7005db4e9dba6afb11933f182e549066c`, plan revision 1. The final test source was unchanged after the passing diagnostic.
- Exact step observations remain in `.local/failure-gate-unified/runs/3b2750de-1825-4ead-9d24-d026bb93abd8.jsonl`; the summary is adjacent under `summaries/`.
- This outcome paragraph was added after that run; it does not claim the final documentation bytes were part of the tested target.

Required acceptance is unresolved. Both complete-tier attempts reached browser
execution but exceeded the configured time budget. Browser logs also show repeated
object-storage existence-check timeouts; their causal contribution is not proven.
No checks, filters or limits were changed to make validation pass. Stop further
retries pending approval for a narrowly scoped investigation of the full-tier
timeout and any supported amendment it needs. Diagnostic-only success does not
satisfy the required full tier.

## Remaining boundaries

- Chromium desktop browser with narrow/wide viewport resizing, not a claim of native phone rotation or WebKit coverage.
- Uses the existing 1200×900 fixture and one normalized pin per photo; not exhaustive aspect-ratio or pin-coordinate coverage.
- No changes to resize behavior and no newly discovered product defects repaired.
- Pointer cancellation and closed-lightbox keyboard-listener lifecycle are separate possible test gaps, not deferred acceptance requirements for this task.

## Owner-authorized timeout investigation

The owner approved “Investigate validation timeout.” A supported same-tier
amendment admitted revision 2 before the additional diagnostic workload.
Revision 2 plan hash:
`4b2dd1743db78b5c6eec8fae504932780f0a5bcaa9b28ee00df442e86407aee6`.
It retains every resize requirement and prohibits production repairs,
validation-limit changes, omitted checks and diagnostic-as-acceptance claims.

Measured findings:

1. In the final revision-1 full run, the first 18 steps consumed 197,470ms.
   The browser step then consumed 822,747ms, exhausting the shared 1,020,000ms
   tier budget. This establishes deadline exhaustion, not its underlying cause.
2. The storage warning is not reliable timeout evidence: the losing timeout in
   the existing upload-serving Promise.race is not cancelled when the lookup
   settles first. Warning counts cannot establish accumulated network wait.
   No application code was changed.
3. Revision-2 whole-browser diagnostic
   `6b93b7fe-7871-4cc0-bcd9-fc5759b54472` finished without timing out:
   browser step 786,971ms, 87 passed, 72 failed, two skipped and one not run.
   Most failures were `403 pending_approval` before session creation; one earlier
   fixture sign-in reported that its disposable provider user no longer existed.
   The new resize case was blocked by fixture creation in that run, not a failed
   geometry assertion.
4. During that diagnostic, the native workflow API showed an independent
   managed `test-heavy` workflow running the same lightbox suite, with server
   connection-refused errors of its own. Both browser entry points use shared
   saved-login and cleanup-marker paths. Concurrent setup/teardown can therefore
   overwrite login state and delete another run's provider fixture. This is a
   verified interference mechanism; attribution of every individual failure to
   it is not claimed. Existing follow-up #1134 owns concurrent-login isolation.
5. The independent managed heavy workflow was allowed to finish without
   interruption. It was observed failed before dispatching the next diagnostic.
   The first non-fixture browser failure was retried alone through the supported
   selector route: `6ef8a2ce-7c63-43ea-a60c-b4a20397dd9f` executed
   `tests/entry-footage.spec.ts` / “committed Photos metadata and count edits
   preserve an odd total in meters” successfully. This proves intermittency,
   not pre-existing provenance.

The next required acceptance attempt uses the unchanged full bound tier after
checking that all managed validation workflows are idle. No timeout increase,
baseline waiver or product repair is justified by the conflicting runs.
Its actual terminal outcome remains in the supported task run history and final
delivery, rather than being predicted here.
