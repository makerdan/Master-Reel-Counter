---
name: Playwright pending-photo fixtures
description: Keep a seeded offline photo pending without forcing the browser offline.
---

When a browser test needs an offline photo to remain queued while other application requests still use the network, seed the photo record with a fresh in-flight claim. Forcing `navigator.onLine` to `false` also routes entry creation through its offline fallback, so a test that expects an HTTP save request will wait forever or inspect the wrong path.

**Why:** A Receiving Quick Entry regression needed a pending queued photo while still asserting the actual entry POST payload.

**How to apply:** Seed a durable queue record with `inFlight: true` and a current `claimedAt`; keep the page online, and let the real UI submit the unrelated entry request normally.
