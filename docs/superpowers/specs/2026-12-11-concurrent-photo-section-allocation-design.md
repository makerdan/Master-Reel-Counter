# Concurrent Photo Section Allocation Design

## Problem

Mobile Capture and Photo Mode choose the next automatic section from client
snapshots. Two overlapping uploads can read the same maximum and assign the
same section before either photo appears in the snapshot. Offline batches also
need distinct section assignments before they can contact the server.

Automatic numbering applies to Receiving and Damages. Other aisles and manually
entered section values must retain their current behavior.

## Design

Use two coordinated allocation boundaries:

1. **Local reservation for capture.** Add a transaction-backed allocator to
   the existing IndexedDB offline queue. It stores a high-water mark keyed by
   authenticated user, session, and normalized aisle. A single atomic
   read/write transaction reserves a contiguous block for each batch. Both
   Mobile Capture and Photo Mode use it, so separate tabs and online/offline
   batches in the same browser cannot reserve the same automatic section.
   Initialize or advance the high-water mark from the highest known section in
   server records and queued photos. Keep reservations durable across reloads
   so a successful upload that has not yet refreshed another tab's query is
   not accidentally reused.

2. **Server reconciliation at registration.** Mark automatically assigned
   sections explicitly in photo-registration requests and queued records.
   Inside the existing serialized photo creation transaction, compare the
   requested section with the current maximum for that session and aisle across
   photos and entries. Preserve the requested value when it remains above that
   maximum; otherwise assign the next valid section using the requested advance
   step. Return the actual section in the existing photo response. Manual
   section values bypass this reconciliation.

The local reservation prevents duplicate assignments before connectivity is
available. Server reconciliation handles another device or another client that
cannot share the browser's IndexedDB state. It may move an offline-reserved
section forward if another upload claimed it before the queued photo reached
the server.

## Data flow

- For a batch with automatic numbering, each page reserves one block before it
  starts preparing files or making upload requests.
- Mobile Capture persists each reserved value with its queued photo.
- Photo Mode uses reserved values for direct registrations and stores the
  automatic-numbering marker and reserved value when it must fall back to the
  offline queue.
- Queued automatic photos send their automatic marker when registered, allowing
  the server to reconcile stale reservations. Manually numbered queued photos
  do not send the marker.
- On successful registration, clients use the section returned by the server.

## Failure handling

- If local queue initialization or reservation fails, do not start the capture
  or upload batch; show the existing storage/section-check error path.
- A failed capture may leave a gap in numbering. Do not recycle a reserved
  section, because another tab may already have relied on the high-water mark.
- If server reconciliation changes a reserved number, the server response is
  authoritative for the saved photo.
- Existing registration-key idempotency remains unchanged; retries return the
  originally registered photo and its section.

## Regression Guard

**Covers:** Two overlapping automatic upload batches, including an offline
queue batch and a direct online batch, must not save duplicate automatic
sections for one session and aisle.
**Test location:** `client/src/lib/__tests__/offlineQueueAutoSection.test.ts`
and `client/src/lib/__tests__/autoSection.test.ts` for local reservations;
`server/__tests__/routes.test.ts` for overlapping automatic registrations.
**What it checks:** Controlled interleaving reserves distinct values for
Receiving and Damages, and concurrently registered automatic photos receive
distinct persisted sections even when their clients request the same stale
section. Manual sections remain unchanged.

## Delivery handoff

**Requirement:** `AUTO-SECTION-CONCURRENCY`
**Classification:** Concurrency and data integrity; overlapping upload batches
could persist the same automatic section.
**Delivery:** `reserveAutoSections` atomically advances per-user, per-session,
per-aisle counters in IndexedDB. Mobile Capture and Photo Mode reserve each
batch before preparation or upload. Queued records retain their automatic
section marker. Photo registration uses the existing session-row transaction
lock to preserve an unused requested number or move it past the current
photo/entry maximum. Manually entered sections bypass this rule.
**Assertions:** The offline queue test runs overlapping counter-store
transactions for both aisles and verifies disjoint ranges and persistence. The
pure helper test verifies overlapping ranges, persisted/server baselines, and
advance steps. The server route test holds four direct-online and queued
registrations at the registration boundary, releases them together, and asserts
the persisted Receiving and Damages values are distinct and include existing
entry maxima; it also confirms a manual value is preserved.
**Execution evidence:** `npm run test:unit` passed 639 tests with 2 skips.
`node --import tsx/esm --test
client/src/lib/__tests__/offlineQueueAutoSection.test.ts
client/src/lib/__tests__/autoSection.test.ts` passed 7 tests;
`node --import tsx/esm --test --test-name-pattern='concurrent online and queued
photo registrations reconcile sections per aisle'
server/__tests__/routes.test.ts` passed the targeted route test; `npm run
typecheck` passed.
**Residual behavior:** Abandoned or failed reservations can leave section
gaps. The high-water mark is retained for the session to avoid reusing a value
that another tab may already have relied on.
**Optional read-only verification:** Not selected.

## Scope

The change is limited to automatic photo section allocation and its tests. It
does not change manual section editing, section display, entry creation, or
numbering for other aisles.
