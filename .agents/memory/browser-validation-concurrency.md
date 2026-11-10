---
name: Browser validation concurrency
description: Existing managed validation workflows can overlap a task-bound run despite using separate test ports.
---

Immediately before each task-bound browser dispatch, inspect actual running
managed validation instances. Recheck before the full tier even if a focused
diagnostic ran safely; another workflow can start between those runs.

**Why:** An independent heavy workflow and a task-bound run overlapped. Separate
ports and temporary databases did not isolate shared saved browser-login files;
one run's teardown invalidated the other's test account. The task-bound route
did not serialize with the independent tier's resource lock.

**How to apply:** Let pre-existing work finish without interrupting unrelated
services. If overlap is discovered after dispatch, gracefully cancel only the
owned task run and preserve its incomplete result; recover it only after its
cleanup deadline and confirmed quiescence, then retry alone. Do not interpret
collision-related authentication failures as production regressions or a
successful retry as proof of pre-existing provenance.

Use the managed-workflow API for that check; a shell process listing alone
does not establish that managed browser validation is idle.

**Why:** A concurrent managed heavy workflow was visible through its status
API even though the assigned shell's process search showed only its own run.
The complete diagnostic then lost its disposable login and subsequent cases
failed at fixture creation.

**How to apply:** Check managed workflow state immediately before dispatch and
do not treat isolated shell process visibility as a replacement. Preserve
conflicted run evidence and leave unrelated validation running until it ends.
