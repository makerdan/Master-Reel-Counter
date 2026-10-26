---
name: Authentication adapter test boundaries
description: Why deterministic server SDK coverage and real-provider browser coverage are kept separate.
---

Keep core server authentication regression tests deterministic, while retaining
real-provider admission assertions in browser coverage.

**Why:** A workspace development tenant can support disposable users even when
the ordinary CI server-test environment intentionally has only placeholder
credentials. Making the server guard depend on privileged tenant operations
would break portability or encourage silently skipping the important assertion.
Mocking the authentication adapter itself would miss SDK contract mismatches.

**How to apply:** Exercise the actual SDK verification and application adapters
with cryptographically signed disposable fixtures and a controlled issuer-key
boundary. Pair that with the existing real-provider browser fixture when the
requirement includes genuine signed-in admission. Report these two observations
separately; deterministic SDK success alone is not live-provider evidence.
