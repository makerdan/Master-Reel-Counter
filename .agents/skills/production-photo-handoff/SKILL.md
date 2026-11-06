---
name: production-photo-handoff
description: >-
  Use when the owner asks to run or repeat Master Reel Counter production photo
  handoff verification: one Mobile Flow background upload, capture metadata,
  protected images in Photos Reel and Reel IDs, persistence, and run-owned cleanup.
  App-specific instructions, not automation or standing production-write authority.
---

# Master Reel Counter production photo handoff

## Invoke and bound the claim

Copyable invocation:

> Run production-photo-handoff for Master Reel Counter.

Read this file and the required [run checklist and result template](references/run-checklist.md)
in full before every invocation. Start a fresh run; never assume a prior run passed.
This verifies one generated, non-sensitive JPEG in one uniquely labeled, run-owned
Session on the exact authorized production origin. The default target is
`https://master-reel-counter-ai.replit.app/`, **not the open development preview**.
Confirm the actual published origin through current supported deployment guidance
and the owner's applicable authorization; a different origin requires coverage by
that authorization. Do not silently follow an app-origin redirect into write work.

The background claim is limited to a **foreground browser document** doing a real
asynchronous upload while visible Mobile Flow controls remain usable. Phone lock,
minimization, OS suspension, page closure and changing Session during transfer are
outside scope. Reload and session reopening occur only after completion.

Definition installation itself makes no live request, uploads nothing, provisions
no account, changes no app behavior and establishes neither runtime discovery nor
a passing live check. The archived “Verify Production Photo Handoff” task (#1081)
is historical scope only: do not edit, resume, replace or complete it, reuse its
local identity/seal/results, or carry its one-time write authorization forward.

## Prepare safely

1. Read current `AGENTS.md`, `replit.md`, canonical Failure Gate Unified and its
   applicable normative references, and adopted Regression Guard requirements.
   Inspect the actual current validation manifest, baseline catalog, runner and
   supported supervised diagnostics. Admit this invocation's scope through the
   supported provisioner/seal/Agent-first guard before edits, workloads or writes.
   Reuse valid current admission/authorization when it actually covers this run;
   never copy a historical tier, UUID, sealed plan or PASS.
2. Establish separately: exact target, **current production-write authorization**
   for this bounded creation and cleanup, supported normal production browser
   authentication, and adequate existing account permissions to create, upload,
   read and permanently remove the run's resources. Reuse valid authorization
   without redundant approval; a short skill invocation is not proof of uncovered
   write permission. Ask only for the missing permission. Do not provision users,
   grant roles or repair access. Missing access blocks live work, not definition use.
3. Confirm a supported guarded route for the intended live observation and any
   timing intervention; local tier validation is a separate operation. Do not invent
   a browser dispatch command or bypass a guard because the local runner lacks one.
   If unavailable, stop affected work and name the smallest prerequisite.
4. Use a fresh isolated phone/touch browser context, normal supported production
   sign-in, and private ephemeral auth state. Never copy development cookies or
   import `tests/fixtures.ts` / `tests/global-setup.ts`: those can provision Clerk
   users and write/reset databases. Never repoint ordinary E2E at production or
   weaken `playwright.release.config.ts` or the anonymous published read-only smoke.
5. Create the checklist's fresh local evidence/resource manifest **before** any
   resource creation. Set finite deadlines, register run-scoped observers before
   submission, and record identifiers immediately as creation responses arrive.
   No screenshots, raw traces, protected bodies, cookies, credentials or signed
   URLs in reports or tracked files. Retain sanitized metadata only.

## Execute the required checklist

Perform preparation, the one-photo upload, pending-transfer interaction, readback,
both view decodes, reload/reopening and cleanup exactly as specified in the
required reference. `tests/mobile-photo-upload.spec.ts`'s handoff case is a
behavioral reference, **not deployed evidence**; do not import or execute its
offline/fixture machinery as this production check.

Keep writes and cleanup on the exact authorized app origin. A signed upload
destination may be used only by the app's normal validated upload flow; never
manually replay it. Do not use a database, privileged storage deletion, server
outage, preseeded photo, fabricated response, second photo or existing-data edit.
If app behavior differs from the reference, report the observed gap; repairs,
migrations, deployments, new automation/configs/workloads, hardware camera tests,
outages, load testing, mirror sync and shared publication are out of scope.

## Close honestly

Attempt bounded cleanup even after intermediate failure, but only for positively
identified run-owned resources. Unknown ownership is a stop condition, not a name
prefix search-and-delete opportunity. Preserve recoverable sanitized identifiers
for partial uploads, uncertain writes and failed cleanup.

Use the result template to report step-level **PASS / FAIL / BLOCKED / INCOMPLETE**
and cleanup status separately. Missing prerequisites are exact blockers, not
inferred production passes. Too-fast transfers without overlap evidence are
INCOMPLETE. Failed cleanup prevents an unqualified overall PASS. A local test pass
does not prove production behavior, skill discovery or deployment identity.
