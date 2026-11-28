---
name: Package firewall blocks audit-clean versions
description: Replit's package firewall can refuse a locked version that npm audit reports as clean, breaking clean-install tests.
---

A locked dependency version can pass `npm audit` yet be blocked (HTTP 403,
"Critical CVE") by the Replit package firewall during a fresh `npm ci`.
Existing `node_modules` hide this; only clean-install tests reveal it.

**Why:** Vite 7.3.7 audited clean but was firewall-blocked, failing the portable
locked-install unit tests until both root and Mockup Sandbox moved to 7.3.8.

**How to apply:** When a clean-install test fails with E403, bump to the newest
same-major patch in every lockfile that pins it, restore registry.npmjs.org
URLs the installer may rewrite to the internal firewall host, and raise the
test floors so the blocked version is rejected.
