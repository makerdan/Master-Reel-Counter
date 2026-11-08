---
name: Provider cancellation telemetry
description: Distinguish caller cancellation from cleanup-triggered aborts in provider outcome records.
---

Provider adapter cleanup should snapshot the caller signal before aborting its
own controller. Use that snapshot, not the internal controller's post-cleanup
state, to classify caller cancellation.

**Why:** Cleanup aborts can make ordinary provider or configuration failures
look like caller cancellations, corrupting usage and fallback-reason telemetry.

**How to apply:** Before cleanup aborts an internal controller, capture the
external request signal state and use that saved value for outcome
classification.
