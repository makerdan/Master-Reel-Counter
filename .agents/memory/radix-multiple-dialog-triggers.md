---
name: Radix multiple dialog triggers
description: Focus return when several thumbnails open the same controlled dialog.
---

When several thumbnail controls share a Radix Dialog root, explicitly remember the selected trigger and restore focus to it on close, only while it remains connected.

**Why:** Radix keeps one trigger reference per root; with multiple triggers, default close focus can go to the last mounted thumbnail rather than the one the user opened.

**How to apply:** Preserve the trigger's normal button/ARIA props through custom wrappers, and cover Enter, Escape, Close, and focus return for more than the final thumbnail. Unmount or identity replacement must not focus detached controls.
