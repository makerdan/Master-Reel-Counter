---
name: Port inventory versus cleanup
description: The project's port helper is destructive even though skill guidance describes it as read-only inventory.
---

Treat `scripts/free-ports.mjs PORT...` as a cleanup command, not passive port discovery. Its current implementation terminates the owning process tree for an occupied port; the port-authority skill's read-only description is stale.

**Why:** Executable behavior and guidance diverged, so a diagnostic port check can stop a managed development service.

**How to apply:** Use passive socket/process inspection to discover listeners. Before any actual cleanup, inspect the current implementation and confirm that disruption is within scope. If a managed workflow is stopped accidentally, restore it through its configured lifecycle.
