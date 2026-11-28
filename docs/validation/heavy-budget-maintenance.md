# Heavy validation budget maintenance

## Scope and authority

Task #1287, **Double Browser Validation Budget**, authorizes owner-directed gate
maintenance: change the heavy tier's shared execution maximum from 1,020,000 ms
to 2,040,000 ms (34 minutes), and the enclosing GitHub validation job from
30 to 45 minutes. This is a material reliability/timeout-policy change.

The pre-implementation inspection found the existing manifest-driven runners
adequate. Retain them: no new timer, tier, framework or live admission is needed.
The selected full-package Failure Gate identity is
`93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525`;
Regression Guard is
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
The actual pin/dependency availability check succeeded before editing. The
baseline catalog was inspected: schemaVersion 1, empty records. No waiver applies.
Separate verification was not selected.

Under the canonical maintenance exception, no live task identity was allocated,
no tier was bound, and no historical seal, registry record, baseline, report or
task binding was edited. Test provisioning is limited to disposable repositories.

## Requirement-to-delivery map

| Requirement | Delivered change and detecting guard | Disposition |
| --- | --- | --- |
| R1: Heavy validation gets exactly 34 minutes without altering other tiers or workloads | Manifest changes only `test-heavy.timeoutMs`. Workspace preservation case locks the exact new manifest hash and `2040000`; existing package/ignore digests and ordered migration/workspace steps remain asserted. | Delivered; maintenance results below |
| R2: Both entry points honor manifest deadlines, allow longer work, and stop over-budget owned processes honestly | Existing runner code is unchanged. New `unified-gate.test.mjs` task-bound and independent-heavy cases use 1200/2400 ms budgets with a 1500 ms workload: short times out, doubled finishes, hanging work still times out. Task-bound checks assert INCOMPLETE and confirmed cleanup; independent checks assert exit 124, INCOMPLETE, NOT REACHED, dead owned workload and released lock. The amendment fixture checks a stale workload is rejected, same identity is amended, and prior history is retained. | Delivered; maintenance results below |
| R3: Enclosing CI deadline leaves setup/reporting time beyond the heavy workload | Only `validate.timeout-minutes` changes to 45. Existing workflow contract and workspace preservation tests assert 45 minutes and that it exceeds the manifest deadline. The separate result job remains five minutes. | Delivered; repository configuration only |

The new tests live in the existing owning maintenance suite, not a new runtime
workload. Neither runner, resource acquisition, queue semantics, supervisor,
cleanup bounds, step order, browser projects/retries nor individual timeouts
were changed. No application, dependency or release-command change is included.

## Local-to-remote configuration evidence

`.github/workflows/validation.yml` invokes `npm run ci`, whose package alias is
`npm run test-heavy`, routed through the canonical independent runner.
That runner passes the manifest timeout to `serial-lock.mjs`; its execution clock
starts after lock acquisition. The task-bound runner computes remaining time
from the same manifest definition after acquiring its writer resource.

The workflow is configured for pull requests, main pushes, merge groups and
manual dispatch. This is an observed configuration mapping, not proof of remote
activation, remote success or required branch-policy status. No remote workflow
was dispatched or changed through an API. Existing workflow-contract and workspace
checks cover the new portable configuration assertions; gate lifecycle fixtures
remain maintenance-only, not an added ordinary tier step.

## Existing heavy tasks

Changing the timeout changes the heavy definition fingerprint. Existing task
history must remain unchanged. At the next execution, a task reporting
`tier workload changed; use supported amendment` must reassess coverage and use
the supported `npm run gate:amend -- --id <same-id> --spec <candidate.json>
--reason <reason>` route under its authorized scope, then guard the new revision.
Do not manually edit seals, change identities, mass-rebind tasks, or automatically
stop/restart unrelated work. The existing amendment regression case now also
proves successful reconciliation and prior-history preservation.

## Maintenance validation

On the delivered change over base HEAD
`962bdebf55fa80c2ff83e31595189bc68314077f`, the bounded command completed with
exit 0 in 211,783 ms:

```sh
timeout 240s node --test --test-concurrency=1 \
  scripts/__tests__/unified-gate.test.mjs \
  scripts/__tests__/unified-gate-summaries.test.mjs \
  scripts/workspace-skill-sync.test.mjs \
  scripts/__tests__/github-actions-workflow.test.mjs
```

**121 tests passed; zero failed, skipped, cancelled or todo.** Both new deadline
fixtures passed (task-bound: 6,545 ms; independent: 5,714 ms), as did workload
amendment/history preservation, supervision, summary reporting, full-package pin,
workspace preservation and CI workflow contracts.

`node scripts/validate-validation-manifest.mjs` separately exited 0: all four
tiers and package-script parity passed. Comparing parsed manifests against HEAD
confirmed that only the heavy timeout changed; exact workflow comparison confirmed
only the enclosing validation-job deadline changed. `git diff --check` passed.

The repository merge-preservation guard also passed with `status: READY`
(90 tasks, 90 tombstones, 436 objects) under
`timeout 180s npm run -s gate:merge-guard`, exit 0. An earlier 60-second outer
bound expired without a result; that attempt is not counted as a pass.

Delivered manifest SHA-256:
`4dc1ebecf9262b12003889a486073eb82a7dc4ceba0ed27c2a60b73a7411951f`.
Detecting test-file SHA-256 values:

- `scripts/__tests__/unified-gate.test.mjs`:
  `ef3663a28adbe97423611a4cd9af95768db2724428175715b316e360544542e1`
- `scripts/__tests__/github-actions-workflow.test.mjs`:
  `de32feecd3e2dbb29e1cdcd7447d6dd26f124c7db3b924e64df155d7d02ae3e0`
- `scripts/workspace-skill-sync.test.mjs`:
  `0f136295e793f23d8f6b3588ea1652acef6c662c47a03a74613c7d992abe66db`

Maintenance checks **PASS**; this is not an ordinary task-tier PASS. No full
browser-suite success is claimed. Repository policy is delivered; remote
execution/activation remains unobserved. The
previously reproduced collaborator-upload failure is neither repaired nor waived
by allowing more time; upload-rate work remains separate.
