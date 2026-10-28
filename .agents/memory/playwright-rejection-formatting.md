---
name: Playwright rejection formatting
description: Stable assertions for intentionally caught Playwright readiness failures.
---

Match a stable method name or strip terminal control characters before matching
an entire Playwright assertion expression in an intentionally caught rejection.

**Why:** Playwright can insert ANSI styling inside the displayed
`expect(locator).toBeVisible` expression. A regex that looks identical in the
rendered failure report can still fail against the raw message.

**How to apply:** In negative browser readiness tests, assert the intended
failure stage using stable text, together with concrete DOM and interaction
assertions. Do not weaken the actual readiness or no-click contract.
