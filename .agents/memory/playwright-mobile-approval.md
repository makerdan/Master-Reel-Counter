---
name: Mobile browser approval fixtures
description: Distinguishes mobile Playwright test-account admission failures from application UI regressions.
---

When a touch-enabled Playwright project receives `403 pending_approval` while creating its API fixture session, the browser test has not reached the UI under test. Do not diagnose that as a mobile UI failure; establish a valid approved fixture identity or use an equivalent browser-level gesture test while the fixture is blocked.

**Why:** The touch-enabled project returned this response before navigation, while the desktop project could exercise the same feature after its approved session was available.

**How to apply:** If a mobile browser test fails before `page.goto` or before the feature renders, inspect test identity approval and fixture setup first. Keep product assertions separate from blocked authorization setup.
