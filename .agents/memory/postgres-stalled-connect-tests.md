---
name: PostgreSQL stalled-connect tests
description: Testing bounded PostgreSQL client timeouts against a local TCP peer that accepts connections but does not answer.
---

A PostgreSQL client can finish its timeout and destroy its local socket before the test server observes the remote TCP close. Tests for accepted-but-unresponsive peers should assert that the client lifecycle returns within its bound and that the peer accepted the connection, not that the server-side close event fires immediately.

**Why:** TCP close observation is asynchronous and can lag local socket destruction, so a peer-side timing assertion can fail even when the caller is correctly bounded.

**How to apply:** For local TCP timeout fixtures, keep the accepted sockets available for cleanup in `finally`, and assert bounded operation duration and the reported failure rather than immediate peer close notification.
