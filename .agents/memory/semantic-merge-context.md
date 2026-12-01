---
name: Semantic merge context
description: Why resolving only marked hunks is insufficient after automated structural merging.
---

After an automated structural merge, inspect adjacent module headers and
enclosing scopes, not only the marked conflicts, then compile the combined code.

**Why:** a merge duplicated a file preamble and opening loop outside its conflict
markers, leaving a module import nested inside the loop. Removing all markers
alone would have left invalid source.

**How to apply:** preserve both sides' coverage, repair unmarked structural
duplication, use the supported merge continuation, and verify the combined
source rather than treating either pre-merge test result as its execution proof.
