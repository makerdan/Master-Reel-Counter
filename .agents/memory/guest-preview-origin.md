---
name: Guest preview origin boundary
description: Why development preview guest writes use the exact runtime host rather than forwarded headers.
---

Development preview TLS terminates before Express. Guest origin checks must recognize HTTPS only for the exact runtime-provided development hostname; forwarded headers are not authority.

**Why:** A real signed-out HTTPS browser reproduced cookie initialization returning 403 while an HTTP-origin diagnostic returned 200. Global proxy trust would unnecessarily change unrelated authorization and rate-limit behavior.

**How to apply:** Preserve exact host matching, reject HTTP downgrades and cross-site metadata, ignore forwarded-origin claims, and align Secure cookie creation/clear with the same origin decision. This development observation does not establish a production proxy contract.

Preview was observed rewriting application `SameSite=Strict` to `SameSite=None` while retaining HttpOnly and Secure.

**Why:** The real HTTPS response and browser cookie both showed None despite the server's Strict setting. Do not claim the platform preserves Strict or weaken application settings to reproduce its iframe behavior.

**How to apply:** Verify server-emitted attributes independently and report browser-observed attributes separately; origin validation remains required regardless of SameSite.
