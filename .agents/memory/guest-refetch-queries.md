---
name: Guest refetchQueries bypasses enabled false
description: Explicit queryClient.refetchQueries predicates must exclude guest-forbidden queries even when disabled via setQueryDefaults.
---

Do not rely on `queryClient.setQueryDefaults(..., { enabled: false })` to protect guest sessions during `queryClient.refetchQueries({ type: "active", predicate })`. TanStack Query's `refetchQueries` ignores `enabled: false` on mounted queries, and any `403 guest_scope_denied` response terminates the guest session via `GUEST_ACCESS_EVENT`.

**Why:** Guest pull-to-refresh on Photos Reel, Reel IDs, and Flagged matched `/api/settings`, wire catalog queries, and `review-responses`, which broke guest sessions even though those queries were disabled on mount.

**How to apply:** Whenever a session view or shared component calls `queryClient.refetchQueries`, gate account-only keys (`/api/settings`, wire catalogs) and non-guest session keys (`review-responses`, `collaborators`, `active-tasks`) with `!isGuest`. Also never pass an unconditional `enabled: sessionId > 0` on a guest-forbidden query, because explicit `enabled` overrides `setQueryDefaults`.
