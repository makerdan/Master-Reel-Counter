---
name: Playwright wheel readiness
description: Distinguishing image decode and stable pointer targeting before native wheel input.
---

For browser geometry tests, do not assume that a loaded image plus `mouse.move`
establishes a stable wheel-input target. Use locator actionability before sampling
coordinates and verify the intended off-center hit target.

**Why:** A Photos Reel first-wheel assertion failed with scale unchanged while
later focused and repeated-open probes passed. The evidence supported input
readiness instability, not a demonstrated zoom-math defect.

**How to apply:** Preserve real wheel events and exact geometry assertions. Avoid
fixed sleeps, automatic wheel retries, and speculative product changes to hide
a test setup race.
