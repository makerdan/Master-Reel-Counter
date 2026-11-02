---
name: Playwright toast exact matching
description: Avoid strict locator ambiguity when assertions target rendered toast text.
---

When asserting on toast titles or descriptions, match the exact visible text. The same message may also appear inside the app's accessible live-announcement region, causing a broad text locator to resolve to multiple elements.

**Why:** Browser validation surfaced duplicate matches for both the interruption and completion toast, even though the user-visible toast was present.

**How to apply:** Use exact text matching for toast assertions, or target the toast container when asserting multiple related fields.
