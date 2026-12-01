---
name: Gate history read errors
description: Distinguish a buffered Git-output failure from damaged history before attempting repair.
---

A gate message saying `git prerequisite failed` does not establish missing or
corrupted Git objects, buffer exhaustion, or a timeout. Preserve the failed
subprocess's actual status, signal and error code before naming its cause.
For object reads, also inspect the committed object's size.

**Why:** Append-only validation history exceeded a subprocess stdout buffer;
the shell could read the same object successfully, while the gate returned
`ENOBUFS` under a generic Git prerequisite message.

**How to apply:** Compare the exact bounded subprocess result with a direct
read. Preserve the history and request scoped gate maintenance when needed;
do not truncate records, reset the registry, or attempt Git-history repair
solely on that generic message. A later identical source snapshot is useful
evidence, but does not backfill a blocked run's missing finalization.

Large validation registries can also exceed the file-editing tool's size limit
during a merge, even when Git and the registry parser can read them.

**Why:** A ledger conflict was readable but the patch tool rejected the file
above its 16 MiB ceiling; this was a tool limit, not corrupt or disposable state.

**How to apply:** Preserve both Git-stage histories and tombstones. Regenerate
an independent-record union through the existing registry comparison/save
mechanisms, rejecting divergent histories rather than choosing one side.
Never untrack the authoritative ledger as if it were a transient cache.
