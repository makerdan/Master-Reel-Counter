# Final usable Admin access handoff

## Context

- Assignment: 978; local identity `d0ab865a-1004-4fb8-8482-3943040c16b0`,
  sealed revision 1, plan hash
  `c145cb378f2922281b9bdb297af496ab60b544ead31500c26f3304bbec1428d7`.
- Regression Guard full contract:
  `1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`.
- Normal/material authorization, data-integrity and concurrency repair.
  Existing task authorization covers this scope; no amendment. Separate
  read-only verification: not selected.
- Preflight: `gate:new` sealed revision 1; `gate:guard --tier test-standard`
  returned ADMITTED before implementation. Empty readable baseline catalog.
- Proportionality: retain existing storage/routes and PostgreSQL transactions;
  one shared transaction advisory lock serializes access reductions without
  new schema, provider, promotion flow or synchronization service.
- Usable means persisted `role = Admin`, approved and not rejected. This
  protects application admission, not external provider account availability.
  The diagnostic `canRemoveAdmin` is not a write authorization token.
- Fixtures are disposable PostgreSQL schemas; no real accounts are mutated.

## Requirement map

| Label | Expected outcome | Planned guard | Delivery / evidence | Disposition |
|---|---|---|---|---|
| R1 | Inactive Admin roles cannot justify removing the last usable Admin; denial makes no writes | `server/__tests__/routes.test.ts` isolated storage and mounted HTTP cases | `final-Admin R1 storage counts usable access and denial preserves the whole row` creates approved, pending, rejected and approved-but-rejected Admins, reduces one of two usable Admins, then asserts both storage denials, full-row equality (including capabilities/timestamps) and exactly one usable Admin. The R1 HTTP case asserts self-target 400s, missing-target 404s, normal User reductions and no events on denial. | Delivered; bound tier PASS |
| R2 | Overlapping rejection and approval removal retain a usable Admin; loser conflicts unchanged | Controlled real HTTP requests with PostgreSQL lock-wait observation in the same test file | Four `final-Admin R2 overlapping HTTP` cases cover PATCH/PATCH, DELETE/DELETE, PATCH/DELETE and DELETE/PATCH. Both actors pass persisted auth before an advisory barrier releases them in observed waiter order. Assert 200/409, exact conflict messages, unchanged losing target, only the successful operation's event, and exactly one persisted usable Admin. | Delivered; bound tier PASS |

## Validation

Bound `test-standard`, unchanged `docs/validation/manifest.json`, 300000 ms:

```sh
TASK_ID=d0ab865a-1004-4fb8-8482-3943040c16b0 \
TASK_PLAN_FILE=.local/tasks/d0ab865a-1004-4fb8-8482-3943040c16b0.md \
npm run gate:run -- --tier test-standard
```

**PASS** — full bound run `a7b43a3e-2594-4f54-9d3f-d71669a46ca4`,
2026-11-13, 122117 ms. All eight steps passed; no omitted steps.
The unit step reported 370 passed, zero failed, one pre-existing conditional
skip. The standard tier's Vite recovery-only case is also conditionally skipped
by its unchanged workload; no new guard is conditional or skipped.

- Tested source base: `f22abae637e95f218f3e16e76684c6d05cad13fe` plus task diff.
- Before/after target fingerprint:
  `ee32ca67181357f825191517cba2fafdb897975dafb77562b58d7bccc2ee1f5f`.
- Workload hash:
  `78b73575d338b3a1d7b39a33d624d29bbb3c763bb3161366731a5fcb10fe9675`.
- Gate-owned evidence: run ledger and
  `.local/failure-gate-unified/runs/a7b43a3e-2594-4f54-9d3f-d71669a46ca4.jsonl`.
- Tested source SHA-256:
  - storage: `a02a78e37740a514cebf7d140287837a7fa55663e50871c676839aec3bab1057`
  - auth routes: `0517ff652c9bafef66c79ca98a72c6488a3a7f60d26bfd0ffeb2e26ec5aa1fea`
  - route tests: `a75ff6b871dc19db0c44418ee2442fd2a65a2a55206e203c666064632ddfc9ab`

This post-run evidence-only handoff update does not change tested application
or test bytes. Detection assessment: the old role-only count incorrectly permits
the R1 reduction with inactive Admins; the old independent writes cannot satisfy
the R2 database serialization barrier and resulting 200/409 invariant.

The development application restarted on port 5000; the public landing-page
screenshot rendered, with the expected unauthenticated 401 and Clerk development
warning. No signed-in browser UI was verified; actual mounted route requests
and persisted PostgreSQL state supply the backend evidence.

No current-scope gap remains. Two separate, unadmitted test-only follow-ups
(1180 and 1181) cover lock-timeout recovery and failing-write rollback/lock
release. They do not defer the required R1/R2 guards. No real accounts,
production data, migrations, role-promotion features or provider changes.
