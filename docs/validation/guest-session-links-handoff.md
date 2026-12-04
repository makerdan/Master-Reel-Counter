# Guest session links handoff

## Scope and implementation

This is the existing Master Reel Counter session editor, with distinct durable
guest principals, not approved accounts or owner impersonation. The admitted
specification is `guest-session-links.spec.json`; the local gate revision is 1,
bound only to `test-heavy`. No production deployment is included.

| Requirement | Delivery | Executed coverage |
| --- | --- | --- |
| R1 account-free invitation | `App.tsx`, `guest-session.tsx`, `join.tsx`; public read-only preview, explicit name submission, standalone guest hydration outside Clerk | `server/__tests__/guest-session-cases.ts` preview/no-mutation, concurrent redemption and hashed persistence; `tests/guest-invite.spec.ts` empty-cookie name entry |
| R2 scoped authority/lifecycle | `server/guest-sessions.ts`, `routes.ts`, `storage.ts`, protected object redirect and realtime adapters | Real HTTP foreign-session/account denials, bad-origin/wrong-identity controls, expired/revoked/removed/locked/trashed lifecycle checks; real socket presence/revocation/foreign-room assertions |
| R3 persistence/photos/identity | Separate guest credential and upload-intent bindings, owner/session reservations, transactional photo registration, identity-stamped transport and scoped local undo keys | Durable entry attribution/edit, intent ownership, idempotent registration, forged keys, budget exhaustion and permission reductions between upload/registration; browser photo upload/reload/pin and two-invitation tabs |
| R4 links/compatibility | 24 random bytes encoded base64url; `/j/` copies, legacy `/join/`, safe-return-path recognition and existing responsive page | 32-character and legacy-token assertions, desktop and mobile fresh browser cases; existing account suites remain required |

`server/__tests__/routes.test.ts` imports the guest cases. Playwright's existing
discovery picks up `tests/guest-invite.spec.ts`; no tier or workload expansion
was introduced.

The focused browser run `ef4cd47f-5ca6-4dcc-843e-66d56e7d7fbb`
executed and passed four cases: empty-cookie desktop editing/photos/pins/reload,
mobile editing/photos with a deliberately lost registration reply and durable
queue recovery, legacy links/two-tab identity refusal/exit, and cookie-expiry
recovery. The compiler and disposable release-database setup passed too.
This remains diagnostic-only; it is not the required full-tier PASS. Local
browser coverage is desktop/mobile Chromium; Safari/WebKit is not verified in
this workspace and remains part of the existing CI-only browser project.

## Validation record

Focused observations after corrections: all seven guest HTTP/storage/realtime
cases and the protected-object guard case passed in diagnostic run
`f5fdb940-72f4-464d-a574-57506917ba42`;
the isolated release-schema workload passed all 20 cases, including reconstruction
of the guest schema. These were diagnostic runs, **not** full-tier completion:
earlier files changed while work continued and a filtered imported-case reporter did
not accept entry-file attribution. Neither result is an ignored failure,
pre-existing provenance, or a substitute for the required full tier.

The authoritative final result and exact tested HEAD/files hash are the immutable
`test-heavy` records for admitted identity
`4a388b58-58e7-41e1-ac85-f9d1e804f48b` in
`docs/validation/unified-registry-v2`. Use its latest unfiltered required run,
not any diagnostic retry, to determine PASS/FAIL/BLOCKED/INCOMPLETE.
The completion summary must state that observed outcome and all remaining gaps.

An intermediate full run was deliberately stopped after finding an interrupted
upload cleanup gap. The final implementation retains durable ownership/budget
records once a write starts; a real multipart regression revokes the invitation
during storage and asserts denial, retained charged intent, no photo registration,
and protected serving denial. A cancelled run is INCOMPLETE, never a pass.
The post-fix diagnostic `46baa9b8-ddb0-4809-9be8-bf9257abb83e`
executed all eight guest cases successfully, including that storage interruption
case, foreign-image denials and downgrade-to-viewer behavior. Imported-case
attribution still makes that filtered gate record INCOMPLETE; the actual
assertions passed and only the full required tier can establish completion.

The complete browser run also exposed account-recovery fixtures whose catch-all
API stub returned an array for the new guest-identity endpoint. Client hydration
now validates the complete guest DTO instead of trusting HTTP 200. A new browser
negative control asserts that malformed successful replies cannot mount a guest.
Account-recovery fixtures now explicitly model the endpoint's signed-in-account
precedence response; their approval/rejection/recovery assertions are unchanged.
That full run was stopped for this repair and is not completion evidence.
After that correction, diagnostic `c4711a0c-7f01-404c-8d5b-f74437f083bc`
passed all 12 unchanged account recovery/restriction assertions, and diagnostic
`1d64862d-1eb3-4cbf-a0f6-58e363593d11` passed all five guest browser cases,
including malformed-success denial. Both remain filtered diagnostic evidence,
not substitutes for the subsequent unfiltered required workload.

Required command:

```
TASK_ID=4a388b58-58e7-41e1-ac85-f9d1e804f48b \
TASK_PLAN_FILE=.local/tasks/4a388b58-58e7-41e1-ac85-f9d1e804f48b.md \
npm run gate:run -- --tier test-heavy
```

## Operational limits

See `guest-session-links-migration.md` for additive schema fingerprints, credential
retention and finite upload budgets. Enrollment requires HTTPS (localhost for
development) and the Web Locks API provided by current desktop/mobile browsers;
unsupported coordination fails explicitly rather than risking a tab silently
changing the principal behind pending work.

Guests have no account, team, ownership, session-lifecycle, AI or export authority.
An expired/revoked credential stops drains without deleting identity-scoped pending
work. Leaving guest mode revokes the credential and clears protected UI/cache
state, not inventory. Removing an anonymous guest invalidates that enrollment;
revoke the invitation as well to prevent anyone enrolling anew through the link.

## Final local validation assessment

**PASS under the canonical Single intermittent failure rule**, not a clean
zero-failure exit. The complete required `test-heavy` run
`a9b39842-b2bf-4def-847e-00dbfbc9e58d` finished without interruption:
all 18 non-browser steps passed; the browser workload reported 272 passed,
two existing intentional skips, and exactly one failed case. All five guest
browser cases passed. No required step was omitted.

The tested target was HEAD `661e261c8a7a7cde7f7f3a962ab13ba917fc5b8a`,
files fingerprint
`65ccac9a60469247f33c1abce56a187e69c068aa2f782b6d6752939439c88a73`,
admitted plan revision 1 and the unchanged bound workload. The full run and
both qualifying retries below report that identical target.

The single failure was
`tests/clerk-sign-in-navigation.spec.ts` /
`signed-out Settings entry returns to protected Settings after form sign-in`:
`TimeoutError: page.waitForFunction: Timeout 30000ms exceeded.`
Safe diagnostics recorded a second-factor HTTP 400 and an outstanding
`needs_client_trust` challenge, rather than an established session or an
application redirect failure.

* Exact unique-pattern retry `02d4dbe9-6acd-46c5-beaf-0669806a1710`
  executed **one case, passed**.
* Because this task touched App/auth-routing sources, the complete affected
  file was rerun as `1c6a5bb2-9b84-405e-96d8-f6bcf5251a83`:
  **two cases, both passed**, including the failed case.
* An earlier bare-title exact selector executed zero cases and is not counted
  as passing retry evidence. A separate initial complete-file retry also passed.
* This case had no previous intermittent watch. Its new catalog entry is
  non-ignored, not a claim of pre-existing provenance, and prevents repeated use
  of this exception for the same watch.

`[INTERMITTENT] tests/clerk-sign-in-navigation.spec.ts / signed-out Settings entry returns to protected Settings after form sign-in — failed in the complete run, passed on the executed isolated retry and complete touched-suite rerun.`

The raw full-run record remains **FAIL** and the filtered records remain
diagnostic-only. They are not rewritten as clean command passes; the accepted
local completion assessment follows the explicitly applicable canonical rule.
The remaining successful full-run results stand without another tier rerun.
After these observations, changes were limited to this handoff, the non-ignored
watch, an agent-memory lesson and gate-owned evidence; application code, tests,
dependencies and workload definitions did not change.

Local coverage remains desktop/mobile Chromium. Safari/WebKit is CI-only and
was not verified here. This assessment is distinct from native task acceptance,
merging and deployment; no production deployment or production schema write
was performed.
