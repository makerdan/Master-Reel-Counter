# Mobile Flow input size delivery

## Scope and admission

Execution is in the assigned task checkout, for the existing application, not
the Mockup Sandbox. Current implementation, approved scope and Unified Light
are compatible: retain scoped CSS, autosizing suppression and existing rotation
coverage; no new abstractions or infrastructure.

The stable claim `mobile-flow-input-values-55px` was admitted through `gate:new`
as `37c7402c-bae7-4a56-8ce7-8a54670c3327`, revision 1, plan SHA-256
`2af7c4e5750c533158ae0bc74390bfb8fd6fc0cd7553b5ba0ecc90d0532c3ec4`.
Explicit `gate:guard -- --tier test-heavy` returned ADMITTED before source edits.
Unified contract: `5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
Regression Guard: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
Classification is excluded, cosmetic, material false. The inspected baseline
catalog is schemaVersion 1 with no records. No ignored failures are declared.

## Requirement-to-delivery map

| Requirement | Planned coverage | Actual source delivery | Result / limits |
| --- | --- | --- | --- |
| R1: Both input values stay 55px through portrait, landscape and restored portrait, preserving entered values and all surrounding presentation and behavior | Existing `Mobile Flow input text size remains stable across rotation` case in `tests/mobile-layout.spec.ts` | Scoped CSS and both input classes change only 60px to 55px. Existing case expects 55px for both values in portrait and landscape; restored metrics equal original portrait metrics, including values, 72px heights and surrounding label/camera font sizes. 22px labels and autosizing suppression remain untouched. | Bound-run records below are authoritative for execution results. No physical-device verification is claimed. |

## Bound validation evidence

```sh
TASK_ID=37c7402c-bae7-4a56-8ce7-8a54670c3327 \
TASK_PLAN_FILE=.local/tasks/37c7402c-bae7-4a56-8ce7-8a54670c3327.md \
npm run gate:run -- --tier test-heavy
```

The bound workload is `docs/validation/manifest.json` test-heavy, including
browser-tests through `scripts/run-browser-tests.mjs`, bounded to 1020000ms.
Actual outcome, step results, tested target fingerprint and admitted revision
are retained in this identity's run records in
`docs/validation/unified-registry-v2/`; this handoff is finalized before dispatch
and does not predeclare PASS. Browser project availability and any unexecuted
coverage must be reported from the observed run, not inferred from source.

Separate read-only verification: not selected. No deployment is included.
Existing mobile coverage tasks cover adjacent next steps; no overlapping or
speculative follow-up is proposed.

## Observed results

- Full bound run `409bd050-9ee8-4823-b67a-5cc198e12a04`: **FAIL**.
  Startup smoke, startup boundaries, security audit, schema check and release
  schema contract passed. `workspace-skill-contract` failed at
  `scripts/workspace-skill-sync.test.mjs:250`, case
  `all unrelated scripts, validation order/budgets and private-state ignore bytes are preserved`.
  Its package-scripts hash expected
  `8623eaaf2e0e200d9413d2ad07518a512b4f7697166725809304f054f81d3f1d`
  but received
  `e6e6ae4d60296699603b21931824012c4984a9c737cb9730ee1c0cc78d66eecb`.
  All subsequent full-tier steps were not reached.
- Supported isolated retry `748a195e-1cf2-4198-852a-77997ea0842a` reproduced
  that same failure. The task diff does not touch this test or package.json;
  current package.json bytes match HEAD. No baseline waiver or full-tier PASS
  is claimed, and the unrelated assertion is not changed within this scope.
- Supported browser diagnostic `e8c32258-b189-4d8d-b346-7bdf17d7aeaf`
  executed the requested rotation case on **mobile-chromium: 1 passed**.
  It verifies 55px in portrait and landscape, unchanged entered values and
  equality of restored portrait metrics. The diagnostic's recorded state is
  INCOMPLETE by design: a filtered result cannot satisfy full-tier completion.
- Browser diagnostics also perform the wrapper's TypeScript prerequisite.
  No mobile-webkit or physical-device execution is claimed. The standalone
  preview screenshot shows the public landing page, not the signed-in UI;
  the authenticated rotation evidence comes from the browser diagnostic.
- `git diff --check` passed. The application workflow starts on port 5000.
  Source target for all runs above: HEAD
  `eada7fec694e696e35abd7e8ee494b9042f66062`, filesHash
  `b4af8258ea91f4190eaa5a834dd75481005753968e5f9df48c77607dcf5558fd`.
  This results section was added afterward; application and test bytes remain
  the tested bytes.

At revision 1, implementation was delivered, but task completion remained unresolved because
the required full workload failed. Next action requires scoped authorization
to reconcile the unrelated preservation assertion and rerun the bound workload;
no gate repair, tier switch or administrative closure is implied.

## Owner-authorized preservation-check reconciliation

The owner selected **Repair check and rerun**. Before editing the failing check,
the supported amendment retained the same identity and test-heavy binding at
revision 2, plan SHA-256
`44da47480ac581d2e1a14b6854de0a801c6a491ec551bac63f0228e36bfa7c64`.
Explicit gate:guard returned ADMITTED for revision 2.
The existing 55px source changes were reassessed and remain within the unchanged
original outcome; earlier results are retained as revision-1 evidence, not
retroactively attributed to revision 2.

R2: reconcile the exact package-script preservation expectation, retaining every
manifest, ignore-file, priority, timeout and command assertion. Inspection of the
previously merged package change established that `gate:migrate-storage` is the
only added script; deleting it from a read-only in-memory comparison reproduces
the exact original script object and expected hash. The repair updates only the
test's expected hash and its explanatory comment, not package scripts, commands,
tier definitions, runner behavior or admission controls.

Classification is non-material mixed cosmetic and test-only work, excluded as
internal; no new material recurrence or separate reviewer is introduced.
The same existing preservation case supplies the R2 assertion.
The revision-2 full run will use the unchanged command above. Its actual final
outcome, target and step observations are authoritative in the identity's run
records; this section does not predeclare a successful rerun.
