---
name: Legacy column expansion
description: Preserve incompatible legacy data without exposing it through runtime models.
---

Retained legacy fields belong only in the migration schema, not runtime ORM tables.

**Why:** Default ORM selects and returning clauses flow directly into several API
responses; mapping a preserved sensitive legacy field makes accidental exposure
possible even when no UI explicitly uses it. A legacy boolean unique constraint
can also block new user rows despite adding a correct separate identity field.

**How to apply:** Keep shared column builders consistent across physical and
runtime definitions, check all raw-SQL consumers, and verify both privacy and
constraint behavior in PostgreSQL when expanding incompatible columns.
