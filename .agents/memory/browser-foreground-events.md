---
name: Browser foreground event fixtures
description: Visibility event dispatch must reach the browser query focus observer.
---

Synthetic visibility-change events dispatched on the document must bubble to
window when testing TanStack Query's existing focus revalidation.

**Why:** The installed Query focus manager listens on window; a default synthetic
Event does not bubble, so a document-only event can leave every response approved
and fail to exercise the intended 401 recovery at all.

**How to apply:** Assert the controlled denial actually reached the account-check
boundary before interpreting a foreground recovery test. Distinguish fixture
delivery failures from product regressions.
