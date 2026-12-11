---
name: Semantic merge context
description: Why resolving only marked hunks is insufficient after automated structural merging.
---

After an automated structural merge, inspect adjacent module headers and
enclosing scopes, not only the marked conflicts, then compile the combined code.
When a route extraction overlaps newer upstream edits, compare the incoming
changes to the moved handler and carry applicable behavior into the extracted
module; the old-route deletion can otherwise hide those changes.

**Why:** a merge duplicated a file preamble and opening loop outside its conflict
markers, leaving a module import nested inside the loop. Removing all markers
alone would have left invalid source. A later route extraction also needed an
upstream local-test storage guard moved into the extracted registrar.

**How to apply:** preserve both sides' coverage, repair unmarked structural
duplication, use the supported merge continuation, and verify the combined
source rather than treating either pre-merge test result as its execution proof.
For moved handlers, compare merge-base-to-upstream changes before accepting a
whole-handler deletion.
