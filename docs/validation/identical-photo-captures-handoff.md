# Identical photo captures: regression handoff

- Scope: browser regression coverage only; no product or validation workload changes.
- Admitted plan: `c060de8b-b8ef-44cf-9a5a-ba048c48e283`, revision 1,
  plan hash `f94fbeeddfd5c8eb25cece86f444682adad9c114cca33a8698f71c60551599ba`.
- Unified contract: `93b7acdb815b3a486751ee9999db60e0b50204982ba2ebcee0af24f793b9f525`.
- Regression Guard contract: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Classification: self-satisfying pure test work for unchanged behavior.
- Pre-implementation guard: ADMITTED, revision 1. No amendment.
- Approach: retain existing observation helpers without changing their distinct-byte
  assumptions; correlate identical captures by committed queue IDs and upload paths.
- Assigned tier: `test-heavy`, `browser-tests` in `docs/validation/manifest.json`;
  `TASK_ID=c060de8b-b8ef-44cf-9a5a-ba048c48e283 TASK_PLAN_FILE=.local/tasks/c060de8b-b8ef-44cf-9a5a-ba048c48e283.md npm run gate:run -- --tier test-heavy`.
- Separate verification: not selected.

| Requirement | Planned and delivered assertion | Evidence / disposition |
| --- | --- | --- |
| R1: identical deliberate captures remain separate | `tests/mobile-photo-upload.spec.ts`, “keeps two deliberate identical offline captures separate through registration”: same generated file selected twice offline, equal encoded digests and filenames, two queue IDs and keys, unchanged keys in committed writes, one successful upload and real registration per persisted path, two distinct API rows matching responses, empty queue | Corrected case passed in diagnostic `0657b769-cf40-4ca9-8fa6-aa9100f11cef` (one executed case, no failures). Full-tier acceptance is recorded separately in the admitted identity's terminal bound-run events. |

Initial full run `8f004c0a-6eda-42b8-9ab9-396a03c92181` failed solely on the
new case's mistaken expectation that saved rows retain source filenames:
234 browser cases passed, 2 skipped, 1 failed. Real uploads, distinct registration
keys, distinct photo IDs and queue cleanup already succeeded. Storage intentionally
generates session/photo filenames; the corrected case checks equal source filenames
on queued records and registration requests, and matches saved rows by key/path/ID.
No product defect was found or repaired. Diagnostic success is not a full-tier PASS.
The authoritative full-tier outcome, tested target fingerprint and local evidence
path are retained by the gate under
`docs/validation/unified-registry-v2/tasks/c0/c060de8b-b8ef-44cf-9a5a-ba048c48e283/`.
Use the latest terminal bound-tier run, not the diagnostic, for acceptance.
This handoff was finalized before that run to avoid changing its tested target.

The case does not group uploads by digest: doing so would conflate the two
deliberate captures. Busy replies are allowed, but extra successful uploads,
extra registrations, changed keys, missing rows and uncleared records fail.
