# Photo registration authority handoff

## Scope and admission

Assigned scope: protect photo registration against stale permission snapshots.
Material authorization, data-integrity and concurrency repair; normal Regression
Guard. No production data, live object storage, PDF, scanning, upload protocol,
quota or deployment changes. Retain the existing database/session-row coordination;
no additional synchronization service is needed.

Preflight inspected current routes/storage, the baseline catalog and tier manifest,
canonical Unified and Regression Guard packages and project pins. The supported
history-preservation check returned READY (122 identities/tombstones, 1175 objects).
No prior admission for this scope was found in the accessible local claim index;
the supplied draft remained unadmitted until provisioning.

- Admission: `65c67601-a7ca-4664-bb7a-ceb54401b71f`, revision 1.
- Plan hash: `2b0d4fd67f371e8f11bd39bba0c8673580c1568fefc158c91a513cf753159a5e`.
- Unified package: `adf23227add37a8fe513f7907baacfbe63cc9c5cf1eb1bed1b6aaa27401657b5`.
- Regression Guard package: `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Supported provisioner generated and sealed the identity using the stable claim
  in `photo-registration-authority-spec.json`. Pre-implementation `gate:guard`
  returned ADMITTED under `test-standard`.
- No post-Start scope/tier amendment. No ignored or owned baseline; the existing
  mobile settings intermittent watch is not an ignored failure.
- Separate read-only verification: not selected.

The sealed plan/specification and validation evidence are retained in the tracked
Unified registry. The local restored plan is not a source deliverable.

## Requirement-to-delivery map

| Label | Planned risk / expected outcome | Actual guard and assertions | Disposition |
| --- | --- | --- | --- |
| R1 | A registration must lose if removal, downgrade, lock or trash wins the session row; reverse ordering may commit once | `server/__tests__/photo-delete.test.ts`: `current-authority photo registration serializes with access reductions`, eight named `${reduction}: ${winner} wins at the real session-row boundary` subcases. A real PostgreSQL barrier queues both operations in each order and observes fixture-scoped lock waiters. Each asserts the reduction committed, then either zero photo rows and byte-for-byte unchanged intent rows, or one photo with correct uploader/path and consumed intent. A post-reduction retry also denies and leaves the committed photo unchanged. | Delivered; observed execution belongs to the bound run record below. |
| R2 | Preserve authorized identical retries, independent uploads, ownership and locked-owner bypass | Same suite: `authorized retries, independent callbacks and owner lock bypass preserve ownership`. Concurrent identical registrations return one ID; cross-uploader registration-key reuse, key substitution and foreign-intent claims reject without consuming either independent intent. A separate editor callback succeeds independently; locked owner registration succeeds with correct attribution. `a collaborator owner label does not grant the actual owner's lock bypass` asserts denial, no photo and unchanged intent even for a membership labelled owner. Trashed owner retries deny. The object-storage boundary throws if contacted; generated identifiers never access live bytes. Existing intent/Undo tests now explicitly give actors edit membership so they continue testing intent ownership rather than failing an earlier unrelated access check. | Delivered; no new cleanup path. Existing pending-intent cleanup retains responsibility for unclaimed bytes. |
| R3 | Route snapshots cannot authorize late callbacks; safe errors retain their existing meaning | `server/__tests__/routes.test.ts`: `stale photo-registration HTTP denial contracts preserve pending uploads`. Two independent HTTP callbacks per reduction are held after real route access/body checks and resume only after the real reduction commits. Both return exact 404 `Session not found` for removal/trash, 403 add-photo permission for downgrade, or 403 `This session is locked`. Queries assert unchanged pending intents and retained foreign photo, with no new photo metadata. | Delivered; storage and HTTP assertions complement one another. |

## Implementation contract

`atomicCreatePhoto` locks the session row first, then reads current membership.
Missing/trashed sessions and absent membership fail closed. Current owner/editor
authority is required; the actual session owner bypasses the lock, but not trash.
All checks precede insertion, intent consumption and idempotent return. Removal
and role updates already use that row; session UPDATEs acquire conflicting row
locks without a second coordination mechanism.

An existing registration key returns a photo only for its original uploader and
canonical physical object key. Errors do not delete bytes, insert metadata or
consume an upload intent. The route maps the typed denial to existing safe
404/403 messages; unexpected errors retain generic handling.

## Validation and evidence

Bound workload: `docs/validation/manifest.json`, `test-standard`, unchanged.

```sh
TASK_ID=65c67601-a7ca-4664-bb7a-ceb54401b71f \
TASK_PLAN_FILE=.local/tasks/65c67601-a7ca-4664-bb7a-ceb54401b71f.md \
npm run gate:run -- --tier test-standard
```

This handoff is finalized before dispatch so documentation edits do not change the
validated target. Actual run outcomes, target fingerprint, workload hash, exit/
timeout/cleanup state and per-step results are append-only run events under
`docs/validation/unified-registry-v2/tasks/65/65c67601-a7ca-4664-bb7a-ceb54401b71f/`.
Use those records (and `gate:history` run summaries) for observed results, not this
command as proof of success. Diagnostic runs, if needed, remain INCOMPLETE and
cannot substitute for the complete bound workload.

The initial full bound run `19355f11-38c2-457f-a99a-30b632d1d486` passed every
step with cleanup confirmed (unit suite: 490 passed, two skipped
cases, zero failures). That target preceded the explicit actual-owner lock-bypass
case and the fixture switch to the real soft-delete lifecycle method. Its PASS
is historical evidence only; the subsequent full bound run is required for the
final delivery. Both sets of run records remain preserved.

Tests use disposable local schemas. They do not reproduce production traffic,
prove host restart/restore acceptance, or verify signed-in browser UI. This
backend-only repair changes no UI; no separate browser tier or review is selected.
