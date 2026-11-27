# fast-xml-parser security repair

## Scope and admission

Assigned security repair for GHSA-474x-hrwr-fgx4. The advisory affects
fast-xml-parser <=5.11.2; its first patched release is 5.12.0.
The installed consumer was Google Cloud Storage 7.22.0 with parser 5.7.3.
Keep the storage SDK's existing declaration and installed version, and constrain
its parser to compatible ^5.12.1. Only the parser and its required dependency
subtree change in the lockfile. Public npm tarball URLs and integrity hashes
keep the lock portable.

Unified plan `9f459661-6ce3-4697-a312-959ae59b5573`, revision 1, passed
pre-implementation `gate:guard`, bound to `test-standard` as defined in
`docs/validation/manifest.json`. The baseline catalog contained no records.
The gate selected and checked the installed complete normative contract pins.
This is a material security/resource-use repair with normal Regression Guard
coverage. Retain the existing dependency suite rather than add infrastructure;
this matches the selected Unified Light guidance.

## Requirement-to-delivery map

| Label | Recurrence | Delivered guard |
|---|---|---|
| R1 | An affected parser returns in installed or locked dependencies | `scripts/__tests__/dependency-tooling-security.test.mjs` resolves the parser from the actual storage consumer and checks every root/sandbox lock copy and installed metadata against stable major 5 >=5.12.0. Negative controls explicitly reject 5.7.3 and 5.11.2. Existing clean-install guards exercise the same version floors in disposable installs. |
| R2 | Unterminated stop-node fragments consume unbounded quadratic CPU, or valid XML changes | The same suite runs a child with a 10-second hard deadline and 128 MB heap: one million `<a ` fragments must throw, while a valid stop-node body and a representative storage listing must retain their expected parsed values. |

The negative version controls deterministically reject the original finding.
The resource fixture bounds the exact advisory input without relying on fragile
relative timing ratios or installing vulnerable code.

## Execution evidence

The first full bound-tier run (`d8c9c6ee-2494-4dfb-9feb-cf2a4c2e46a3`)
passed typechecking, storage lint, port scanning and storage-lint contracts,
but unit tests reported 414 passes, two failures and one skip. Its tail-only
report omitted the failing names. The earlier progress message mistook an
unrelated historical run for this result; it is not evidence of a PASS.

The dependency-file diagnostic (`a0e9ff0c-e715-4c9b-8acc-61459dd406e1`)
passed 26 of 27 cases, including the new parser behavior test, all version
guards, ordinary exports and builds. Its sole failure was the existing
disposable clean-install case. An isolated retry reproduced that failure.
A disposable direct installation exposed the cause: package firewall HTTP 403
for unchanged Vite 7.3.7 (`Blocked by Security Policy`). No firewall bypass
or unrelated Vite upgrade was attempted. The clean-install guard now also
explicitly checks the storage consumer's patched parser after installation;
that assertion cannot be reached until the download block is resolved.

At that point, required validation was not PASS and the second full-unit
failure was unidentified. The follow-up diagnosis below supersedes that
unresolved finding; neither failure is an XML-parser regression.

Final focused diagnostic `5ca7ce96-4866-4028-8800-7d72c157abe8`
executed and passed all eight selected parser, consumer, negative-control and
lockfile checks; 19 unrelated cases were filtered. Its aggregate status is
correctly INCOMPLETE, not a full-tier PASS. `git diff --check` passed.
No UI changes, provider calls, data writes, audit waivers or deployment.
Separate read-only verification: not selected.

## Follow-up diagnosis and merge independence

The owner clarified that the dependency-audit repair cannot merge before this
XML-parser repair. Waiting for that repair would create a circular prerequisite;
it is not a dependency of this task's implementation.

Guarded whole-unit diagnostic `1d2500aa-1f80-4896-bb35-19a97cbc3e32`
reproduced **414 passing tests, two failures and one skip**. Temporary bounded
stdout capture recovered both assertions, without skipping cases or changing
the registered workload. That diagnostic instrumentation was then removed.
Both failures are clean installations denied HTTP 403 downloading the
**unchanged Vite 7.3.7 tarball**:

- `scripts/__tests__/dependency-tooling-security.test.mjs`:
  `portable locked installs retain fixed Zod and compatible adapters`.
- `server/__tests__/dependency-media-security.test.ts`:
  `portable locked install resolves only patched Multer copies`.

The second case was separately retried through the same bound tier
(`58c6a65d-ee67-473c-942a-2311ce8ed34b`) and reproduced the failure.
The pre-task lock and task lock contain identical Vite versions, tarball URLs
and integrity hashes; the media test was not changed by this repair. The parser
subtree change cannot affect the policy's denial of the unchanged Vite tarball.
Both failures were recorded through `gate:classify` as
`SELF_CLASSIFIED_PRE_EXISTING`, with this provenance, not merely retry results.
No baseline catalog, firewall policy, validation tier or skip condition was
changed. No unrelated audit repair is included in this task.

Remaining reachable test steps were exercised through the supported bound-tier
diagnostic route:

| Step | Run | Observation |
|---|---|---|
| `clerk-release-contract` | `fb667403-f17e-40e4-ab4d-ae70cd077508` | PASS |
| `vite-hmr-tests` | `76c85241-0d87-470c-bb9d-37c38dcfecdd` | PASS, nine executed cases; recovery-only case normally skipped |

The full tier is still **BLOCKED by the unrelated package download policy**,
not PASS. Diagnostics retain their INCOMPLETE aggregate status by design.
The scoped XML fix is delivered and its regression checks pass. The completion
request discloses this environment limitation rather than requiring the
dependency-audit repair to merge first or claiming a successful clean install.
