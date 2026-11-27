# Unified Runner

## Recovery

The owner pre-authorizes use of the supported recovery command for a stranded
Gate run or interrupted attempt when it proves the recorded owner and its
supervised processes are gone. No additional approval is needed for that
verified recovery. A live, remote, unknown or unprovable owner remains blocked.
Do not remove a lock by age, kill processes, or edit lock or ledger files by
hand. A recovered attempt remains `INCOMPLETE`; run the bound tier again to
obtain fresh validation.

For an interrupted Gate attempt, use the runner's bounded `--recover` route only
after its cleanup deadline and after the owner/supervisor identities are proven
stopped:

```sh
npm run gate:run -- --tier <bound-tier> --recover
```

Port Authority validation leases belong to that tool, not to the Gate. Use its
supported recovery command for the exact lease path:

```sh
node .agents/skills/port-authority/scripts/recover-lock.mjs --lock <lease-path> --reason "<owner-authorized reason>"
```

That command quarantines a proven-quiescent lease; it does not authorize
recovering unrelated locks or clearing live runtime state.
