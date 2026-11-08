# Preservation delivery results

These are archival and source-history checks, not lifecycle or heavy-tier
acceptance. The original implementation remains incomplete.

## Authorized amendment

The owner selected **Approve preservation-only delivery** after reviewing the
exact amendment and administrative-closeout procedure. The supported amendment
created revision 2 of the existing identity; no replacement identity was minted.
The test-heavy binding, workload fingerprint and 900000 ms budget remain unchanged.
The first combined amendment/guard shell hit its 60-second tool deadline after
the amendment succeeded. Inspection confirmed revision 2; a separate read-only
guard completed with ADMITTED. No application workload was started or retried.

## Observed preservation checks

At main revision `d06339a36a292ac0df06ad8e6facb546197007a8`:

| Requirement | Check / observed result |
|---|---|
| Exact inactive source | `verify-preservation.mjs` reconstructed all 12 text-patch files in memory to the original source hashes; exit 0. No patch was applied to a runtime or Git index. |
| Evidence retention | Eight archived artifacts matched manifest hashes, including original plan/handoff and five raw diagnostic files. Available local originals matched. |
| Main behavior unchanged | All twelve formerly changed active paths match main. The task's contribution is restricted to explicitly allowed documentation, historical memory and registry records. No active source references the archive. |
| Both registry histories retained | Existing registry validators accepted both original snapshots as exact prefixes. 57 shared histories were identical; three main-only and one task-only identity were retained, giving 61 histories and tombstones. Existing guarded writer persisted the union; no event was rewritten. |
| Existing guard | `npm run gate:merge-guard` exited 0 and returned READY for task/tombstone and committed-history preservation. This is not tier PASS. |
| Failed evidence unchanged | All three original diagnostic runs retain FAIL, exit 1, null signal and cleanupComplete true. Original unit result remains 332 passed, 1 failed. |
| No positive lifecycle claim | Zero qualifying host acceptance runs; full tier not run for preservation; runtime activation not established. |

The first archival reconstruction check detected an error in the new verifier's
handling of an unchanged final line without a newline. Only the read-only verifier
was corrected; the archived bytes and original evidence were not altered. The
complete preservation check then passed. This was not a retry of the denied
startup fixture.

During completion synchronization, Git replayed the original implementation
checkpoint and encountered its earlier registry conflict. The already-reconciled
preservation checkpoint was checked against both Git conflict inputs with
`compareRegistry`: all 60 incoming histories and all 58 original task histories
were preserved as prefixes. That combined candidate, containing 61 identities
and the approved amendment/closure, resolved the conflict without choosing either
side or regenerating events. Supported rebase continuation then completed.
Final preservation checks are repeated against the rebased delivery; temporary
commit replay is not runtime activation or permission to merge an intermediate
implementation snapshot.

## Administrative disposition

After the checks above, use the approved owner-direction closure and retain its
append-only event in the authoritative registry. The expected local disposition
is `closed`, `completionMode: owner_direction`, technical state `INCOMPLETE`,
never a test PASS. The final read-only check output is retained in
`final-preservation-checks.txt`; it must show the actual closure state and checked
main revision. Native completion concerns preservation only.

Original technical disposition: implementation partially staged, now archived
and inactive; unit diagnostic **332 passed and 1 failed**; positive lifecycle
acceptance unavailable; runtime activation not established. Original requirements
remain in the handoff, not in manufactured follow-up tasks or new PASS records.
