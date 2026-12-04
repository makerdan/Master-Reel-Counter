---
name: PostgreSQL lock-wait barriers
description: Avoid cached PostgreSQL activity statistics when coordinating real concurrent database tests.
---

Use live `pg_locks` to count waiters from a connection holding an open blocking
transaction, or explicitly refresh statistics snapshots when using activity views.

**Why:** Polling `pg_stat_activity` from that transaction can keep returning its
first statistics snapshot. Real requests can already be blocked while a test
incorrectly times out waiting to observe them. This produced timing-dependent
barrier failures; live lock observations removed the statistics dependency.

**How to apply:** Scope waiting backend IDs to locks on the isolated fixture
relation, count ungranted locks, and keep finite observation and request deadlines.
Do not infer a missing request or product concurrency failure from cached activity.
