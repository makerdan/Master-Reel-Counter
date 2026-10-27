---
name: Browser validation concurrency
description: Existing managed validation workflows can overlap a task-bound run despite using separate test ports.
---

Before dispatching task-bound browser validation, inspect actual running managed
validation instances; a configured workflow may already be executing.

**Why:** An independent heavy workflow and a task-bound run overlapped. Separate
ports and temporary databases did not isolate shared saved browser-login files;
one run's teardown invalidated the other's test account. The task-bound route
did not serialize with the independent tier's resource lock.

**How to apply:** Let pre-existing work finish without interrupting unrelated
services. If overlap is discovered after dispatch, gracefully cancel only the
owned task run and preserve its incomplete result before retrying alone. Do not
interpret collision-related authentication failures as production regressions
or a successful retry as proof of pre-existing provenance.
