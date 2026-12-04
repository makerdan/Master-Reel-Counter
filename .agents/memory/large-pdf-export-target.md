---
name: Large PDF export target
description: User-selected maximum size for the Full Quality PDF export design.
---

**20 GB per PDF is a MAXIMUM ONLY.** The user clarified, “each pdf might only
be 200 MB or so.” Keep each report at its natural size: no padding or upfront
20 GB allocation or per-job storage reservation. This is a requested ceiling,
not a claim of implemented or verified support.

**Why:** The user wants Full Quality reports to remain exportable even when
the resulting PDF is very large.

**How to apply:** Use 20 GB only as the upper bound for generation, storage and
downloads; account for actual output and bounded incremental write allowance,
not a full-ceiling reservation. Do not silently substitute a smaller maximum.

The user approved the approach of streaming to private cloud storage, using a
large-file-compatible PDF writer, supervising generation as a background job,
and starting native downloads without a whole-file browser Blob. Preserve
memory and concurrency protections separately from the output-size ceiling.

**Why:** The user approved this approach after being told that simply raising
the in-memory ceiling is unsafe and does not fix the writer's large-file limit.

**How to apply:** Treat this as design authorization, not proof of delivery.
Hosting changes and deployment still require separate approval.
