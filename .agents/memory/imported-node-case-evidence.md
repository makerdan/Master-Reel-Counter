---
name: Imported Node case evidence
description: Guarded file selection can reject successful cases registered by imported modules.
---

For tests registered from an imported case module, use the supported whole unit
step or bound tier for validation evidence if a guarded entry-file selection
reports `EVIDENCE_UNAVAILABLE`. Preserve the raw diagnostic observations; do not
interpret the diagnostic as PASS or bypass admission.

**Why:** Node reports the declaring case-module filename even when execution
starts through a registered entry file. The guarded reporter can execute the
selected cases successfully yet reject their evidence as foreign-file data.
This is distinct from an incomplete Node event stream or skipped test body.

**How to apply:** Inspect the structured report's `complete`, `file`, `outcome`
and `executed` fields before diagnosing test failures. A module filename outside
the literal registered-file selection explains this limitation; full-tier
evidence remains required.
