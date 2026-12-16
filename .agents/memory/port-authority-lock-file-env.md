---
name: Port Authority lock-file env
description: Callers spawning validation-lock.mjs must pass VALIDATION_LOCK_FILE explicitly so recover-lock.mjs does not treat them as contenders for unrelated locks.
---

Always pass `VALIDATION_LOCK_FILE` explicitly (to the exact canonical path for that resource) when spawning `scripts/validation-lock.mjs`.

**Why:** `scripts/recover-lock.mjs` scans `/proc/<pid>/environ` of running `validation-lock.mjs` processes for `VALIDATION_LOCK_FILE=`. If that variable is unset, `recover-lock.mjs` treats the process as a possible contender for every lock file and exits `BLOCKED`, even when recovering an unrelated resource or isolated test fixture lock.

**How to apply:** Whenever adding or updating a caller that invokes `scripts/validation-lock.mjs` (e.g., tier runners, release verification scripts, or E2E wrappers), default `VALIDATION_LOCK_FILE` to `.local/validation-lock-<resource>.lock` when not already set by the caller.
