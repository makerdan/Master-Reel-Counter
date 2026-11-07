# Dependency security handoff

Scope: the three assigned glob, minimatch and follow-redirects advisories only.
Classification: material dependency security/reliability repair.
Plan: `glob-redirect-security.spec.json`; admitted identity
`eee8e834-6d6d-47f7-81a3-492983d351cd`, revision 1, retained in the portable Unified
registry. Agent preflight returned ADMITTED. Canonical full-package contract pins apply.
Separate verification: not selected.

| Requirement | Planned and delivered guard | Evidence |
|---|---|---|
| R1 patched dependency graph | Existing tooling suite checks both lockfiles, actual consumers, vulnerable-version negative controls and clean installs. | Negative controls passed in diagnostic `86d8d23c-b534-4917-a91a-27412905f31a`; npm audit reported zero vulnerabilities. Full bound-tier evidence is retained in the registry. |
| R2 bounded traversal and compatibility | Tooling suite tests async glob cancellation, bounded minimatch preprocessing at optimization level 2, and retains build/archive fixtures. | Both new behavioral fixtures passed in the same diagnostic. Full build/compatibility evidence belongs to the bound-tier run. |
| R3 redirect confidentiality | Network suite tests foreign-realm sensitive header arrays with both header representations and positive public-header controls. | Included in the bound unit workload; final execution evidence is retained in the registry. |

Preflight: scope remains necessary; retain existing override/test mechanisms rather
than introducing new scanners or workflows. The baseline catalog has no entries.
Validation: bound `test-heavy`, through `gate:run`. No deployment is authorized.

Resolved versions: modern glob 14.0.4, minimatch 11.0.5, follow-redirects 1.16.2.
The immediate rimraf 5 override preserves glob 7 callback-based archive consumers,
which are outside the assigned glob advisory. The independent sandbox contains
none of the three affected packages, and its lockfile remains unchanged.
Registry tarball URLs remain public HTTPS npm URLs for portable clean CI installs.
Filtered diagnostic success is not a full-tier PASS.

The first full run (`e2e049ab-e722-46b0-b889-cce42d5c6a71`) passed startup,
audit, schema, compiler and lint checks, then found an over-strict new guard that
incorrectly required unaffected legacy glob 7 to use the modern major. The
isolated tooling diagnostic confirmed that guard failure; 25 other cases,
including clean installs, both production builds and both new behavior fixtures,
passed. The guard now applies the advisory's actual release range to all copies
while still requiring modern consumer resolution to glob 14. Final bound-tier
evidence supersedes this failed attempt; the failed attempt remains in history.

Run `6fce502e-7541-4174-b0d1-a1cee5135ae4` passed all 18 pre-browser steps,
including all 332 unit cases with no skips. Browser validation reached test
130/133, emitted repeated cloud-storage existence-check timeouts, and was stopped
by the unchanged time budget with cleanup confirmed. It is INCOMPLETE, not PASS.
No failed product assertion was established by that timeout.

Final retry `b61a1041-79dd-473d-837f-35cd1dc58c66` again passed all 18 pre-browser
steps, including all 332 unit cases. Its browser stage reached test 133/133 but
timed out before a terminal browser verdict. Cleanup completed; local gate state
is **INCOMPLETE**, not PASS. Browser work was not skipped and no validation
budget, tier, fixture, or application behavior was weakened to obtain a pass.
The three dependency repairs and their guards are delivered; full browser
validation remains unverified. Any task-board acceptance is separate from this
local validation result.

After validation ended, the application workflow restarted successfully. The
public landing page rendered correctly in the preview screenshot, with no crash.
The signed-out auth request correctly returned 401. No authenticated screenshot
was taken; signed-in coverage is limited to the observed browser run.
Final handoff edits are documentation-only and do not alter the tested executable
changes. No deployment was performed.
