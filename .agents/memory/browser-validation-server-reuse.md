---
name: Browser validation server reuse
description: Why isolated Playwright validation can fail authorization when the development preview is still running.
---

When using a separate port for a local isolated browser server, clear
`REPLIT_DEV_DOMAIN` only in that validation command's environment.

**Why:** The inherited preview domain sends the isolated server's HMR client to
the preview server with a different Vite token. This caused browser-error
assertions in otherwise successful auth bootstrap and offline-cache tests.

**How to apply:** Use `env -u REPLIT_DEV_DOMAIN` for the isolated local validation
command, not a persistent project setting. Preserve proxy-domain configuration
when actually testing the proxied preview.

Browser authorization failures can be environment identity mismatches, not account defects. A disposable approved browser account exists only in its test database; an approved real Admin may be absent from that database.

**Why:** Validation previously reused the preview server while expecting its temporary database, and validation could also serve its temporary database through the preview binding. Both directions produced misleading approval failures.

**How to apply:** Check actual routing, ownership and database isolation before changing approval or identity data. Do not repair a routing failure by promoting accounts. A stopped preview does not make its public binding available for disposable-database validation.

A previously unmapped smoke-test port can also cause workspace port configuration
to change during a run. An all-source validation fingerprint correctly treats
that as a source change even if application code is untouched.

**Why:** An isolated smoke run added a port mapping while validation was running;
the gate retained INCOMPLETE rather than certifying a changed target.

**How to apply:** Inspect existing port declarations and free-port ownership
before choosing a smoke target. Prefer an already-declared idle test port when
appropriate. Never weaken the fingerprint check; record actual configuration
drift and clean up diagnostic mappings through the supported configuration route.