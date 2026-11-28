---
name: Cloud stream cancellation
description: Output-stream destruction alone is not proof of cancelling cloud authentication or pre-header requests.
---

Do not infer cancellation of cloud transport from a destroyed output stream.
A storage SDK may create its request separately and connect the output only
after headers, leaving authentication or pending requests outside that stream's
destruction lifecycle.

**Why:** A bounded report read passed tests using plain Readables, yet the SDK's
real pre-response work could continue after the caller timed out.

**How to apply:** Propagate cancellation through setup and body transfer.
Regression tests must stall a real transport before headers and observe the
server-side disconnect and absence of continued request/retry activity; a
wrapper's destroyed flag alone is insufficient evidence.
