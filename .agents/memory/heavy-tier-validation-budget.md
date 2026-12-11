---
name: Heavy-tier validation budget
description: Budgeting a serialized browser-heavy validation tier when runtime work is slow.
---

A heavy tier's whole-run cap must cover its setup checks and serialized browser suite. The outer CI job must remain longer than the tier so setup and reporting have headroom. Do not change shared validation budgets without owner approval.

**Why:** A full heavy run exceeded its whole-tier budget while browser work and remote object-storage operations were still running. The CI job has a separate outer limit, so raising only the tier can leave the full run unreachable from CI.

**How to apply:** Before a full run, compare recent elapsed evidence with both the tier cap and CI timeout. For an approved change, update the tier limit, outer CI headroom, registered contract assertions, and sealed task plan together. Filtered diagnostics do not count as full-tier success.
