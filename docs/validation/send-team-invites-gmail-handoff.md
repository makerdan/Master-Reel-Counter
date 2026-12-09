# Send Team Invites via Gmail — Delivery Handoff

## Context

- Assigned task: 1446; the original task plan remains in `.local/tasks/task-1446.md`.
- Guard revision: current Regression Guard package pin in `docs/validation/regression-guard-pin.json` (`1e19c766f4eb453d7a123df93a10ea43925dc520a10f6fa078b9143d1d2bf4a3`).
- Classification: material existing-flow, authorization, privacy, reliability, and data-integrity change. The task's verification step required owner, validation, header-safety, rate-limit, delivery-cleanup, and Email-tab coverage.
- The task predates the current Unified plan format. Its identity and original plan were preserved; no new local ID, tier binding, or seal was created. Separate read-only verification was not selected.
- The Gmail integration is ready and the app uses its server-side connector. No live email was sent during verification.

## Requirement map

| Label | Recurrence / expected outcome | Planned guard | Actual delivery and evidence | Gaps / disposition |
|---|---|---|---|---|
| R1 | A non-owner, invalid recipient, or repeated request must not send an email or create an active invite. | Route tests for owner authorization, address validation, and rate limits. | `server/__tests__/invite-email.test.ts`: non-owner is rejected; CRLF-injected address is rejected; the sixth owner request receives 429. | Delivered. |
| R2 | A confirmed Gmail failure must not leave a usable invite link or appear as a sent activity. | Mock sender fails after link creation; assert revocation and no sent activity. | `server/__tests__/invite-email.test.ts`: failed send returns 502, marks the link inactive, and records no activity. Successful send asserts seven-day expiry, join URL, and activity. | Delivered. A provider timeout can be ambiguous if Gmail accepted the message but its reply was lost; see the proposed follow-up. |
| R3 | Session names and addresses must not inject MIME headers; both text and HTML alternatives must carry the join link safely. | MIME test with CRLF, HTML markup, and an injected recipient header. | `server/__tests__/invite-email.test.ts`: subject is RFC 2047 encoded/folded, recipient injection is rejected, and HTML content is escaped. | Delivered. |
| R4 | Sending from the Email tab must keep the owner in the app, show success or a descriptive error, clear the address only on success, and refresh visible links. | Browser tests for the success and failure UI states. | `tests/team-dialog-mobile.spec.ts`: mocked email POST stays on the session page, success clears the field, list refetch shows the new link, and validation/Gmail failures preserve the address and show their messages. | Delivered. |
| R5 | Live Gmail delivery must use the connected account without exposing provider errors or credentials. | Mocked sender at the route boundary; inspect connector contract and status handling. | `server/lib/inviteEmail.ts` sends MIME through the `google-mail` connector and maps provider errors to safe messages. No live email was sent. | App-to-Gmail delivery remains unverified against a real recipient; sending one was not appropriate without an address and explicit in-app action. |

## Validation evidence

- `npm run typecheck` — passed, including client, server, test, and Playwright TypeScript projects.
- `node --import tsx/esm --test server/__tests__/invite-email.test.ts` — 6 tests passed.
- `node scripts/run-typechecked-playwright.mjs --isolated-database --config playwright.config.ts tests/team-dialog-mobile.spec.ts --grep "Email tab"` — 2 browser tests passed on Chromium.
- `git diff --check` — passed.
- The `Start application` workflow restarted and served on port 5000. Its current startup log has no new application errors.
