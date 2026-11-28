---
name: Mobile settings race
description: Preserve mobile user edits when asynchronous settings arrive late.
---

Treat asynchronous settings hydration as an action that may arrive after newer user edits. A stale hydration may record resolved settings or complete restoration metadata, but it must not replace the active user selection.

**Why:** Mobile capture allows Receiving and aisle inputs to change before default settings resolve; delayed effects can otherwise reapply defaults after a newer interaction.

**How to apply:** For future asynchronous defaults or context in this flow, increment a reducer-owned edit revision for each relevant user action and ignore stale hydration actions that would overwrite state. Verify by resolving delayed data after the interaction in a browser test.
