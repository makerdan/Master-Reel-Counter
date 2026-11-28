---
name: Gate recovery after a lost step supervisor
description: How to judge cleanup when a gate step supervisor was killed before writing its cleanup record
---

Inherited environment markers do not prove workload containment: registered tests launch children with `env: {}` and detached sessions. For same-boot recovery with a missing cleanup record, only a start-time over-approximation (no live same-user process started after the lost supervisor, excluding the recovering process's ancestors) is sound; it fails closed when editor/infra processes are newer.

**Why:** a marker-based check was rejected in completion review because a sanitized-env survivor would be missed.

**How to apply:** run long tiers in background shells so the 5-minute synchronous command limit cannot SIGKILL the supervisor in the first place; prefer that over recovery.
