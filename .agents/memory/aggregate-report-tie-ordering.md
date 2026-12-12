---
name: Aggregate report tie ordering
description: Keep grouped-result tests independent of unspecified order among equal metric values.
---

When an aggregate query orders grouped rows only by a metric such as request count, tied rows have no guaranteed relative order. For contract tests, normalize the tied groups before exact comparison, or explicitly assert only the ordering that the query defines.

**Why:** An admin analytics test failed because it compared tied feature groups in one assumed sequence even though the query sorted only by request totals. The data and aggregate values were correct; the ordering assertion was not part of the SQL contract.

**How to apply:** Before asserting a grouped response's order, inspect the complete `ORDER BY`. If the sort keys do not uniquely order rows, compare groups independently of tie order unless a product requirement calls for adding a deterministic tie-breaker.
