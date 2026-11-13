---
name: HTTP server and WebSocket shutdown
description: How Node HTTP shutdown interacts with upgraded WebSocket connections.
---

Start draining upgraded WebSocket connections when `httpServer.close()` is invoked, not only from the server's eventual `close` event. The event/callback may wait for upgraded sockets, so waiting until then to close those sockets can deadlock graceful shutdown.

**Why:** A mounted `ws` server uses upgraded connections that can outlive ordinary HTTP requests; a close-event-only cleanup did not run until those clients were closed.

**How to apply:** When a route owns a `noServer` WebSocket server, make its shutdown hook run before the HTTP close call, reject upgrades after that point, and retain an idempotent final close-event cleanup as a safety net.
