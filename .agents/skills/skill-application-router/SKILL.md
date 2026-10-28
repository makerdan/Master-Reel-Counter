---
name: skill-application-router
title: Skill Application Router
description: >-
  Clarify whether a skill request means invocation, definition installation or
  update, project implementation, or read-only audit; select canonical guidance
  and applicable companions when routing is ambiguous. Optional guidance, not a
  project-wide enforcement or independent-review system.
---

# Skill Application Router

Use for ambiguous skill operations or coordination of several named skills.
A clear single-skill request can go directly to that skill. Do not install,
activate or invoke this router merely because custom skills exist.

## 1. Identify the operation and project

Use available authoritative project context; do not ask the user to repeat an
already resolved identity. Clarify only ambiguity that affects the destination,
scope or authorization. Do not assume the most recently opened project is intended.

| Operation | Outcome |
|---|---|
| Invoke | Follow the target for the current task |
| Install/update definition | Add or revise an authorized canonical package |
| Apply | Implement the target's applicable requirements in the project |
| Audit | Inspect and report without implementation changes |

“Fully apply” means applicable implementation, not every optional mode. A report-only
target remains read-only. Installing a definition does not establish implementation,
activation or enforcement. A request to update a definition permits that scoped
revision, not application changes or shared-library publication.

Separate mixed requested outcomes. Ask one focused question only when a meaningful
choice cannot be resolved from the request, project evidence and target guidance.

## 2. Select the actual source

For project-authored custom skills, use the established canonical `.agents`
package and its required references. Never substitute `.local/custom_skills/`,
caches or copied definitions for missing canonical authority.

Platform-provided system skills may legitimately exist only under `.local/skills/`;
read them through the platform's supported instructions. Do not mistake them for
project-authored customizations, edit them, or require a custom workspace projection.

For an authorized new installation, use the supplied authorized specification
and expected canonical destination even when the destination does not yet exist.
For an update, compare the existing package and valid local obligations first.
Do not invent missing requirements. Missing target authority blocks that dependent
application; an audit can still report the precise discovery gap.

Read the current target and all applicable required references before affected
actions. No command catalog, historical digest or router summary replaces it.
Do not add a catalog freshness gate or synchronize runtime mirrors to route work.

## 3. Resolve companions without unnecessary choices

Distinguish required companions from competing alternatives. Use the target's
current companion rules and requested mode; do not ask the user to choose between
complementary skills. Optional or irrelevant companions are not prerequisites.

For genuinely competing alternatives, recommend the best fit and ask only when
the unresolved choice changes scope or consequences. A missing required companion
blocks its dependent obligations, not independent authorized work.

Do not hardcode another skill's workload tiers, admission schema, review protocol,
provider defaults or runtime acceptance rules here. Read them from their current
canonical sources and actual project adoption. Installed files alone do not prove
that their policies are adopted. Respect applicable higher-priority instructions
and governing project requirements; surface real conflicts rather than silently
waiving them or creating a stricter replacement policy.

## 4. Delegate and report

State the operation and target selection briefly, then follow the target's
applicable discovery, authorization, implementation, validation and reporting rules.
For multiple targets, order actual dependencies and reuse equivalent evidence
where allowed. Do not expand a requested mode merely to make a bundle “complete.”

Do not create an independent reviewer or verification task from ordinary
Install/Apply wording. This router contains no reviewer orchestration engine.
If review is explicitly requested or an existing approved obligation requires it,
handle only that scope through actual supported guidance/capabilities. Preserve
existing required obligations unless changed through their authorized route;
do not silently cancel, waive or rewrite their tasks.

No mandatory Remix, original receipt, new approval service, task ledger, publisher
or host adapter is introduced by routing. Actual target/project requirements
still apply. Use only live supported task interfaces when task creation is
authorized; do not fabricate IDs, receipts, dependencies or execution interception.

Report the requested operation, selected source, completed work, actual checks and
remaining gaps. Distinguish definition installed, instruction explicitly selected,
implementation delivered, tests observed and runtime/host behavior established.
A plan is not execution, and a created review task is not a passed review.

## Existing installations and migration

Read [migration boundaries](references/migration-boundaries.md) when replacing
an older router or reconciling its consumers. Assume previous versions or tooling
may exist until inventoried; do not assume a clean installation from one missing path.

Preserve the project's current activation status. A definition update does not
authorize project-wide activation. Explicit instruction selection remains cooperative;
it cannot override platform instructions or guarantee future Agent behavior.
