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

Associate results with the exact run identity returned by the command, never
the newest-looking file in the run directory.

**Why:** Historical run files can appear newer by filesystem timestamp and show
passing checks while the actual current run is still executing or has failed.

**How to apply:** Read the current command's final run identity and evidence path
before publishing validation outcomes. A list ordered by modification time is
not reliable attribution.

Also check a generic browser JSON report's embedded start time against the run.

**Why:** A full browser invocation refreshed its error-context files but left an
older diagnostic JSON report untouched. That old report contained unrelated
failures and was not evidence for the current run.

**How to apply:** Use run-bound evidence and timestamp-matched artifacts. If a
custom reporter omits assertion details and generates no error-context file, use
a temporary bounded test-boundary capture through the guarded route, then remove
the instrumentation before delivery.

The last emitted Node TAP case is not necessarily the currently executing case.

**Why:** A gate-suite log stopped after an earlier case while process inspection
showed a later scale fixture still running. Synchronous fixture work delayed
reporter output, so the last printed case would have been a false hang diagnosis.

**How to apply:** On a timeout, record the incomplete result without attributing
it to the last printed test. Use the owned process tree and final TAP summary, if
available, to identify actual execution progress.

A failed Node case recorded as `executed: false` can be a teardown-hook failure,
not evidence that the test body never ran.

**Why:** The filtered reporter omits hook error details; a successful route-test
body followed by cleanup against an already-disposed schema produced this form.

**How to apply:** Inspect setup and cleanup ordering as well as body assertions.
Temporary body-only error capture cannot catch failures raised by `after` hooks.
