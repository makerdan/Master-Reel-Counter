---
name: Nested artifact install drift after merges
description: Artifact folders with their own lockfile can keep stale node_modules after a merged dependency bump.
---
After a merged task changes an artifact's own lockfile, for example the Mockup Sandbox lockfile, the installed copies in that artifact can stay at the old version. Dependency-security unit tests then fail on installed-tree assertions.

**Why:** the post-merge setup only reinstalls root dependencies. This was observed when Vite 7.3.7 remained installed after the lockfile moved to 7.3.8.

**How to apply:** before diagnosing dependency-test failures after a merge, compare each artifact's installed versions with its lockfile, for example with `npm ls`. Run a lockfile-exact `npm ci` in that folder, then rerun validation.
