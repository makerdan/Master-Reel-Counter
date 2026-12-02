---
name: Radix menu-to-dialog transitions
description: Why immediately opening a dialog from a modal dropdown can leave pointer input blocked after cancellation.
---

Open a modal launched from a Radix dropdown only after the dropdown releases
its own modal and focus locks. The close-autofocus lifecycle provides that
handoff; clear pending actions when the owning component unmounts.

**Why:** Immediate menu-to-dialog opening caused a cancelled export dialog to
leave the page unclickable. Playwright observed a closed overlay intercepting
clicks, followed by the HTML element intercepting them indefinitely. Opening
after menu cleanup allowed cancel–reopen and fresh download to succeed.

**How to apply:** Use a pending action consumed by the menu's close-autofocus
callback for menu-launched dialogs. Do not reset global body styles, force
browser clicks, or rely on arbitrary sleeps to hide an overlapping-lock defect.
