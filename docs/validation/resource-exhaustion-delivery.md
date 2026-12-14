# Photo upload resource limits

## Scope and admission

Enforces the existing 10 GiB per-account photo cap over registered photos and
pending upload intents. The direct upload route reserves the validated file
size before writing to object storage; photo registration rechecks the session
owner's quota in its transaction. Photo restoration and both photo-copy paths
also reserve or recheck bytes before creating new persistent photo copies.
`POST /api/uploads/direct` has a per-account rate limit. Shared image-upload
middleware now caps file, field, part and aggregate multipart request sizes for
photo, avatar and logo routes. The existing authentication, image validation,
upload flow and quota value remain in place. No production data or deployment
was changed.

- Admitted identity: `f68a2bdf-3261-4f5e-936c-a21b474fadfc`, revision 1.
- Sealed plan: `.local/tasks/f68a2bdf-3261-4f5e-936c-a21b474fadfc.md`
  (spec `docs/validation/resource-exhaustion.spec.json`).
- Pre-implementation plan guard: ADMITTED.
- Bound tier: `test-standard` (`docs/validation/manifest.json`).
- Regression Guard: normal/material, with explicit recurrence tests.
- Independent verification: not selected.

## Requirement map

| Requirement | Recurrence guard and detecting assertions |
| --- | --- |
| R1 quota across photos and pending intents | `server/__tests__/photo-delete.test.ts` seeds the 10 GiB boundary, races reservations, verifies at most one reservation succeeds, checks over-quota registration rolls back without consuming its intent, and confirms copied sessions reserve all bytes before copying. `server/__tests__/routes.test.ts` verifies a direct upload quota denial occurs before any object-storage request. |
| R2 per-account direct-upload rate limit | `server/__tests__/routes.test.ts` verifies the first 30 uploads succeed, later requests receive 429 before storage reservation or writes, PDF export retains its existing limit, and a second account has an independent allowance. |
| R3 bounded multipart parsing | `server/__tests__/dependency-media-security.test.ts` verifies configured field/part/file/value limits, rejects excess fields, rejects a chunked request over the aggregate byte cap before route work, and accepts a valid image after rejection. |

## Validation

Supported invocation:

```sh
TASK_ID=f68a2bdf-3261-4f5e-936c-a21b474fadfc \
TASK_PLAN_FILE=.local/tasks/f68a2bdf-3261-4f5e-936c-a21b474fadfc.md \
npm run gate:run -- --id f68a2bdf-3261-4f5e-936c-a21b474fadfc --tier test-standard
```

The first bound run, `57bc138b-6910-46cc-9097-a2cd13a0e069`, failed during
typecheck before the remaining steps. The compiler found a copied-photo input
still supplied its original creation timestamp, which the atomic registration
method does not accept. The second bound run, `9a292336-5e87-4c3e-bf0a-b82afe3ea0f9`,
passed typecheck, storage lint and port checks, then found one existing
photo-duplication contract expected the source creation timestamp to be
preserved. Atomic registration now preserves that timestamp for photo copies.
All other unit tests passed in that run.

The final bound run, `e3d519f2-aa27-4afe-9991-a6bcb9228bb5`, returned **PASS**
in 270 seconds. All nine standard-tier steps passed. The unit suite reported
674 passed, 0 failed and 2 skipped. Tested target: HEAD
`8ef348a7eefc48e2ba637c1dc6890c4b24d7a079`, files hash
`52dc73f84759a03c27611b1d5422064db8f437ae324ba994d90b2f468f8a9fee`.
This outcome describes the tested source before this reporting-only update;
the task completion check will validate the final tracked workspace.
