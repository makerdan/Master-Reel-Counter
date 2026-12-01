# Live same-account photo upload tabs

## Context

- Scope: additional browser regression coverage only; no product, claim, retry,
  authentication, limit, deployment or validation-workload changes.
- Admission: local identity `89f3667e-a6c9-42e4-a74f-aace75f56fec`, revision 1,
  sealed specification hash
  `1f795f1994158019843f19a12c04992ccc3ffb0b461bc03e95481dd379acd06b`.
  Pre-implementation `gate:guard -- --tier test-heavy` returned ADMITTED.
- Unified contract: `93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525`.
  Regression Guard contract:
  `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: pure test work, self-satisfying. No separate verifier selected.
- Architecture decision: retain the existing queue, claim API and browser upload
  trace helper. One context with two live pages models shared account storage;
  replacement pages and independent collaborator contexts do not model this risk.

## Requirement map

| Label | Expected outcome | Delivered case and assertions | Evidence / disposition |
| --- | --- | --- | --- |
| R1 | A live tab's fresh claim prevents a second same-account tab from submitting the same capture | `tests/mobile-photo-upload.spec.ts` — `two live same-account tabs respect an active photo claim`: enqueue one real capture offline, block only the first actual upload, read its committed claim, open a second live page in the same context, await recovery and an atomic competing claim, require denial with unchanged fresh metadata and no additional upload or registration | Implemented; execution outcome belongs to the revision-bound gate run records |
| R2 | Releasing the owner produces exactly one durable photo and clears shared storage | Same case: release the request to the real server; use the existing trace to correlate bytes, registration key, persisted object path and deletion after registration; require one upload, one registration, one API photo, and zero queue records in both pages | Implemented; trace attachments retain identity-safe chronology |

The barrier is released in `finally` even on assertion failure. The competing
claim/recovery operations finish before the owner is released; no timing-only
sleep, expired claim, altered retry policy or synthetic successful response is used.
Removing active-claim preservation would make the second claim succeed or change
its timestamp, failing R1 before release. Allowing duplicate side effects would
fail request counts and trace/API assertions even if server idempotency hid them.

## Required validation

The unchanged `docs/validation/manifest.json` binds `test-heavy`, including
`browser-tests`, with its existing 2,040,000 ms budget:

```sh
TASK_ID=89f3667e-a6c9-42e4-a74f-aace75f56fec \
TASK_PLAN_FILE=.local/tasks/89f3667e-a6c9-42e4-a74f-aace75f56fec.md \
npm run gate:run -- --tier test-heavy
```

The supported gate records the tested target and observed result. A filtered
browser diagnostic is not a full-tier PASS. No baseline exceptions were admitted;
the baseline catalog was successfully inspected and contained no records.
