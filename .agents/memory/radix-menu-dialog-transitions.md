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

An absent overlay is not proof that input locks were released.

**Why:** The reset transition left the body's computed `pointer-events` at `none`
even after both the menu and confirmation overlays had fully disappeared.

**How to apply:** Pair normal pointer navigation with overlay absence and computed
body pointer-state observations; keep focus checks too, since overlapping cleanup
can also take focus away from the newly opened confirmation.
