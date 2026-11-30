---
name: Isolated browser evidence
description: Retaining request diagnostics when the isolated Playwright reporter omits output
---

Do not rely on test stdout or attachments alone to retain observations from a guarded isolated browser diagnostic. Its reporter can report a successful case while discarding both.

**Why:** A successful upload reproduction emitted request evidence through test stdout, but the supervised output contained no observations.

**How to apply:** Write identity-safe, test-owned observations into an ignored generated-artifact directory outside Playwright's next-run cleanup, and associate those artifacts with the supervised run in the delivery handoff. Do not alter the gate reporter or claim that a passing case supplies omitted request details.
