---
name: Explicit rebase during Git synchronization
description: A Git sync action can replay already-merged history despite safe local pull defaults.
---

The workspace reflog has shown a sync action executing `pull --quiet --no-edit --rebase origin main` after a non-destructive merge already incorporated origin/main.

**Why:** Explicit rebasing replayed old documentation commits and produced conflicts even though the remote tip was already an ancestor of local HEAD. A later abort restored the intact local branch.

**How to apply:** Inspect current status and reflog before resolving a reported conflict. Do not assume an error means a rebase is still active. Prefer an explicit `git pull --ff-only` for the already-reconciled history; local pull defaults cannot override a caller's explicit `--rebase`. Diagnose push permissions separately.

Platform merge-resolution callbacks track a platform reconciliation, not every
manual Git merge in the workspace.

**Why:** A normal Main-snapshot merge had a real Git conflict, but the platform
continuation callback reported that no reconciliation was active.

**How to apply:** Distinguish the two operations. Use the platform callback for a
platform-managed reconciliation. For a normal Git merge with no active platform
reconciliation, preserve both sides, resolve conflicts, and finish the normal
merge; do not invent a platform reconciliation or start a rebase.

In a task checkout, first inspect the platform-supplied local Main snapshot before
trying to fetch it again over SSH.

**Why:** A supplied `main-repl/main` local branch contained the requested Main
updates even though a direct SSH fetch prompted for credentials unavailable to
the task worker.

**How to apply:** Verify the supplied snapshot's reflog, relevant changes and
relationship to the task branch. Merge that known snapshot without discarding
task commits; do not claim it is newer than the supplied snapshot or request
credentials merely to repeat an already-completed platform fetch.
