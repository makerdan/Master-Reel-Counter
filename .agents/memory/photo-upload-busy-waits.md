---
name: Photo upload busy waits
description: Why Mobile Flow upload tests must not count raw direct-upload requests, and how busy/429 waits are shared between consumers.
---
Mobile Flow's foreground queue and the app-wide offline drainer both drain restored queued photos. The server admits one image upload at a time, so the two consumers routinely collide and one receives a busy 503. Busy (503) and 429 replies are designed "wait" outcomes: the photo keeps its bytes/registration key, gets a persisted owner-scoped not-before time on the queued record, and the claim helper refuses it until that time passes.

**Why:** an existing browser test asserted an exact count of upload requests and failed consistently (even before the busy-wait work) because of this race.
**How to apply:** in browser tests, count accepted (200) direct uploads and require that any extra attempts were 503/429; never assert raw request counts. Any new upload consumer must respect the persisted not-before wait rather than retrying on its own schedule.
