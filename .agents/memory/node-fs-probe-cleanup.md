---
name: Node filesystem probe cleanup
description: Filesystem instrumentation can intercept Node's own recursive cleanup.
---

When instrumenting filesystem access in Node test probes, do not reject every
directory-listing call merely because its path belongs to a fixture registry.
Recursive `rmSync` cleanup can call the patched public `readdirSync` too.

**Why:** An overbroad read guard rejected parent-snapshot cleanup after the
registry's streamed reader had already behaved correctly. It falsely reported
cleanup as unbounded registry reading.

**How to apply:** Instrument the actual data boundary (for example, recursive
Git stdout destination or task-history reads), or explicitly separate validation
from cleanup before asserting listing restrictions.
