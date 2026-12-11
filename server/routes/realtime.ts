import { WebSocket } from "ws";
import {
  evictAllSessionSockets as evictAllSessionSocketsFromRoom,
  evictSessionUserSockets as evictSessionUserSocketsFromRoom,
  evictUserSockets as evictUserSocketsFromRooms,
  RealtimeAuthorizationTracker,
  broadcastRealtimeRoom,
  type AuthorizationChangeOutcome,
} from "../realtime-authorization";

export const sessionRooms = new Map<number, Set<WebSocket>>();
export const wsUserMap = new Map<WebSocket, {
  sessionId: number | null;
  userId: string | null;
  username: string | null;
  role: string | null;
  revoked?: boolean;
}>();
export const realtimeAuthorization = new RealtimeAuthorizationTracker();

export function evictSessionUserSockets(
  sessionId: number,
  userId: string,
  reason: string,
  outcome: AuthorizationChangeOutcome = "removed_collaborator",
): void {
  realtimeAuthorization.invalidate(sessionId);
  evictSessionUserSocketsFromRoom(
    sessionRooms,
    wsUserMap,
    sessionId,
    userId,
    WebSocket.OPEN,
    reason,
    outcome,
  );
  broadcastPresence(sessionId);
}

export function evictAllSessionSockets(sessionId: number, reason: string): void {
  realtimeAuthorization.invalidate(sessionId);
  evictAllSessionSocketsFromRoom(sessionRooms, wsUserMap, sessionId, WebSocket.OPEN, reason);
}

export function evictUserSockets(userId: string, outcome: AuthorizationChangeOutcome): void {
  const reasonByOutcome: Record<string, string> = {
    account_rejected: "Account access rejected",
    approval_removed: "Account approval removed",
    rejected_users_cleared: "Account access changed",
  };
  const affectedSessionIds = new Set(
    [...wsUserMap.values()]
      .filter((info) => info.userId === userId && info.sessionId !== null)
      .map((info) => info.sessionId as number),
  );
  evictUserSocketsFromRooms(
    sessionRooms,
    wsUserMap,
    userId,
    WebSocket.OPEN,
    reasonByOutcome[outcome] || "Authorization changed",
    outcome,
  );
  for (const sessionId of affectedSessionIds) broadcastPresence(sessionId);
}

export function broadcastToSession(sessionId: number, message: any, excludeWs?: WebSocket): void {
  broadcastRealtimeRoom(sessionRooms, sessionId, message, WebSocket.OPEN, excludeWs);
}

export function broadcastToSessionOwners(sessionId: number, message: any, excludeWs?: WebSocket): void {
  const room = sessionRooms.get(sessionId);
  if (!room) return;
  const data = JSON.stringify(message);
  for (const ws of room) {
    if (ws !== excludeWs && ws.readyState === WebSocket.OPEN) {
      const info = wsUserMap.get(ws);
      if (info?.role === "owner") ws.send(data);
    }
  }
}

export function getOnlineUsers(sessionId: number): { userId: string; username: string }[] {
  const users: { userId: string; username: string }[] = [];
  const seen = new Set<string>();
  for (const [ws, info] of wsUserMap) {
    if (info.sessionId === sessionId && info.userId && ws.readyState === WebSocket.OPEN && !seen.has(info.userId)) {
      seen.add(info.userId);
      users.push({ userId: info.userId, username: info.username || info.userId });
    }
  }
  return users;
}

export function broadcastPresence(sessionId: number): void {
  const users = getOnlineUsers(sessionId);
  const room = sessionRooms.get(sessionId);
  if (!room) return;
  const data = JSON.stringify({ type: "presence", users });
  for (const ws of room) {
    if (ws.readyState === WebSocket.OPEN) ws.send(data);
  }
}
