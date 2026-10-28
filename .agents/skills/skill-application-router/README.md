# Optional Skill Application Router

Stable identity: skill-application-router. Install the complete package under
.agents/skills/skill-application-router/ only within authorized scope. main/ in
the ZIP is a wrapper, not the canonical skill name.

This is a deliberate policy revision: narrower metadata, four operation boundaries
including definition updates, canonical custom sources with a system-skill exception,
companions versus alternatives, and delegation instead of duplicated target policy.
The former reviewer engine and command catalog are not active parts of this package.
Preserve old snapshots and supported paths for existing authorized obligations.

Read references/migration-boundaries.md before replacing older versions. Installation
does not activate the router or suppress platform guidance. No automatic independent
reviewer, Remix, catalog gate or workspace-sync dependency.

Policy text check:
node --test .agents/skills/skill-application-router/tests/policy.test.mjs

Selected contract fingerprint: bd8513c3b168b5cc6eafc0c7fc904028702cb43a74a8d4700204e84e70c096ce
Encoding: sorted relative identity paths, each followed by NUL, lowercase file
SHA-256 and LF; SHA-256 the UTF-8 concatenation. This is content metadata, not
authorization, activation, Agent adoption or a new mandatory registry.

Ten policy tests passed during package authoring. No project migration or live
platform routing test occurred. Use the accompanying 20-project migration kit.
