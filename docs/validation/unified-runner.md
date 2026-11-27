# Unified Runner

## Recovery

This project's Gate writer lock is a SQLite transaction, released by the OS when
its process exits. It has no separate PID lock file or active-token file to
recover. The Gate records the runner's owner on new attempts and the supervisor's
owner in its journal, including process start time and the host boot ID when
available. A different recorded boot ID proves that owner is gone. Legacy records
without a boot ID retain their PID/start-time checks. Owner identity is recovery
evidence, not task-admission authority; existing cleanup-journal checks still apply.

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
node .agents/skills/port-authority/scripts/recover-lock.mjs --lock <lease-path> --reason "Standing owner authorization: proven-quiescent recovery of <lease-path>"
```

That command quarantines a proven-quiescent lease; it does not authorize
recovering unrelated locks or clearing live runtime state.

The active `scripts/serial-lock.mjs` callers remain unchanged. Do not use
`recover-lock.mjs` on their legacy records: the package recovery command accepts
Port Authority version-2 leases, not arbitrary lock formats.
