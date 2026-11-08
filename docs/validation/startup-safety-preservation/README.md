# Inactive startup-safety reference

This directory preserves unfinished work. **Do not apply or execute the patch.**
Nothing here is imported by startup, smoke, browser validation, package scripts
or application code. The verifier is an explicitly invoked, read-only archival
check, not a registered workload or automatic application hook.

## Provenance

- `manifest.json` records the original checkpoint, tree, parent, original full
  patch fingerprint, individual runtime source blobs and preserved file hashes.
- `runtime-changes.patch` contains only the twelve active source/config/test
  changes from that checkpoint. It is not an installation package.
- `original-plan.md` and `original-handoff.md` retain the original scope, seal,
  requirement map and unfinished work without rewriting their historical claims.
- `evidence/` retains the original diagnostic files byte-for-byte. Available
  originals remain in the local run archive; no local locks or bulk task archive
  were copied. Common credential-pattern checks found no matches.
- The authoritative registry retains original admission and diagnostic records.
  Amendment revision 2 and any owner-directed closure append history; they do not
  change revision 1 or convert its failures into successful results.

Source checkpoint: `cb2c9dd86d17589fc278eb898278e19046b0e99c`.
Original plan seal: `707ae2da8ea3821946bed7a9cb0d32802d48fde2fd32365e60142fd86c00b26c`.
Preservation plan seal: `557d6fe93a692da0cc706ba058c9854ea204138f8b5d03f74c1baf99d57b9cb8`.
The same local identity and test-heavy binding are retained.

## Read-only preservation checks

Run only when authorized for preservation:

```sh
node docs/validation/startup-safety-preservation/verify-preservation.mjs
npm run gate:merge-guard
```

The verifier checks hashes, reconstructs the text patch entirely in memory,
checks no active contribution relative to current main, rejects active archive
references, validates both registry prefixes and retains the original failed
diagnostics. It never applies the patch, modifies Git's index, invokes a runtime
fixture, starts a server, connects to a database or reads environment secrets.
Its PASS means **preservation checks passed**, not test-heavy, lifecycle
acceptance, migration completion or runtime activation. Historical Git objects
must remain available for these checks; missing history fails explicitly.

## Final technical disposition

Implementation partially staged, now archived and inactive.
Unit diagnostic **332 passed and 1 failed**.
Positive lifecycle acceptance unavailable; runtime activation not established.
The observed production denial is a safety outcome, not a passing crash/restart
test. No denial, startup, heavy or acceptance test was rerun for preservation.

Owner-approved administrative closeout records `owner_direction` and
`INCOMPLETE`, not `PASS`. Native completion concerns this preservation-only
delivery. It does not cancel the native task or authorize activating the patch.

The original requirement map in `../startup-safety-handoff.md` remains the
retrievable record of unresolved work. Future implementation requires new
explicit authority and supported admission; closed local identities cannot be
silently reopened or reused. Do not automatically create a replacement task.
