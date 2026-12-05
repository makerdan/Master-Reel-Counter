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

When a workflow combines an editable visual model and autosave, distinguish the
rendered model revision, outgoing mutation revision, and reloaded server revision.
Do not diagnose pointer conversion from a missing persisted edit alone.

**Why:** A rotated drag visibly changed its geometry while a boolean save
assertion depended on response-body listeners that recorded only preparation
writes. A bounded trace showed later autosave dispatch and HTTP 200 responses.
Recording outgoing mutations directly and polling the stored revision resolved
the false failure; the listener's absence was not evidence of no server write.

**How to apply:** Retain bounded, test-owned revision/status evidence at each
boundary. If different proposed fixes leave the same save boundary failing, stop
repeating the suite and propose a focused autosave trace. Use request events for
dispatch facts and independent API readback for persistence, rather than awaiting
every observed response body.

A failed Node case recorded as `executed: false` can be a teardown-hook failure,
not evidence that the test body never ran.

**Why:** The filtered reporter omits hook error details; a successful route-test
body followed by cleanup against an already-disposed schema produced this form.

**How to apply:** Inspect setup and cleanup ordering as well as body assertions.
Temporary body-only error capture cannot catch failures raised by `after` hooks.

Reporter output can be part of nested fixture contracts; a global reporter
override is not necessarily safe even when an isolated unit step accepts it.

**Why:** The startup safety harness inspects structured timeout failure fields
emitted by Node's normal TAP reporter. Spec reporting omitted those fields and
made the harness fail without changing the application or cleanup behavior.

**How to apply:** Keep the original reporter for complete tier runs. Confine
alternative reporting to supported diagnostics, and use test-owned bounded
failure artifacts when retained output omits an assertion.

Node's structured failure event may wrap the useful assertion in `error.cause`.

**Why:** The outer `ERR_TEST_FAILURE` stack omitted the assertion location, while
its nested `AssertionError` retained the exact source line and actual/expected
values. A bounded side recorder could preserve those fields while delegating all
events to the native TAP formatter.

**How to apply:** Capture a bounded, redacted cause level as well as the outer
error; do not serialize arbitrary error object graphs or change native output
merely to expose the failure.

Partial-object assertion diffs can omit diagnostic properties not named in the
expected shape, even when the callback actually returned them.

**Why:** Partial-object matchers report compared fields, not every property
returned by a diagnostic callback. Missing fields in the diff do not establish
that the corresponding request or response was absent.

**How to apply:** Keep assertions focused, but retain bounded nonsecret boundary
evidence in failure messages or run-owned artifacts rather than extra actual-only
matcher properties. Read response bodies only when needed; use API readback to
establish persisted state.
