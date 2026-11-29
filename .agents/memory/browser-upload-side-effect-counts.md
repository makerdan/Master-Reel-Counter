---
name: Browser upload side-effect counts
description: Distinguish successful byte uploads and durable registrations from authentication-related HTTP requests.
---

When testing retry idempotency through the real authentication path, count
successful upload responses and assert persisted registration identity, rather
than equating raw browser request events with completed storage writes.

**Why:** Real authenticated browser journeys emitted extra upload request events
while still producing exactly the intended successful uploads and durable photos.
Raw request counters incorrectly reported duplicate bytes; the successful-response
counter plus API reread established the actual side effects.

**How to apply:** Retain assertions for stable registration key/object reference,
one durable photo, and no extra successful byte upload after a lost registration
response. Do not use this distinction to ignore multiple successful writes or
substitute fabricated success metadata for real storage/registration.
