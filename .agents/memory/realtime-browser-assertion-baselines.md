---
name: Realtime browser assertion baselines
description: Avoid races in cross-client browser tests that count query refetches after a mutation.
---

Capture the recipient client's request or event counter before triggering the mutation on the other client. A fast WebSocket invalidation can cause the recipient's refetch to finish before the source client's action helper returns.

**Why:** Taking the baseline after awaiting the mutation can make a working realtime update look like no update occurred.

**How to apply:** Record the destination baseline, perform and await the source action, then assert that the destination counter advanced beyond the saved baseline.
