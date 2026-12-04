---
name: Isolated browser evidence
description: Retaining request diagnostics when the isolated Playwright reporter omits output
---

Do not rely on test stdout or attachments alone to retain observations from a guarded isolated browser diagnostic. Its reporter can report a successful case while discarding both.

**Why:** A successful upload reproduction emitted request evidence through test stdout, but the supervised output contained no observations.

**How to apply:** Write identity-safe, test-owned observations into an ignored generated-artifact directory outside Playwright's next-run cleanup, and associate those artifacts with the supervised run in the delivery handoff. Do not alter the gate reporter or claim that a passing case supplies omitted request details.

The default full-suite Playwright JSON may remain from an earlier run when an
isolated diagnostic replaces that reporter.

**Why:** a new failed diagnostic had fresh run-specific evidence and a fresh error
context, while the default report still showed the preceding full suite's totals.

**How to apply:** use the diagnostic's unique evidence path for outcome and the
fresh failure artifact for detail. Check report provenance before copying it;
an existing default JSON file is not evidence that this diagnostic produced it.

When testing application reconnect recovery under Vite, close only the application's
socket path. Keep HTTP online and hold outgoing room admission when a deterministic
disconnected-mutation barrier is needed.

**Why:** Closing every captured native socket also closes Vite HMR, which can reload
the document when connectivity returns. Taking the whole context offline additionally
allows Query's online handler to refetch independently of WebSocket readmission.
Either can make a reconnect assertion measure the wrong recovery mechanism.

**How to apply:** Filter native socket tracking by the actual application path,
preserve document/navigation counters, and assert no query refresh before authorized
readmission. Passive response listeners should record failures rather than throw
during teardown, where later resource deletion can obscure the original assertion.

For an exact browser retry, use the runner's complete case title or a supported
unique pattern, then verify the native evidence actually contains the expected
executed case. A zero-case selection is never passing retry evidence.

**Why:** Playwright's grep includes title-path context such as the project/file;
an anchored bare display title can execute no tests despite successful type and
schema preparation.

**How to apply:** Inspect recorded case names and counts before interpreting a
retry result. Preserve the distinction between selection failure and an actual
test assertion failure.
