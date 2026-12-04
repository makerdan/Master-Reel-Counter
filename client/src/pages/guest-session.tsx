import { useEffect, useState } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Switch, Route } from "wouter";
import { queryClient } from "@/lib/queryClient";
import { GuestContext, GUEST_ACCESS_EVENT, installGuestTransport, parseGuestIdentity, type GuestIdentity } from "@/lib/guest-runtime";
import { clearFlaggedParentPhotoCache } from "@/lib/flaggedPhotoCache";
import { clearIdentityScopedBrowserState } from "@/lib/storageKeys";
import { ThemeProvider } from "@/lib/theme-provider";
import { WsReconnectProvider } from "@/hooks/use-ws-reconnect";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/toaster";
import { Button } from "@/components/ui/button";
import { NetworkStatusIndicator } from "@/components/NetworkStatusIndicator";
import JoinPage from "./join";
import SessionPage from "./session";
import { LAST_GUEST_SESSION_KEY } from "@/lib/storageKeys";

export default function GuestSession({ identity, error }: { identity: GuestIdentity | null; error?: string }) {
  const [message, setMessage] = useState(error);
  const [ready, setReady] = useState(false);
  const exit = async () => {
    const response = await fetch("/api/guest/exit", { method: "POST", credentials: "include" });
    if (!response.ok) { setMessage("Could not leave guest mode. Check your connection and try again."); return; }
    queryClient.clear();
    clearIdentityScopedBrowserState();
    try { localStorage.removeItem(LAST_GUEST_SESSION_KEY); } catch {}
    await clearFlaggedParentPhotoCache();
    navigator.serviceWorker?.controller?.postMessage({ type: "CLEAR_API_CACHE" });
    window.location.replace(import.meta.env.BASE_URL);
  };
  useEffect(() => {
    queryClient.clear();
    // Guest UI reuses display defaults without querying account-only services.
    for (const key of ["/api/settings", "/api/wire-catalogs", "/api/user-wire-catalogs", "/api/shared-wire-catalogs"]) {
      queryClient.setQueryDefaults([key], { enabled: false });
    }
    if (identity) {
      try { localStorage.setItem(LAST_GUEST_SESSION_KEY, String(identity.sessionId)); } catch {}
      for (const key of ["review-responses", "collaborators", "active-tasks"]) {
        queryClient.setQueryDefaults(["/api/sessions", String(identity.sessionId), key], { enabled: false });
      }
    }
    clearIdentityScopedBrowserState();
    navigator.serviceWorker?.controller?.postMessage({ type: "CLEAR_API_CACHE" });
    void clearFlaggedParentPhotoCache().then(() => setReady(true));
    const restore = identity ? installGuestTransport(identity) : () => {};
    const denied = (event: Event) => {
      setMessage((event as CustomEvent<string>).detail || "Guest access ended. Ask the owner for a current invitation.");
      queryClient.clear();
      void clearFlaggedParentPhotoCache();
    };
    window.addEventListener(GUEST_ACCESS_EVENT, denied);
    return () => { restore(); window.removeEventListener(GUEST_ACCESS_EVENT, denied); };
  }, [identity]);
  useEffect(() => {
    if (!identity) return;
    const verify = async () => {
      try {
        const res = await fetch("/api/guest/identity", { credentials: "include", cache: "no-store" });
        const next = await res.json();
        const verified = res.ok ? parseGuestIdentity(next) : null;
        if (!verified || verified.id !== identity.id || verified.sessionId !== identity.sessionId ||
          verified.role !== identity.role || verified.displayName !== identity.displayName) {
          window.dispatchEvent(new CustomEvent(GUEST_ACCESS_EVENT, { detail: typeof next?.message === "string" ? next.message : "Guest identity or permissions changed. Reload before continuing." }));
        }
      } catch { /* Network outages retain identity-scoped pending work. */ }
    };
    const interval = setInterval(verify, 5_000);
    window.addEventListener("focus", verify);
    return () => { clearInterval(interval); window.removeEventListener("focus", verify); };
  }, [identity]);
  return (
    <GuestContext.Provider value={{ guest: message ? null : identity, exit }}>
      <QueryClientProvider client={queryClient}>
        <ThemeProvider><WsReconnectProvider><TooltipProvider>
          <Toaster />
          {identity && <div className="flex items-center justify-between gap-3 border-b p-3 text-sm">
            <span>Guest: {identity.displayName}</span><Button variant="outline" onClick={exit}>Leave guest mode</Button>
          </div>}
          {message ? <main className="mx-auto max-w-md space-y-4 p-8" role="alert">
            <h1 className="text-xl font-semibold">Guest access unavailable</h1><p>{message}</p>
            <Button onClick={() => window.location.reload()}>Retry</Button>
            <Button variant="outline" onClick={exit}>Leave guest mode</Button>
          </main> : !ready ? <p role="status" className="p-8">Opening invitation…</p> : <Switch>
            <Route path="/j/:token" component={JoinPage} />
            <Route path="/join/:token" component={JoinPage} />
            <Route path="/session/:id">{identity ? <><NetworkStatusIndicator /><SessionPage /></> : <p className="p-8">Open your invitation to join a session.</p>}</Route>
            <Route>{identity ? <main className="p-8"><a href={`${import.meta.env.BASE_URL}session/${identity.sessionId}`}>Return to invited session</a></main> : <p className="p-8">Open your invitation to join a session.</p>}</Route>
          </Switch>}
        </TooltipProvider></WsReconnectProvider></ThemeProvider>
      </QueryClientProvider>
    </GuestContext.Provider>
  );
}
