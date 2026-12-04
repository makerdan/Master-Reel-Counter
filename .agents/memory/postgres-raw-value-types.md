---
name: Raw PostgreSQL value types
description: Why raw PostgreSQL results must be normalized before authorization expiry arithmetic.
---

Do not cast a raw SQL timestamp result to `Date` and assume ORM column mapping
has run. Normalize raw timestamp-without-time-zone values using the same UTC
semantics as the ORM, and fail closed on invalid dates.

**Why:** This application's raw PostgreSQL execution returns timestamp strings,
whereas schema-backed selections map timestamps to `Date`. A type assertion hid
the distinction until real guest-upload integration exercised expiration math.

**How to apply:** Test timestamp types and boundary behavior using the actual
PostgreSQL adapter whenever raw SQL feeds credential or upload-intent expiry.
