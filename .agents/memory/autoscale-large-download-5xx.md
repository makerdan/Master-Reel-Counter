---
name: Autoscale large download 5xx
description: Production edge can turn a large fixed-length app response into a 5xx while the app logs 200.
---
Production Full Quality PDF downloads (~25–35 MB) were logged by Express as 200, but deployment endpoint metrics recorded 5xx for those same downloads. Standard downloads succeeded.

**Why:** The app's request log records what it sent, not what reached the browser. The hosting edge appears to reject large responses sent with a fixed Content-Length, which matches the known ~32 MiB limit on non-streamed responses for the underlying serverless host.

**How to apply:** When a production download fails but app logs show 200, check per-endpoint 5xx metrics and egress bytes before blaming generation code. Prefer streamed (chunked) responses or object-storage downloads for large files.
