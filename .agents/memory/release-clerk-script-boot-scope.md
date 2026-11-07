---
name: Release Clerk script boot scope
description: Distinguishing repeated browser script loads from ordinary full-page navigation in release smoke checks.
---

Assert the Clerk browser script contract for each completed main-document boot rather than counting responses over the entire Playwright page lifetime. Keep origin, exact proxy path, successful status, JavaScript MIME type, and one-script-per-boot requirements strict.

**Why:** The release smoke spans protected-entry navigation, a sign-in link, and another full Settings navigation before asserting. A cumulative count treats normal script loads in separate documents as a duplicate bootstrap.

**How to apply:** Bind script requests to their initiating frame/document and carry that association through responses and redirects, rather than assigning responses to the latest boot. Preserve bounded, sanitized request-link diagnostics.

Clerk's browser script can legitimately redirect from a major-version URL to a
pinned-version URL on the same candidate proxy. That linked 307→200 chain is one
logical load, not two initializations.

**Why:** A real local release candidate showed a separate major-to-pinned version
redirect in each main-document boot. Counting each response falsely reported two
loads despite one React root/provider.

**How to apply:** Group only proven request redirect links, never identical URLs.
Require the exact candidate origin/path on every main-document script hop and a
successful JavaScript terminal response. Distinct same-URL requests must still
fail the once-per-boot assertion; child frames and delayed old-document responses
must retain their own attribution.