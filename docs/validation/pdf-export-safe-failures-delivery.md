# Safe PDF export failure delivery

## Scope and admission

- Native task: 1324, Give users a safe reason when PDF export fails.
- Local plan: `9cd445a4-3489-487a-a4a5-aa699c886656`, sealed revision 1.
- Bound tier: `test-heavy`, from `docs/validation/manifest.json`.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: material API/error-path and privacy-boundary change.
- The supported provisioner and guard admitted the plan before implementation.
- No export quality, image processing, report layout, storage-read, concurrency,
  production-data or deployment changes were made.

## Requirement-to-delivery map

| Requirement | Delivered boundary | Detecting coverage |
|---|---|---|
| R1: Do not expose internal exception text through progress/download failures; keep known photo failures actionable. | Jobs retain a safe failure object, generated from an allowlisted code and an optional validated positive integer photo ID. Unknown exceptions get generic copy. Neither API response uses exception messages. Direct-export generation errors use the same safe mapping. | `server/__tests__/routes.test.ts`, “PDF job progress and download responses expose only allowlisted failure details”: injects a private-path/credential-like sentinel, checks both responses against exact safe objects, and asserts the sentinel is absent. `server/__tests__/pdf-photo-cases.ts` keeps real missing/corrupt/stalled photo failures actionable through direct, progress and download responses, while preserving stream cleanup assertions. |
| R2: Session and Dashboard show only approved known/generic failure text and retry with fresh jobs. | Both clients ignore server-supplied message text and reconstruct copy from the shared allowlist. Retry starts new jobs. | `tests/export.spec.ts` and `tests/dashboard-actions.spec.ts`: Full Quality failures receive sentinel-bearing messages with unknown and known codes; tests assert generic or photo-specific approved copy, no sentinel in the body, three distinct Full job starts, and eventual successful download. |

## Validation results

The complete bound workload ran on the implementation with target fingerprint
`82a53573cc466836b34a58f1c2f17b9a54c1f1f6bcc7c2cc5fda6d4cc801378c`.
Its recorded source was pre-task commit `b2a889c1` plus task changes. Those changes
were subsequently checkpointed as `fad6fc72`.

- Full run: `ad4f9270-b2f4-4983-8959-91ecdb4aeb0d`, revision 1.
- Result: **FAIL**, not a full-tier PASS.
- Every non-browser step passed, including unit tests and typecheck.
- Browser step: **235 passed, 1 failed, 2 skipped**. Both new PDF UI cases passed.
  Chromium and mobile Chromium ran; WebKit was not part of this local run.
- Failing case: `tests/mobile-photo-upload.spec.ts:316`, “records controlled
  429 timing and retained photo identity @mobile-image-orientation”.
- Exact full-run failure: line 370 expected at least two upload attempts within
  20 seconds; only one occurred.
- Supported isolated diagnostic:
  `1827843f-7bea-45c6-8569-cce293aa72c3` selected and executed this same case,
  which also failed. This diagnostic is not a replacement for the bound tier.

### Classification of the unrelated upload failure

**SELF-CLASSIFIED PRE-EXISTING**, based on inspected source and untouched diff,
not on a passing retry:

1. The task changed neither that test nor upload backoff, queue consumers,
   dependencies or browser configuration.
2. The test sends `Retry-After: 120`, yet requires another attempt within
   20 seconds and asserts the delay is under 120 seconds.
3. At the pre-task source, upload backoff already honored the advertised
   120-second delay plus nonnegative jitter, and both queue consumers persisted
   that wait before retrying.
4. PDF failure handling does not participate in this intercepted upload path.

Classification record: `931633f9-f199-4538-8e43-0b49881907e1`. The record explicitly
does not convert failed validation into PASS. The baseline catalog remained
unchanged and empty. Upload cooldown repair is outside this task's scope.

Earlier attempts exposed a new-test matcher type error and old PDF response
contract assertions; these were corrected and passed in the final full run.
No earlier failed attempts were erased or treated as pre-existing.

## Runtime check and limitations

The existing application workflow was restarted after the code changes and
reported ready on port 5000. An unauthenticated preview screenshot rendered the
landing page without a crash. The screenshot cannot verify protected exports;
the authenticated browser cases above supply that coverage. No separate
independent review was selected outside the normal task-completion process.

## Synchronization before completion

Completion synchronized these changes with newer main-project exports. Conflict
resolution retained Exploded PDF routing and filenames, preserved both the
Exploded Dashboard test and safe-failure test, and applied the safe failure
contract to both Standard and Full photo-failure assertions. Retry actions retain
the selected export layout. The run above describes the pre-synchronization
target; it does not establish a passing result for the synchronized target.
The normal completion validation is responsible for that target.

The first synchronized completion check rejected an unmigrated Exploded job
error assignment and a dialog-origin retry mismatch. Both were corrected:
Exploded jobs use the same safe mapping, and dialog retries reopen the quality
picker while retaining layout and starting fresh jobs. The API sentinel case
now exercises both Standard and Exploded job progress/download failures.

Post-correction bound-tier diagnostics:

- `23ae30b0-74b1-4392-ac3b-6ab11a28c12d`: the backend sentinel case
  executed and passed (one pass, no failed cases), but the diagnostic collector
  returned `EVIDENCE_UNAVAILABLE`; the recorded run is **INCOMPLETE**.
- `9018d2b6-cfdd-4228-b3e2-0f1ac117217b`: both session safe-failure and
  Exploded PDF browser cases executed and passed.
- `bc9b933b-c007-4cf3-9d90-c49a3459e7cf`: four Dashboard/session browser
  cases executed and passed, covering safe failures, Exploded PDF, and both
  interrupted-export retries.

Browser diagnostics compiled the synchronized TypeScript before running.
These targeted observations recheck the affected behavior; they do not replace
the complete bound workload or convert its earlier FAIL into PASS.
