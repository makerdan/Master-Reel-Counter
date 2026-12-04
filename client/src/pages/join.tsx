import { useEffect, useRef, useState } from "react";
import { useRoute, useLocation } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Loader2, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Card, CardContent } from "@/components/ui/card";
import { apiRequest, parseApiErrorPayload } from "@/lib/queryClient";
import { useAuth } from "@/hooks/use-auth";
import { parseGuestIdentity } from "@/lib/guest-runtime";

export default function JoinPage() {
  const [, longParams] = useRoute("/join/:token");
  const [, shortParams] = useRoute("/j/:token");
  const [, setLocation] = useLocation();
  const token = shortParams?.token || longParams?.token || "";
  const { isGuest, guest, logout } = useAuth();
  const [displayName, setDisplayName] = useState("");
  const submitting = useRef(false);
  const preview = useQuery<{ sessionName: string }>({
    queryKey: ["/api/guest/invites", token],
    queryFn: async () => (await apiRequest("GET", `/api/guest/invites/${encodeURIComponent(token)}`)).json(),
    enabled: isGuest && !!token,
  });
  const joinMutation = useMutation({
    mutationFn: async () => {
      if (!isGuest) return (await apiRequest("POST", `/api/join/${encodeURIComponent(token)}`)).json();
      const enroll = async () => {
        await apiRequest("POST", "/api/guest/browser");
        const guest = parseGuestIdentity(await (await apiRequest("POST", `/api/guest/invites/${encodeURIComponent(token)}`, { displayName })).json());
        if (!guest) throw new Error("Could not verify guest enrollment. Retry to check access again.");
        return guest;
      };
      // Serialize browser-cookie initialization across invitation tabs. The
      // server also serializes redemption for that credential across instances.
      if (!navigator.locks) throw new Error("Use a current browser over HTTPS to safely join this invitation across tabs.");
      return navigator.locks.request("guest-enrollment", enroll);
    },
    onSuccess: data => {
      const sessionId = isGuest ? data.sessionId : data.session?.id;
      if (isGuest) window.location.replace(`${import.meta.env.BASE_URL}session/${sessionId}`);
      else setLocation(`/session/${sessionId}`, { replace: true });
    },
  });
  useEffect(() => {
    const meta = document.createElement("meta");
    meta.name = "referrer"; meta.content = "no-referrer";
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);
  useEffect(() => {
    if (token && !isGuest) joinMutation.mutate();
  }, [token, isGuest]);
  const error = preview.error || joinMutation.error;
  const message = error ? String(parseApiErrorPayload(error)?.message ||
    (error instanceof Error ? error.message : "Unable to join. Check your connection or ask the owner for a current invitation.")) : null;
  return <main className="min-h-screen bg-background flex items-center justify-center p-4">
    <Card className="w-full max-w-md"><CardContent className="p-8 space-y-4">
      <h1 className="text-xl font-semibold">Join counting session</h1>
      {isGuest && preview.data && <p>{preview.data.sessionName}</p>}
      {message && <div role="alert" data-testid="text-join-error"><AlertTriangle className="h-6 w-6 text-destructive" /><p>{message}</p></div>}
      {isGuest && <form onSubmit={event => {
        event.preventDefault();
        if (submitting.current || !displayName.trim() || !preview.data) return;
        submitting.current = true;
        joinMutation.mutate(undefined, { onSettled: () => { submitting.current = false; } });
      }} className="space-y-4">
        <p className="text-sm text-muted-foreground">Enter your name to edit this session. No account is needed. Your name will identify your work to the team.</p>
        <Label htmlFor="guest-display-name">Display name</Label>
        <Input id="guest-display-name" autoComplete="nickname" required maxLength={80} value={displayName} onChange={event => setDisplayName(event.target.value)} />
        <Button type="submit" disabled={!displayName.trim() || !preview.data || joinMutation.isPending}>Join as guest</Button>
      </form>}
      {(joinMutation.isPending || preview.isLoading) && <p role="status"><Loader2 className="inline h-4 w-4 animate-spin" /> Joining session…</p>}
      {isGuest && guest && <Button variant="outline" onClick={logout}>Leave current guest session</Button>}
    </CardContent></Card>
  </main>;
}
