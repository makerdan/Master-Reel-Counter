---
name: npm local-folder overrides stall installs
description: Why file: overrides that point picomatch at vendored forks hang npm planning, and what failed as workarounds.
---

Do not deliver a patched dependency through `overrides` entries that use
`file:vendor/...` in this project. npm 10 and 11 hung while planning the
dependency tree. That happened with the nested overrides, a single top-level
`picomatch` override, and a fresh lock resolution, which crashed. Without those
overrides, planning finished in about 1 second.

Workarounds that failed: packed `.tgz` paths resolve from each consumer's folder
(ENOENT under `node_modules/<consumer>/vendor`), `$name` references to root
`file:` dependencies are rejected ("Unable to resolve reference"), and npm 11
also hangs.

**Why:** the overrides were never applied to the lockfile or `node_modules`, yet
every managed install still exhausted memory or ran into time limits, which hid
the real cause behind an unrelated parser update.

**How to apply:** when an install stalls or runs out of memory, time
`npm install --package-lock-only --ignore-scripts` in a disposable copy and
remove overrides one group at a time before raising memory limits. On Nov 28,
2026, `npm audit` did not report registry picomatch 2.3.2 or 4.0.4.
