---
name: Drizzle custom migration prefixes
description: Generate canonical custom migrations after accepting an incoming migration journal.
---

Use the default indexed prefix when regenerating a custom migration against the
accepted incoming journal; inspect the actual generated identity before using it.

**Why:** In the installed Drizzle CLI, `--prefix none` still inserts a leading
underscore before the supplied name and creates an underscore-prefixed snapshot.
That identity violates this project's numeric migration-journal contract. The
default indexed generator produced a valid append without hand-merging metadata.

**How to apply:** Preserve the incoming generated journal, generate custom SQL
after the rebase, and use the generated numeric identity in code/tests. If a
branch-local migration may already have added its columns, preserve that data
and validate the exact combined schema rather than silently trusting column names.
