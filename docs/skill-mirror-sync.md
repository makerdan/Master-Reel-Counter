# Canonical skill sources and optional metadata diagnostic

Project custom skills are read directly from `.agents/skills/<skill-id>/`,
including required references and existing project pins. Replit-provided system
skills under `.local/skills/` remain usable under platform instructions.
Neither requires a workspace projection, source environment variable or sidecar.
These instructions do not control platform loading or prove future Agent compliance.

## Optional status

```sh
npm run workspace-skill:status -- --skill example-skill
npm run workspace-skill:status -- --skill example-skill --json
```

This read-only diagnostic requires an explicitly configured
`WORKSPACE_SKILLS_SOURCE`. That directory must contain a nonempty opaque
`.workspace-revision` and lowercase slug directories containing `SKILL.md`.
Recursive regular-file inventories use the existing sorted path/NUL/bytes/NUL
SHA-256 encoding. Invalid paths, symlinks, special files and unexpected entries
fail closed for this diagnostic only. No fallback source or stale projection
is used. Skill identifiers are bounded to 128 characters.

It compares the selected source's identity, revision and fingerprint with the
exact `.workspace-skill-metadata.json` sidecar under `WORKSPACE_SKILLS_MIRROR_DIR`
(default `.local/custom_skills`). Mirror roots, ancestors, skill directories and
sidecars must not be symlinked. Metadata is limited to 16 KiB.

| Exit | Outcome | Meaning |
|---:|---|---|
| 0 | `pass` | Exact metadata identity/revision/fingerprint match |
| 1 | `mismatch` | Invalid input, unsafe mirror path, malformed or different sidecar |
| 2 | `unavailable-source` | Source/revision/inventory unavailable or unsafe |
| 3 | `missing-mirror` | Mirror path or platform sidecar absent |

Text and JSON results contain only the validated skill identifier and bounded
outcome. Errors use fixed codes, never input values, private paths, revisions,
fingerprints or skill bodies. Argument syntax errors exit 1. `--json` may appear
before or after `--skill`; exactly one skill is required.

Matching metadata is **not** proof of runtime-body equality, platform consumption,
or effective Agent selection. An absent sidecar leaves parity unknown; fixture
metadata is not platform evidence. No real platform loading has been verified.
This diagnostic is not an application, task-admission, completion or CI parity
gate. The Heavy fixture suite tests the repository contract, not real parity.

## Retirement, ownership and recovery

Repository projection generation, validation, audit and loading operations have
been retired for the known supported consumers assessed by the preceding task.
The helper filename, status command and owning test command remain.
No external consumer is known according to the owner-confirmed assessment;
inaccessible workspaces are not proven unused. A newly identified consumer needs
scope reassessment before restoring any operation.

Existing generated projections, staging, backups, transaction records and
uncertain locks remain untouched. Do not clean them as part of retirement.
Preserve existing ignore rules and never commit private workspace instructions.
Authored canonical skills and `.local` runtime/system packages are not retirement
targets. Never edit runtime copies, reverse-promote them or fabricate sidecars.

Source publication problems belong to the workspace source owner; runtime
provisioning to the platform owner; diagnostic defects to the repository
maintainer. Missing metadata is not permission to repair or publish anything.

See `docs/validation/skill-projection-retirement.md` for disposition, authorization,
coverage reconciliation, actual validation results and source/config-only rollback.
The capability checklist is historical evidence, not current instructions.
