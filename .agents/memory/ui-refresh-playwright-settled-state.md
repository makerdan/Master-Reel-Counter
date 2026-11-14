---
name: UI refresh browser-test settling
description: Keep consecutive refresh assertions separate from in-flight query timing.
---

When a browser test triggers another refresh immediately after observing a request start, first wait for the refresh control to become enabled again. A request count increase shows dispatch, not completion.

**Why:** Consecutive test actions overlapped the prior React Query refetch, making later keyboard-refresh assertions appear to fail even though the single-flight guard was working.

**How to apply:** In tests that trigger multiple page refreshes, await the loading state to settle before starting the next gesture, click, or keyboard action.
