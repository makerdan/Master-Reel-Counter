---
name: skill-mirror-sync
title: Canonical Skill Sources
description: >-
  Resolve conflicting or uncertain canonical skill sources, reconcile project
  source-selection instructions, or assess an existing workspace projection
  pipeline for retention or retirement. Not a prerequisite for ordinary skill use.
---

# Canonical Skill Sources

The stable identity remains `skill-mirror-sync` so existing references can be
reconciled without creating a second competing skill. The default job is source
selection, not synchronization. Do not add this skill to every project merely
because the project uses custom skills.

## Choose the relevant case

| Case | Action |
|---|---|
| Project-authored customization under `.agents/skills/` | Read its actual canonical package and project selection instructions |
| Replit-provided system skill available only under `.local/skills/` | Use the platform-provided skill under current platform instructions; no custom projection requirement |
| Existing workspace-managed projection with an actual consumer | Read [the optional pipeline contract](references/optional-pipeline.md) before touching that pipeline |
| No authoritative custom source, or unresolved conflicting definitions | Report the affected source-selection gap; do not promote a runtime copy |

An unset `WORKSPACE_SKILLS_SOURCE` does not block project-authored skills or
platform-provided system skills. Its absence matters only to a pipeline that
actually depends on it. Do not create a workspace source, revision file,
projection, mirror metadata sidecar or synchronization service to enable ordinary
canonical skill use.

## Resolve canonical project guidance

1. Identify the requested skill and actual project instruction surface, usually
   `replit.md` or a verified equivalent. Locate the canonical customization under
   `.agents/skills/<skill-id>/`; use an explicitly established alternative canonical
   `.agents` layout when the project actually has one, not a guessed fallback.
2. Read the definition and required supporting files. Inspect any revision/pin
   requirements already adopted by the project. Do not invent a manifest requirement
   merely to install or use an authorized exact-source definition.
3. Compare competing current instructions and valid local obligations. Prefer the
   established canonical custom source, never a copied runtime custom definition.
   A newer timestamp or a matching filename alone does not establish authority.
   Report an unresolved consequential conflict before the affected action.
4. For an authorized installation/update, merge explicit source-selection guidance
   into the actual instruction surface; preserve unrelated instructions. Updating
   project guidance does not override higher-priority rules or live tool schemas.
   It cannot guarantee that the platform stops loading its own skill.
5. Distinguish package installed, source explicitly selected, source actually read
   in this session and behavior observed. File equality or a text test does not
   prove future Agent compliance, host enforcement or cross-project propagation.

No independent reviewer, original receipt, separate approval service, universal
audit command or synchronization gate is introduced by this skill. Existing
governing authorization and validation requirements still apply.

## Runtime copies and privacy

Do not edit, delete, replace or reverse-promote `.local/custom_skills/` runtime
copies. Do not edit platform-managed `.local/skills/` definitions. Neither is a
destination for installing a project-authored customization.

Do not fabricate platform metadata or treat a locally written sidecar as platform
evidence. Do not print secret values or copy private workspace instructions into
tracked files. A real workspace distribution pipeline has separate ownership;
project source-selection instructions do not provision it.

## Evaluate existing synchronization tooling

Before recommending retention or retirement, trace actual imports, CLI entries,
routers, generated instructions, tests and CI/validation callers. Fixture-only
coverage proves tested repository behavior, not that the platform consumes a
projection or provides its required metadata.

- Retain the optional pipeline when a real consumer and supported authority make
  it necessary. Missing inputs leave that dependent operation unavailable, not
  passing. Preserve its safety controls; do not bypass it with an old projection.
- If no active consumer remains, propose a scoped retirement of repository-owned
  tooling and stale instructions. An unavailable status result alone is not proof
  that removal is safe. Unknown consumers mean defer removal, not speculate.
- Do not turn an optional mirror diagnostic into an application, task-admission,
  completion or CI gate. Do not silently remove an existing gate; reconcile its
  actual ownership and authorization first.

## Retirement boundary

Authorized retirement removes or archives only identified repository-owned code,
commands, obsolete tests and current references. Preserve historical task records
and handoffs, authored skills, unrelated checks, existing state and ignore rules
that prevent private generated content from becoming tracked.

Never automatically clean projections, staging directories, backups, transaction
records, locks or runtime mirrors. Any later cleanup requires a separate,
ownership-safe decision under the actual pipeline contract. Do not remove a live
or uncertain lock, reset task identities or rewrite historical validation results.

Report what was retained/retired, observed evidence, unresolved consumers and the
safe source/config rollback path. This skill supplies no refresh daemon, publisher,
platform override or native task interception.
