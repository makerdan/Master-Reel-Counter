---
name: Nested package installer scope
description: The managed installer exposes root package updates but rejects prefix flags as package tokens.
---

The documented managed Node installer accepts package names/versions, not npm
flags. A nested-prefix flag supplied among package names is rejected before
installation. Its current documented interface has no working-directory option.

**Why:** A root dependency update succeeded, but the same interface could not
synchronize the separately installed sandbox dependency tree.

**How to apply:** Use a documented scoped installer if one becomes available;
otherwise request the matching nested npm command from the user. Do not invent
tool parameters, insert flags into package tokens, or convert the repository to
a workspace solely to overcome an installer capability limit.
