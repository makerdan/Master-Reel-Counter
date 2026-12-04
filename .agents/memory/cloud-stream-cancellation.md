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
Upload probes also showed that Google auth's token exchange can use a separate
transporter that does not inherit the main client's cancellation settings, and
the storage SDK can replace a body's request signal after accepting options.

**How to apply:** Propagate cancellation through setup and body transfer.
Regression tests must stall a real transport before headers and observe the
server-side disconnect and absence of continued request/retry activity; a
wrapper's destroyed flag alone is insufficient evidence.
Cover subject-token retrieval, token exchange, upload-session setup and active
body transfer separately; a passing phase does not establish the next one.
