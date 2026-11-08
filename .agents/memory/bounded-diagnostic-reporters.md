---
name: Bounded diagnostic reporters
description: Why a failed test can lack its assertion details in the gate's displayed excerpt.
---

Do not infer the cause of a test failure solely from the gate's displayed tail.
Filtered reporters may retain case outcomes without assertion details, and
verbose test events can displace early errors from bounded output.

**Why:** A failing collection guard's assertion detail was absent from both the
displayed tail and the structured case summary; it was a harness error rather
than a vulnerable dependency.

**How to apply:** Use retained browser error-context artifacts or a temporary,
bounded, nonsecret diagnostic capture at the failing test boundary through the
guarded runner. Remove temporary instrumentation after identifying the cause.

For a supervised startup fixture, capture its child output when readiness fails
and collect its exit only if it has not already exited.

**Why:** An early policy denial can otherwise be hidden by both bounded reporting
and a teardown promise waiting for an exit event that already happened. That
combination looks like a cancelled test rather than the original startup denial.

**How to apply:** Preserve the real child error and raw outcome in the owning
fixture; do not infer a supervisor hang or change gate policy to obtain details.
