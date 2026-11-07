# Access-control boundary repairs

## Scope and governing record

Assigned task 1087 covers private-image restoration and invite enrollment into
soft-deleted sessions. Classification: material security/privacy and data-integrity
repair, normal Regression Guard coverage. No new UI, schema, provider, or upload
flow is introduced.

The admitted local plan is
`.local/tasks/99b4f74c-9b45-4883-89ec-c71f9b78ff6d.md`, revision 1, sealed plan
hash `2470c83d2b552140f73e2e209b63fece42a8a6315cb330bf5812d990d630904d`.
Its specification and selected full Unified and Regression Guard contract
identities are retained in `docs/validation/unified-registry.json`.
Agent preflight returned `ADMITTED` before application edits. No amendment or
scope expansion was needed. Independent verification was not selected.

## Implementation and proportionality

Retain the existing upload-intent ownership boundary. Restore consumes the
authenticated user's intent within the transaction that inserts the photo,
entries, and pins. Direct and legacy object-path aliases identify the same
physical file. Failed restores roll back proof consumption; concurrent restores
cannot consume one proof twice.

An authorized `keepFile=1` deletion now retains server-issued ownership proof for
the authenticated deleter in the same transaction as deletion. This is necessary
to preserve existing Undo because registration has already consumed the original
upload intent and the photo row is removed. Ordinary deletion issues no proof.
Existing intent retention and orphan cleanup remain unchanged. Undo data captured
before this change has no retained proof and fails closed.
Restored pins also receive fresh database-generated timestamps rather than
forwarding serialized timestamps from the Undo snapshot; the real HTTP test
exposed that existing incompatibility while verifying the preserved Undo flow.

Invite acceptance locks and rechecks the invite and session before returning
session details or adding a collaborator. A trashed session yields the same
not-found response as a missing session, including for owners and existing
collaborators. Soft deletion and enrollment serialize on the session row. Active
links remain usable after restoration, but no membership is created during trash.

## Regression Guard delivery map

| Requirement | Actual production-bound test | Detecting assertions |
|---|---|---|
| R1: foreign keys cannot be attached and duplicated into accessible copies | `server/__tests__/routes.test.ts`, “restore and invite authorization — production HTTP and PostgreSQL” | Actual registered restore route rejects consumed foreign, foreign-pending, unclaimed and already-registered keys, including legacy aliases and forged owner/session fields; destination photos/entries and victim photo remain unchanged. No attacker photo ID exists to duplicate. |
| R2: existing Undo works only with server ownership proof | Same suite, keep-file Undo, rollback and concurrent-restore cases; `server/__tests__/photo-delete.test.ts`, ordinary/keep-file deletion case | Actual HTTP delete/restore preserves entry and pin linkage; proof belongs to deleter rather than original uploader, is unavailable to another account, is consumed once, rolls back on dependent-data failure, and admits only one concurrent restore. Ordinary deletion creates no proof. |
| R3: trash blocks both disclosure and persistent enrollment | Same HTTP suite, trashed-invite case | New holder, owner and member receive 404 with no session payload; collaborator records and usage counts are unchanged, including after restoration; rejected holder cannot access the restored session. |
| R4: active behavior and concurrent deletion remain correct | Same HTTP suite, active-invite and in-flight soft-deletion cases | Valid joins retain editor role and count only new enrollment; owner/member, inactive, expired and unknown link behavior is preserved. A held soft-deletion transaction demonstrably blocks the join's session lock; after commit join returns 404 without enrollment or usage increment. |

The production-HTTP fixtures use the real router, approval/capability middleware,
storage implementation and PostgreSQL in a disposable schema. Only authenticated
identity/provider lookup is supplied by the existing fixture. The old restore
handler would return 200 and insert a row for the foreign key; the old invite
handler would disclose the trashed session and persist a collaborator. Those
results directly contradict the new assertions, not merely source-text checks.

## Validation evidence

Bound tier: `test-standard`, using `docs/validation/manifest.json` unchanged.
Supported invocation:

```sh
TASK_ID=99b4f74c-9b45-4883-89ec-c71f9b78ff6d \
TASK_PLAN_FILE=.local/tasks/99b4f74c-9b45-4883-89ec-c71f9b78ff6d.md \
npm run gate:run -- --tier test-standard
```

The revision-bound runner records actual target fingerprints, commands, observed
step outcomes, and log paths under this identity in
`docs/validation/unified-registry.json`. Consult its full-tier run record for the
execution outcome; this handoff alone does not assert a successful test run.
The inspected baseline catalog was valid and empty; no baseline is waived.
Signed-in UI verification is not part of this backend-only task.
