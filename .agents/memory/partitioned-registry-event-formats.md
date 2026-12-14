---
name: Partitioned registry event formats
description: Preserve compatibility with inline historical events inside the partitioned task registry.
---

Partitioned v2 histories can contain both content-addressed events with `objectRefs` and older inline events retained from earlier registry history. Long inline run histories repeat prior run evidence, so deep comparisons across every prefix can become expensive.

**Why:** The storage migration preserves historical event content instead of rewriting old records into the newer encoding.

**How to apply:** When changing v2 status, merge, or registry inspection, support both encodings. Use digest/reference comparisons only after validating each event's digest and referenced objects, and keep any operation-scoped caches bounded and scoped to the registry root.
