import { createContext } from "react";

export type GuestIdentity = { id: string; sessionId: number; displayName: string; expiresAt: string; role: string };
/** A successful HTTP status is not proof of a well-formed guest identity. */
export function parseGuestIdentity(value: unknown): GuestIdentity | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const guest = value as Record<string, unknown>;
  if (typeof guest.id !== "string" || !/^guest_[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(guest.id) ||
    !Number.isSafeInteger(guest.sessionId) || (guest.sessionId as number) <= 0 ||
    typeof guest.displayName !== "string" || !guest.displayName.trim() || guest.displayName.length > 80 ||
    /[<>\u0000-\u001f\u007f]/.test(guest.displayName) ||
    typeof guest.expiresAt !== "string" || !Number.isFinite(Date.parse(guest.expiresAt)) ||
    (guest.role !== "editor" && guest.role !== "viewer")) return null;
  return guest as GuestIdentity;
}
export const GuestContext = createContext<{ guest: GuestIdentity | null; exit: () => Promise<void> } | null>(null);
let activeGuest: GuestIdentity | null = null;
export const currentGuestIdentity = () => activeGuest;
export const GUEST_ACCESS_EVENT = "guest-access-ended";

/** Installed for one immutable guest mount; identity changes require a reload. */
export function installGuestTransport(guest: GuestIdentity): () => void {
  activeGuest = guest;
  const original = window.fetch.bind(window);
  let ended = false;
  const stop = () => { ended = true; };
  window.addEventListener(GUEST_ACCESS_EVENT, stop);
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/") || url.pathname.startsWith("/api/guest/")) {
      return original(input, init);
    }
    if (ended) throw new Error("Guest access ended. Ask the owner for a current invitation.");
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
    headers.set("X-Guest-Identity", guest.id);
    if (url.pathname === "/api/uploads/direct" && !url.searchParams.has("sessionId")) url.searchParams.set("sessionId", String(guest.sessionId));
    const response = await original(input instanceof Request ? new Request(url, input) : url, { ...init, headers, credentials: "include", cache: "no-store" });
    if ([401, 403, 409].includes(response.status)) {
      const error = await response.clone().json().catch(() => null);
      if (String(error?.code).startsWith("guest_")) {
        ended = true;
        window.dispatchEvent(new CustomEvent(GUEST_ACCESS_EVENT, { detail: error.message }));
      }
    }
    return response;
  };
  return () => { ended = true; activeGuest = null; window.fetch = original; window.removeEventListener(GUEST_ACCESS_EVENT, stop); };
}
