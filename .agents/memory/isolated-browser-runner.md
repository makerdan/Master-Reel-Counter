---
name: Isolated browser test runner
description: Use the browser validation wrapper when tests need a disposable database and a port separate from the Replit preview.
---

For local browser tests, use `node scripts/run-browser-tests.mjs` with the Playwright file and filters. The package's direct typechecked Playwright runner can inherit preview port 5000 and fail before tests start; the wrapper allocates a free non-preview port and prepares an isolated database.

**Why:** A direct Playwright invocation collided with the configured preview port, while the isolated runner completed the browser test safely.

**How to apply:** Choose the isolated runner for focused browser validation that must avoid the development database and preview port. Use the direct runner only when its port and data-target behavior are explicitly configured.
