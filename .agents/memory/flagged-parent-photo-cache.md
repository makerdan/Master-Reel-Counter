---
name: Flagged parent-photo cache isolation
description: The project decision for storing protected mobile Flagged-tab parent images.
---

Keep protected Flagged parent-photo blobs in a dedicated, bounded IndexedDB database rather than adding them to the offline upload queue database.

**Why:** The user selected an isolated cache so protected image reads and eviction do not become coupled to upload-queue schema upgrades or queue lifecycle behavior.

**How to apply:** Preserve identity-and-URL scoping and a separate cleanup lifecycle when extending this cache; do not merge it into the upload queue without an explicit product need.
