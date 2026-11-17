# Settings reliability delivery handoff

## Scope and admission

This handoff records the assigned Settings reliability repair: stable text
preference drafts and saves, visible settings loading/error recovery, quoted
CSV/TSV import mapping, and retrying failed avatar/logo uploads with the same
file. Existing preference defaults, schemas, authorization, image validation
and upload limits remain unchanged.

Unified task `33acfcd7-4249-412b-88e6-5b2dee4a7f5b`, revision 3, is bound to
`test-heavy` under contract pin
`5ea3dd706f5b8ab94ab7d9a2ce95365ed678d8acccb7f64cc7b78e178bd0323b`.
Regression Guard pin:
`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
The baseline catalog was empty; no failure was ignored or added as a baseline.
The user directed that dependency audit remediation remain outside this task and
be handled separately; the sealed revision 3 restores the original Settings-only
scope. No dependency files were changed. No independent verifier was selected.

## Requirement-to-delivery map

| Requirement | Delivery and recurrence check |
| --- | --- |
| R1: prevent text preferences reverting during saves | `SettingsTab.tsx` keeps local drafts independent of query data and serializes saves per field, following an in-flight save with the newest draft. `tests/settings-reliability.spec.ts` delays each of the aisle prefix, company name and PDF footer saves, types a newer value before resolving the first response, and checks the newest value survives reload. |
| R2: distinguish loading and failed settings reads | Settings-backed controls render only after a successful settings read. Loading and failed-read states are distinct; failure offers Retry without presenting defaults as saved. The browser test delays and fails the first read, checks controls are absent, then retries and verifies loaded values. |
| R3: preserve quoted CSV/TSV field alignment | `SettingsTab.tsx` parses quoted delimiters, escaped quotes and record boundaries before preview/import mapping. The browser test imports CSV with a quoted comma and escaped quote, and TSV with a quoted tab and escaped quote; it checks preview, row error feedback and persisted field alignment. |
| R4: retry avatar and logo uploads using the same file | Failed avatar and logo mutations clear their respective file inputs. The browser test fails the first request for each, reselects the identical fixture, and verifies the second request succeeds. |

## Validation evidence

The supported bound-tier command was:

```sh
TASK_ID=33acfcd7-4249-412b-88e6-5b2dee4a7f5b \
TASK_PLAN_FILE=.local/tasks/33acfcd7-4249-412b-88e6-5b2dee4a7f5b.md \
npm run gate:run -- --id 33acfcd7-4249-412b-88e6-5b2dee4a7f5b --tier test-heavy
```

Full run `2c98e4c4-e3a8-44c6-8dce-3c2349d2904d` against revision 3 ended
**FAIL**, not PASS.
`startup-smoke` and `startup-smoke-boundaries` passed. The next step,
`security-audit` (`npm audit --audit-level=high`), failed on 15 findings
(1 low and 14 high), including `fast-xml-parser` and `picomatch`; all later
steps, including the full browser suite, were not reached. The report repeated
the same audit failure as the initial full run. `package.json` and
`package-lock.json` remain unchanged from the clean task-start HEAD. This is
contextual evidence that the audit findings are outside the Settings diff, not
a test-baseline ignore or a passing full-tier result.

Supported classification record
`899c7d62-e4ec-4b9b-b698-f91bddfb951d` logged that audit finding as
self-classified pre-existing based on the untouched dependency manifests.
The original audit failure remains recorded; no baseline record or waiver was
created.

The full focused browser spec passed all 4 cases against revision 3 in
diagnostic run `fd41b5a5-5f38-45ff-98d8-46d977fa3803` (diagnostic state
**INCOMPLETE**, as required for a filtered workload). Its target fingerprint was
`444140a870925cef812d85c6321ccb930097ef9636c59beb2601a35d38a8d16c`.
The browser runner's required typecheck and Playwright compiler checks passed.
Filtered diagnostic evidence does not replace the failed full `test-heavy`
result. No tier change or skipped audit step was used.

The application workflow restarted and served on port 5000. A visual capture
of `/settings` reached the signed-out landing page because the preview browser
has no saved login; the signed-in Settings UI was not visually inspected.
The authenticated browser tests exercised the required Settings flows.
