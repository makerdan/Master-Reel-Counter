---
name: Completion validation commit boundary
description: How to inspect task commits and choose a pre-task revision after failed completion validation.
---

Platform-managed completion validation may commit task changes and advance `HEAD` before checks finish. A failed result or clean working tree does not mean the task changes are uncommitted, complete, or merged.

**Why:** This happened during an assigned task: a later validation failure exposed a stale assertion after the implementation was already committed, and a baseline check against the post-task `HEAD` could have falsely attributed the failure to the pre-task revision.

**How to apply:** After a failed completion check, inspect `git log`, `git status`, and the diff. Identify the task commit and its parent; use that parent or the recorded starting revision for pre-task comparisons, and do not reapply changes already committed.

Platform completion can also run all registered validation commands as independent workloads, rather than dispatching only the task's sealed Unified tier. A passing admitted tier does not guarantee the platform will mark the task complete.

When completion review attributes unrelated changes to the task after synchronization,
compare the task branch against the synchronized main reference before undoing files.
Preserve upstream changes and report their provenance; revalidate the changed target.

**Why:** Completion synchronized unrelated skill and onboarding revisions from main,
then review considered those changes alongside a test-only task. Reverting them as
task-owned changes would have undone other authorized work.

After completion synchronizes with main, installed dependencies can still reflect
the pre-sync lockfile. Compare actual installed versions with the merged lockfile
before changing source to address an apparent API/type incompatibility.

**Why:** A completion typecheck encountered a Zod-4 option with Zod-3 installed,
even though main already contained the correct Zod-4 dependency repair.

**How to apply:** Synchronize installed dependencies to the merged package files,
preserve portable lockfile URLs, and retry validation before considering source
workarounds or dependency downgrades.

Include separately installed artifacts in that synchronization; matching root
versions do not establish artifact parity.

**Why:** A rebased root installation matched its lockfile while the independent
sandbox retained old Vite, Babel, picomatch and Zod versions, causing six security
guard failures. Synchronizing its own locked install resolved those checks.

**Why:** Package-only work with an admitted fast-tier PASS was still refused completion when the independently launched heavy tier failed its dependency audit.

**How to apply:** Inspect registered completion checks before claiming the only remaining step is administrative. Keep independent results separate from admitted-tier evidence. Do not silently remove checks, switch the bound tier, waive a failure, or expand into dependency changes; report the exact mismatch and obtain authorization for changes outside the task scope.

An automatic completion rebase can also time out while its entity-merge driver processes a very large validation ledger. The managed continuation may stage generated `.merge_file_*` outputs and still fail; do not retry blindly or let those temporary files become part of the task commit.

**Why:** A completion attempt stalled while reconciling the 50 MB unified validation registry. The rebase had no tracked conflict paths, but the continuation staged only merge-driver temporary files and could not advance.

**How to apply:** After this failure, inspect Git state before any retry. Use only the managed continue/abort path; if continuation cannot safely progress, abort it and ask for a separately authorized fix to the ledger merge path.
Completion rebase timeouts can leave generated `.merge_file_*` inputs in the checkout; subsequent platform checkpoints may save them even after the rebase is aborted.

**Why:** Recovery ended a rebase successfully, but leftover large registry snapshots were saved in a separate commit. A later attempt was already aborted by the time recovery resumed.

**How to apply:** Reinspect branch, rebase state, index, and generated files immediately before recovery. Preserve the task commit, remove only confirmed generated artifacts with appropriate authorization, and verify the resulting source diff. Do not assume a successful abort also cleaned temporary files or that a broad rollback is needed.
