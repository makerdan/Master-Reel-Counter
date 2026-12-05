---
name: Managed port exposure fingerprints
description: Host-managed inactive-port flags can change a full validation target even when application sources are unchanged.
---

Keep transient host-managed port-exposure metadata in its settled state before
capturing a validation target; do not restore an inactive port's exposure flag
solely to make its configuration diff disappear before a lifecycle test.

**Why:** The host can remove `exposeLocalhost` when a listener goes away. Restoring
it before a run that opens and closes that port can make the gate correctly report
a changed input fingerprint despite unchanged application and test sources.

**How to apply:** Separate host-generated exposure metadata from actual port,
mapping and command changes. Finish configuration and handoff edits before the
bound run, preserve the observed drift when it occurs, and rerun from settled
inputs rather than treating the earlier result as a validation PASS.

An early failed run can leave a temporary exposure flag behind even though a
complete lifecycle later removes it.

**Why:** Starting from that leftover flag made every workload pass but changed
the final fingerprint when shutdown removed it. Starting the next complete run
from the original, inactive-port metadata produced matching targets.

**How to apply:** Do not assume metadata left by an early exit is settled. Let
owned listeners shut down and the host restore inactive-port metadata before
dispatch; do not preserve an active-port flag merely because the prior short run
left it present.
