---
name: Reel IDs dropdown browser fixtures
description: Avoid mistaking preview-driven scroll dismissal for autocomplete ordering failures.
---

Select a draft row and let its crop-preview layout and smooth scrolling settle
before typing assertions against its floating catalog dropdown.

**Why:** Row selection can scroll after typing starts and intentionally dismiss
the dropdown. Increasing viewport height alone did not eliminate that race in
browser coverage.

**How to apply:** Wait for the preview to appear, then use a bounded stable-layout
observation before exercising typing. Keep the existing dismiss-on-scroll behavior;
do not suppress scroll events or change the product to make fixtures pass.
