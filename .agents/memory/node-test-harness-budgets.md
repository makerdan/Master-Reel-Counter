---
name: Node test harness budgets
description: Whole-file deadline behavior when running serial setup fixtures through Node's test runner.
---

Budget Node setup checks for the cumulative work in a test-file harness, not
only the duration of the slowest individual case. In this workspace,
`--test-timeout` can terminate the file harness while its individual cases
have been passing.

**Why:** A bounded setup suite was interrupted by its file deadline rather
than a failing assertion. That interruption was not evidence of a passing run.

**How to apply:** Use explicit, proportionate whole-file and outer process
bounds for setup fixtures. Do not confuse those setup bounds with authorization
to raise ordinary validation-tier budgets.

Real-tool fixture budgets must also cover cold startup and scheduling variability,
even when their test bodies are trivial.

**Why:** A small real Playwright-worker fixture completed quickly on earlier runs
but later exceeded a short Node-fixture default during combined maintenance checks.
That observation did not establish pre-existing provenance or authorize changing
the production workload.

**How to apply:** Keep tool-startup fixtures bounded with realistic headroom;
record an observed timeout as unsuccessful, change only the applicable fixture
budget when justified, and rerun the affected check.

The complete unified-gate fixture suite includes a scaled registry case and has
taken over 2.5 minutes end-to-end; a 150-second outer limit is too short even when
the individual assertions are healthy.

**Why:** A successful full run took about 185 seconds, while the latest full run
took about 157 seconds. Earlier short outer limits interrupted the suite without
showing an assertion failure.

**How to apply:** Give the full `unified-gate.test.mjs` suite at least a 270-second
outer bound, and report timeout exit as incomplete rather than as a test failure
or pass.
