# Canonical Skill Sources

Stable package identity: skill-mirror-sync.

This is an optional, deliberately narrower replacement for Skill Mirror Sync,
not a requirement to install a new system in every project. Projects already
selecting their canonical sources may need no change.

When adopting this replacement, install the complete package under
.agents/skills/skill-mirror-sync/, compare existing obligations and update actual
project/router selection instructions. Do not edit runtime-managed .local skills,
publish to a workspace library implicitly or claim platform loading is overridden.

Read references/optional-pipeline.md only for an actual adopted distribution
pipeline. Its controls remain applicable to retained consumers. Missing workspace
source metadata does not block unrelated ordinary canonical skill use.

Package text check:
node --test .agents/skills/skill-mirror-sync/tests/policy.test.mjs

Run through actual applicable authorization. These tests read instruction files;
they do not access workspace sources, invoke refreshes, remove state or prove
platform behavior. No independent reviewer is required by this package.

Selected contract fingerprint: 8d4e967240f040797b112a5c26b791c49f5d651a5cbdaceea45a9f9d56fc147c
Encoding: sort identityFiles; concatenate relative path, NUL, lowercase file
SHA-256 and LF; SHA-256 the resulting UTF-8 bytes. The manifest describes content,
not permission, Agent adoption or a required new registry.

For existing repository sync tooling, use the separate retirement guide: trace
current consumers first; retire only unconsumed code and references under actual
authorization. Preserve historical results, private generated state, locks and
protective ignore rules. Definition replacement alone does not retire consumers.
