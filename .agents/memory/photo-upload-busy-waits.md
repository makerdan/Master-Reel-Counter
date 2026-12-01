---
name: Photo upload busy waits
description: Why Mobile Flow upload tests must not count raw direct-upload requests, and how busy/429 waits are shared between consumers.
---
Mobile Flow's foreground queue and the app-wide offline drainer both drain restored queued photos. The server admits one image upload at a time, so the two consumers routinely collide and one receives a busy 503. Busy (503) and 429 replies are designed "wait" outcomes: the photo keeps its bytes/registration key, gets a persisted owner-scoped not-before time on the queued record, and the claim helper refuses it until that time passes.

**Why:** an existing browser test asserted an exact count of upload requests and failed consistently (even before the busy-wait work) because of this race.
**How to apply:** retain raw attempts for attribution, count accepted writes separately, and require that each extra attempt follows the same capture's observed 503/429 and durable wait. A global list of allowed statuses cannot prove that the repeated capture had a valid retry trigger.
