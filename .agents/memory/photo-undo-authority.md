---
name: Photo Undo authority
description: Why old client-held Undo snapshots are not sufficient restore authorization.
---

Preserving photo Undo must not introduce a key-only compatibility exception.
Snapshots captured without server-issued ownership proof should fail closed
rather than be grandfathered.

**Why:** A client-held object key and photo metadata are forgeable; accepting
them to preserve old Undo state would reopen cross-account private-image access.

**How to apply:** When changing photo deletion, restore, or retention, preserve
trusted proof from the authorized operation. Do not treat a known storage key,
claimed uploader, or stale client snapshot as proof of ownership.
