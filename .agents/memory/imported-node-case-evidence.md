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

Do not infer body execution from human-readable `test:pass` event lines in a
filtered diagnostic: filtered cases can emit those lines too. Use the structured
case outcome and `executed` flag together.

**Why:** Focused Node diagnostics can print passing event names for skipped
cases while the structured report correctly distinguishes filtered from executed
cases. Reading the tail alone can therefore overstate coverage.

**How to apply:** Report raw executed-case observations separately from the
diagnostic's accepted result, and obtain the required whole-step or tier result.
