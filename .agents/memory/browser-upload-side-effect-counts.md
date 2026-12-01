---
name: Browser upload side-effect counts
description: Attribute browser upload attempts before inferring duplicate writes or network failure.
---

Attribute every upload attempt to its context and capture, then distinguish
successful writes from failed/wait outcomes. Successful-response counts alone
cannot justify an extra attempt: require that capture's preceding observed
retry trigger and preserved durable identity.

**Why:** Independent browser traces reproduced extra requests as busy retries,
not extra writes. Two distinct sources can have the same prepared filename;
only their bytes and queue identity disambiguate them. Authentication must not
be blamed without request-specific evidence.

**How to apply:** Pair each request with its actual browser response, file digest,
queue key and registration. Verify persisted state and eventual queue deletion.
Reject unexplained repeats even when final photo counts are correct.

Chromium may emit `requestfailed: net::ERR_ABORTED` after a received busy response
when the client cancels its unused response body. That event is not another
request and does not erase the observed HTTP status.

**Why:** A valid busy retry completed while its earlier response body's
`response.finished()` remained unresolved until teardown, causing an observer
that awaited all bodies to time out.

**How to apply:** Use the response headers/status as the busy retry trigger;
record later body cancellation separately. Await consumed success JSON and
durable transitions, not unused busy bodies. Retain trace files explicitly when
a diagnostic reporter does not serialize in-memory attachments.
