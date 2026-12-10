# Test-heavy validation budget extended to 45 minutes

## Owner direction

The user authorized increasing the shared `test-heavy` budget to 45 minutes
after the revision-3 run reached 312 of 330 browser tests and timed out. The
change applies to future heavy-tier runs, not only Task 1451.

## Delivered policy

- `docs/validation/manifest.json` sets the unchanged 19-step `test-heavy`
  workload to 2,700,000 ms (45 minutes).
- `.github/workflows/validation.yml` allows 60 minutes for setup, validation,
  artifact upload and result reporting.
- The other three tier budgets, heavy step order, browser projects, retries,
  and per-test timeouts remain unchanged.
- The workspace preservation test pins the exact manifest digest and budget;
  it also verifies the enclosing workflow deadline exceeds the tier budget.

The additional 15 minutes in the GitHub job preserves setup and reporting
headroom around the 45-minute workload. No remote workflow was dispatched.

## Prior run evidence

Revision-3 bound run `494e2282-da96-4d59-ad46-c8f4c4e53809` completed 18 of 19
steps successfully. Its browser step timed out at the old 34-minute tier limit
after output reached test 312 of 330. The run was `INCOMPLETE`, not a passing
full-tier result. This timeout increase changes no browser test behavior and
does not convert that historical run into a pass.

Task 1451 uses the supported amendment and guard process to bind the existing
task identity to the updated workload. The latest revision-4 bound run is the
authoritative result for the current target; its state and evidence are retained
in the task's immutable validation records.
