import { useEffect, useRef, useCallback, useState } from "react";
import { queryClient } from "@/lib/queryClient";
import { currentGuestIdentity, GUEST_ACCESS_EVENT } from "@/lib/guest-runtime";

type MessageHandler = (msg: any) => void;
/**
 * `"connecting"`   – initial attempts before room admission.
 *                    No reconnect UI should appear for this state.
 * `"connected"`    – current WebSocket has confirmed room admission.
 * `"reconnecting"` – prior room admission was lost; retry is pending or the
 *                    new socket is awaiting admission. Consumers use this to
 *                    show a "Reconnecting…" indicator.
 */
export type WsStatus = "connecting" | "connected" | "reconnecting" | "access-denied";
export type WsAccessOutcome = { code: string; message: string } | null;

const WS_RECONNECT_BASE_MS = 1_000;
const WS_RECONNECT_CAP_MS = 30_000;
const WS_RECONNECT_JITTER_MS = 500;
const WS_BUFFER_MAX = 20;
// Unlike transport silence, admission must finish even when pongs keep arriving.
const WS_ADMISSION_TIMEOUT_MS = 15_000;

// Client sends an application-level ping every 25 s on idle connections.
// The server echoes { type: "pong" } which resets the silence timer.
const WS_PING_INTERVAL_MS = 25_000;
// If no message of any kind arrives within this window the connection is
// considered dead and the socket is closed to trigger a reconnect.
const WS_SILENCE_TIMEOUT_MS = 45_000;

export function useSessionWebSocket(
  sessionId: number | null,
  onMessage?: MessageHandler,
  userInfo?: { userId: string; username: string },
) {
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout>>();
  const reconnectDelayRef = useRef(WS_RECONNECT_BASE_MS);
  const pendingBufferRef = useRef<string[]>([]);
  const hasEverConnectedRef = useRef(false);
  const admittedSocketRef = useRef<WebSocket | null>(null);
  const clearConnectionTimersRef = useRef<(() => void) | null>(null);
  const sessionIdRef = useRef(sessionId);
  sessionIdRef.current = sessionId;

  // Two-level reconnect guard:
  //
  // 1. connectionIdRef (primary) – incremented both in connect() AND in the
  //    effect cleanup. Each WebSocket closure captures its own snapshot (myId).
  //    The onclose handler returns early if myId !== connectionIdRef.current,
  //    meaning either a newer connection is already active OR the cleanup has
  //    already run (including the case where sessionId just became null, where
  //    the new effect calls connect() which early-returns without incrementing
  //    the counter — but the cleanup already incremented it, so the old onclose
  //    is still invalidated).
  //
  // 2. shouldReconnectRef (secondary) – set to false on intentional teardown.
  //    Belt-and-suspenders safety net; useful in edge cases where the primary
  //    guard could theoretically collide (counter overflow on very long sessions).
  const connectionIdRef = useRef(0);
  const shouldReconnectRef = useRef(true);

  // Stable refs for callbacks and user info — updated every render so the
  // connect callback always reads the latest values without those values
  // appearing in the effect dependency array (which would trigger reconnects
  // every time the parent re-renders with a new function or object literal).
  const onMessageRef = useRef(onMessage);
  const userInfoRef = useRef(userInfo);
  onMessageRef.current = onMessage;
  userInfoRef.current = userInfo;

  const [wsStatus, setWsStatus] = useState<WsStatus>("connecting");
  const [accessOutcome, setAccessOutcome] = useState<WsAccessOutcome>(null);
  const [reconnectDelayMs, setReconnectDelayMs] = useState<number | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshingTimerRef = useRef<ReturnType<typeof setTimeout>>();

  const safeSend = useCallback((data: string) => {
    if (!sessionId || sessionIdRef.current !== sessionId || !shouldReconnectRef.current) return;
    const ws = wsRef.current;
    if (ws && admittedSocketRef.current === ws && ws.readyState === WebSocket.OPEN) {
      ws.send(data);
    } else {
      if (pendingBufferRef.current.length < WS_BUFFER_MAX) {
        pendingBufferRef.current.push(data);
      }
    }
  }, [sessionId]);

  // connect is keyed only on sessionId (and the stable safeSend). Callbacks
  // (onMessage, userInfo) are read from refs so they never cause reconnects.
  const connect = useCallback(() => {
    if (!sessionId || sessionIdRef.current !== sessionId || !shouldReconnectRef.current) return;

    // Capture a connection-specific ID so this socket's onclose can detect
    // whether it has been superseded by cleanup or a newer connection.
    const myId = ++connectionIdRef.current;
    clearConnectionTimersRef.current?.();
    clearTimeout(refreshingTimerRef.current);
    setIsRefreshing(false);
    admittedSocketRef.current = null;
    wsRef.current?.close();
    clearTimeout(reconnectTimerRef.current);
    setWsStatus(hasEverConnectedRef.current ? "reconnecting" : "connecting");
    setReconnectDelayMs(null);

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const guest = currentGuestIdentity();
    const ws = new WebSocket(`${protocol}//${window.location.host}/ws${guest ? `?guestIdentity=${encodeURIComponent(guest.id)}` : ""}`);
    wsRef.current = ws;
    let closed = false;
    let admitted = false;
    const isCurrent = () => !closed && shouldReconnectRef.current &&
      myId === connectionIdRef.current && sessionIdRef.current === sessionId &&
      wsRef.current === ws;

    // Silence-detection: close the socket if no message arrives for
    // WS_SILENCE_TIMEOUT_MS. The browser WebSocket API cannot observe native
    // ping/pong frames, so the client sends application-level pings every
    // WS_PING_INTERVAL_MS; the server echoes a "pong" which resets this timer.
    // Any other inbound message also resets the timer.
    let silenceTimer: ReturnType<typeof setTimeout> | null = null;
    let pingInterval: ReturnType<typeof setInterval> | null = null;
    let admissionTimer: ReturnType<typeof setTimeout> | null = null;

    const clearHeartbeat = () => {
      if (silenceTimer !== null) { clearTimeout(silenceTimer); silenceTimer = null; }
      if (pingInterval !== null) { clearInterval(pingInterval); pingInterval = null; }
      if (admissionTimer !== null) { clearTimeout(admissionTimer); admissionTimer = null; }
    };
    clearConnectionTimersRef.current = clearHeartbeat;
    admissionTimer = setTimeout(() => {
      if (isCurrent() && !admitted) {
        clearHeartbeat();
        ws.close();
      }
    }, WS_ADMISSION_TIMEOUT_MS);

    const resetSilenceTimer = () => {
      if (silenceTimer !== null) clearTimeout(silenceTimer);
      silenceTimer = setTimeout(() => {
        // No message received within the silence window — the connection is
        // likely dead. Close the socket so the existing onclose → reconnect
        // path fires and the "Retry now" UI is shown.
        if (isCurrent()) ws.close();
      }, WS_SILENCE_TIMEOUT_MS);
    };

    ws.onopen = () => {
      if (!isCurrent() || ws.readyState !== WebSocket.OPEN) return;
      // Send join first so the server registers room membership before any
      // buffered messages arrive — buffered messages may require room context.
      // Read userInfo from the ref to avoid stale closures.
      const ui = userInfoRef.current;
      ws.send(JSON.stringify({ type: "join", sessionId, userId: ui?.userId, username: ui?.username }));

      // Start silence detection. Reset the timer on open so we don't fire
      // immediately for sessions where the server sends no early messages.
      resetSilenceTimer();

      // Send application-level pings so the server can echo pongs even on
      // completely idle sessions, keeping the silence timer from firing
      // spuriously.
      pingInterval = setInterval(() => {
        if (isCurrent() && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, WS_PING_INTERVAL_MS);
    };

    ws.onmessage = (event) => {
      if (!isCurrent() || ws.readyState !== WebSocket.OPEN) return;
      // Any inbound message proves the connection is alive — reset the timer.
      resetSilenceTimer();

      try {
        const msg = JSON.parse(event.data);
        if (msg.type === "auth_expired") {
          shouldReconnectRef.current = false;
          admittedSocketRef.current = null;
          clearHeartbeat();
          clearTimeout(reconnectTimerRef.current);
          clearTimeout(refreshingTimerRef.current);
          pendingBufferRef.current = [];
          ws.close();
          window.location.assign(`${import.meta.env.BASE_URL.replace(/\/$/, "")}/sign-in`);
          return;
        }
        if (msg.type === "authorization_changed") {
          if (currentGuestIdentity()) window.dispatchEvent(new CustomEvent(GUEST_ACCESS_EVENT, { detail: msg.message }));
          const code = typeof msg.outcome === "string" ? msg.outcome : "identity_changed";
          const message = typeof msg.message === "string"
            ? msg.message
            : "Your access to this session changed.";
          setAccessOutcome({ code, message });
          admittedSocketRef.current = null;
          clearHeartbeat();
          clearTimeout(refreshingTimerRef.current);
          setIsRefreshing(false);
          queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString()] });
          queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "collaborators"] });

          const terminal = new Set([
            "account_rejected",
            "approval_removed",
            "rejected_users_cleared",
            "pending",
            "rejected",
            "denied_join",
            "removed_collaborator",
            "identity_changed",
          ]);
          if (terminal.has(code)) {
            shouldReconnectRef.current = false;
            clearTimeout(reconnectTimerRef.current);
            pendingBufferRef.current = [];
            setWsStatus("access-denied");
            setReconnectDelayMs(null);
          }
          onMessageRef.current?.(msg);
          if (ws.readyState === WebSocket.OPEN) ws.close(1008, message);
          return;
        }
        // pong is only a heartbeat acknowledgement; no further processing needed.
        if (msg.type === "pong") return;
        if (msg.type === "joined") {
          if (admitted || msg.sessionId !== sessionId) return;
          admitted = true;
          admittedSocketRef.current = ws;
          if (admissionTimer !== null) { clearTimeout(admissionTimer); admissionTimer = null; }
          const isReconnect = hasEverConnectedRef.current;
          hasEverConnectedRef.current = true;
          reconnectDelayRef.current = WS_RECONNECT_BASE_MS;
          setWsStatus("connected");
          setReconnectDelayMs(null);
          setAccessOutcome(null);
          // Only readmission refreshes caches; opening a transport proves no access.
          if (isReconnect) {
            const key = ["/api/sessions", sessionId.toString()];
            queryClient.invalidateQueries({ queryKey: key });
            for (const entity of ["collaborators", "entries", "photos", "pins", "incomplete-pins"]) {
              queryClient.invalidateQueries({ queryKey: [...key, entity] });
            }
            clearTimeout(refreshingTimerRef.current);
            setIsRefreshing(true);
            refreshingTimerRef.current = setTimeout(() => {
              if (isCurrent()) setIsRefreshing(false);
            }, 2_000);
          }
          const buffered = pendingBufferRef.current.splice(0);
          for (const message of buffered) safeSend(message);
          return;
        }
        // Room-dependent frames cannot synchronize state before admission.
        if (!admitted) return;
        if (msg.type === "sync") {
          const sid = msg.sessionId?.toString() || sessionId.toString();
          if (msg.entity === "entries") {
            queryClient.invalidateQueries({ queryKey: ["/api/sessions", sid, "entries"] });
          } else if (msg.entity === "photos") {
            queryClient.invalidateQueries({ queryKey: ["/api/sessions", sid, "photos"] });
          } else if (msg.entity === "pins") {
            queryClient.invalidateQueries({ queryKey: ["/api/sessions", sid, "pins"] });
            queryClient.invalidateQueries({ queryKey: ["/api/sessions", sid, "incomplete-pins"] });
          } else if (msg.entity === "scan_results") {
            queryClient.invalidateQueries({ queryKey: ["/api/sessions", sid, "scan-results"] });
          } else if (msg.entity === "review-responses" && sid === sessionId.toString()) {
            queryClient.invalidateQueries({ queryKey: ["/api/sessions", sid, "review-responses"] });
          }
        } else if (msg.type === "comment") {
          queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "comments"] });
        } else if (msg.type === "activity") {
          queryClient.invalidateQueries({ queryKey: ["/api/sessions", sessionId.toString(), "activity"] });
        }
        // Read handler from ref so parent can swap it without causing reconnects.
        onMessageRef.current?.(msg);
      } catch {}
    };

    ws.onclose = () => {
      clearHeartbeat();
      if (closed) return;
      closed = true;
      // Primary guard: if the cleanup has already run (or a newer connection is
      // active), this onclose belongs to a superseded socket — do nothing.
      // The cleanup always increments connectionIdRef, so any onclose that fires
      // after cleanup will see myId !== connectionIdRef.current even when the
      // next effect calls connect() with sessionId=null (early return, no
      // further increment).
      if (myId !== connectionIdRef.current || sessionIdRef.current !== sessionId) return;
      admittedSocketRef.current = null;
      wsRef.current = null;
      clearTimeout(refreshingTimerRef.current);
      setIsRefreshing(false);
      // Secondary guard: explicit intentional teardown signal.
      if (!shouldReconnectRef.current) return;

      const jitter = (Math.random() * 2 - 1) * WS_RECONNECT_JITTER_MS;
      const delay = Math.min(reconnectDelayRef.current + jitter, WS_RECONNECT_CAP_MS);
      reconnectDelayRef.current = Math.min(reconnectDelayRef.current * 2, WS_RECONNECT_CAP_MS);
      const actualDelay = Math.max(delay, WS_RECONNECT_BASE_MS);
      if (hasEverConnectedRef.current) {
        setWsStatus("reconnecting");
        setReconnectDelayMs(actualDelay);
      }
      reconnectTimerRef.current = setTimeout(connect, actualDelay);
    };

    ws.onerror = () => {
      if (isCurrent()) ws.close();
    };
  }, [sessionId, safeSend]);

  useEffect(() => {
    shouldReconnectRef.current = true;
    hasEverConnectedRef.current = false;
    reconnectDelayRef.current = WS_RECONNECT_BASE_MS;
    pendingBufferRef.current = [];
    setWsStatus("connecting");
    setAccessOutcome(null);
    setReconnectDelayMs(null);
    setIsRefreshing(false);
    connect();
    return () => {
      // Increment the connection ID *before* closing so that the async onclose
      // event from the socket we're about to close will always see a stale myId,
      // regardless of whether the next render calls connect() with a new session
      // or with sessionId=null (where connect() early-returns without
      // incrementing the counter itself).
      connectionIdRef.current++;
      shouldReconnectRef.current = false;
      clearTimeout(reconnectTimerRef.current);
      clearTimeout(refreshingTimerRef.current);
      clearConnectionTimersRef.current?.();
      clearConnectionTimersRef.current = null;
      admittedSocketRef.current = null;
      pendingBufferRef.current = [];
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [connect]);

  const sendMessage = useCallback((data: object) => {
    safeSend(JSON.stringify(data));
  }, [safeSend]);

  const forceReconnect = useCallback(() => {
    if (!shouldReconnectRef.current) return;
    clearTimeout(reconnectTimerRef.current);
    connect();
  }, [connect]);

  return {
    wsRef,
    sendMessage,
    wsStatus,
    reconnectDelayMs,
    forceReconnect,
    isRefreshing,
    accessOutcome,
  };
}
