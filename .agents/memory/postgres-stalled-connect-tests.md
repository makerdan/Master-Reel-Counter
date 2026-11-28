---
name: PostgreSQL stalled-connect tests
description: Testing bounded PostgreSQL client timeouts against a local TCP peer that accepts connections but does not answer.
---

A PostgreSQL client can finish its timeout and destroy its local socket before the test server observes the remote TCP close. Tests for accepted-but-unresponsive peers should assert that the client lifecycle returns within its bound and that the peer accepted the connection, not that the server-side close event fires immediately.

**Why:** TCP close observation is asynchronous and can lag local socket destruction, so a peer-side timing assertion can fail even when the caller is correctly bounded.

**How to apply:** For local TCP timeout fixtures, keep the accepted sockets available for cleanup in `finally`, and assert bounded operation duration and the reported failure rather than immediate peer close notification.

Use a stall deadline with headroom above successful operations when the same
fixture also performs real database teardown. A subsecond query budget can
reject a healthy `DROP DATABASE`, making recovery look broken.

**Why:** A real transient-stall fixture correctly bounded pg_sleep but its
500 ms deadline also rejected the recovery DROP; a 2-second bound allowed the
healthy operation while still reliably interrupting the injected long sleep.

**How to apply:** Keep the injected stall much longer than the finite deadline,
observe that PostgreSQL actually executed it, and assert both the attempt count
and a total wall-clock bound rather than assuming all DDL is subsecond.
