---
name: Shared route-test request quotas
description: Separate Express fixture apps can consume one module-wide rate-limit quota.
---

Fresh authenticated fixture apps do not necessarily isolate IP-based request
quotas. Content-focused report tests should use the existing development-test
request exemption when they are not testing rate limiting.

**Why:** Adding report requests exhausted a shared quota and broke an otherwise
unrelated later upload-content test. Running only report cases hid the interaction.

**How to apply:** Preserve production limits and dedicated limiter tests. Check
the full registered backend workload after adding many mounted-route requests;
do not classify a passing isolated retry as pre-existing failure evidence.
