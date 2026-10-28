# Optional existing workspace pipeline

Read only when an actual adopted distribution pipeline depends on workspace
source → generated project projection → platform-owned runtime mirror. This
reference is not a reason to install such a pipeline or a gate on ordinary
project-authored or system skill use.

## Retained safety contract

For the previously adopted `WORKSPACE_SKILLS_SOURCE` pipeline:

- Resolve only the explicitly authorized source; require its nonempty opaque
  `.workspace-revision`. Missing/unreadable/invalid authority blocks dependent
  loading, not unrelated project-authored skills. No invented source or fallback
  to an old projection.
- Keep generated projections under `.agents/skills/.workspace-projections/`,
  separate from authored skills. Preserve other established pipeline contracts
  rather than silently substituting this layout into them.
- Discover deterministic immediate skill directories and recursive regular files.
  Reject invalid slugs, symlinks, special/unexpected entries and ambiguous paths.
  Validate the actual manifest format, sorted paths, complete file sets and
  SHA-256 path-and-byte fingerprints using that pipeline's defined encoding.
  Reject missing/extra files, malformed manifests, revision/content mismatches
  and mid-copy changes. Timestamps, MD5 and body-only comparison are insufficient.
- Refresh only through the supported serialized, ownership-aware helper. Preserve
  live or uncertain locks. Recovery must establish abandonment under the actual
  contract and be atomic/race-safe; never improvise cleanup based on age alone.
- Clean only helper-owned, correctly identified transaction artifacts under that
  contract. Build and validate complete staging; recheck source identity/revision
  and content stability before installation. Use guarded renames with backup and
  rollback, then final validation immediately before loading. Never delete-and-copy,
  merge partial staging or load a stale projection to make an invocation succeed.
- Keep interrupted recovery and final cleanup within the supported transaction
  implementation. Retirement is not permission to invoke destructive recovery.

## Read-only status, when the command is actually installed

```sh
pnpm workspace-skill:status -- --skill <skill-id>
```

For the inspected Workbench implementation: exit 0 means source and platform-sidecar
metadata match; 1 means mismatch/invalid input; 2 means source/revision unavailable;
3 means missing mirror sidecar. Status compares metadata, not actual Agent loading
or the runtime body's bytes. Matching metadata does not establish effective behavior.

Never create the sidecar, print private source paths/contents or credentials, or
alter source/projection/runtime state merely to pass this diagnostic. If authoritative
platform metadata is unavailable, parity is unknown; a fixture cannot supply it.
Workspace publication/source problems belong to that authority's owner, runtime
mirror provisioning to the platform owner, and repository helper defects to the
repository maintainer. Report bounded outcomes without inventing an integration.

## Retain or retire

An existing consumer may need these controls even when the current environment
cannot validate parity. Inspect consumers and governing instructions before changing
them. Supported retirement can remove obsolete code and registrations after actual
authorization; it cannot erase state/history or weaken a still-active pipeline.
Preserve historical implementations and their governing records as history, not
active competing definitions.
