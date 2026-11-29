---
name: Package firewall and clean installs
description: Installed builds can pass while fresh locked installs are blocked by current package security policy.
---

A working installed dependency tree does not establish that a fresh locked install
is still allowed by the current package firewall.

**Why:** Existing root and sandbox builds passed while disposable clean-install
guards failed with an explicit package-policy E403. The installed versions matched
the locks; reinstalling the same blocked version was not a remedy. Bounded test
summaries omitted the underlying package-manager error.

**How to apply:** Inspect the package manager's timestamped diagnostic log when a
clean-install guard fails without a useful assertion message. Distinguish an
external policy rejection from a source regression or installed/locked mismatch.
Never bypass the firewall. Check current safe releases and compatibility, and
obtain scope authorization before changing dependencies in an unrelated task.
