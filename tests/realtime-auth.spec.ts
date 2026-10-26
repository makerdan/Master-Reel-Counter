import { test, expect, createSessionViaApi } from "./fixtures";

test("real signed-in session cookie reaches realtime room admission", async ({
  page, request, cleanupIds,
}) => {
  const session = await createSessionViaApi(request, `Realtime admission ${Date.now()}`);
  cleanupIds.push(session.id);
  const identityResponse = await request.get("/api/auth/user");
  expect(identityResponse.status()).toBe(200);
  const identity = await identityResponse.json();
  // The automatic fixture has refreshed a real disposable Clerk session.
  // No routeWebSocket, token/header injection, or auth-adapter replacement.
  const result = await page.evaluate(async (sessionId) => {
    return new Promise<{
      joined: number[]; presentIds: string[]; pong: boolean;
      closeCode?: number; timedOut: boolean;
    }>((resolve) => {
      const socket = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`);
      const result = { joined: [] as number[], presentIds: [] as string[], pong: false, timedOut: false };
      let finished = false;
      const finish = (closeCode?: number) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        socket.close();
        resolve({ ...result, closeCode });
      };
      const timer = setTimeout(() => {
        result.timedOut = true;
        finish();
      }, 15000);
      socket.onopen = () => {
        socket.send(JSON.stringify({ type: "join", sessionId }));
        socket.send(JSON.stringify({ type: "ping" }));
      };
      socket.onmessage = (event) => {
        const message = JSON.parse(event.data);
        if (message.type === "joined") result.joined.push(message.sessionId);
        if (message.type === "presence") result.presentIds = message.users.map((u: { userId: string }) => u.userId);
        if (message.type === "pong") result.pong = true;
        if (result.joined.length && result.presentIds.length && result.pong) finish();
      };
      socket.onclose = (event) => finish(event.code);
      socket.onerror = () => finish(1006);
    });
  }, session.id);
  expect(result.timedOut).toBe(false);
  expect(result.closeCode).toBeUndefined();
  expect(result.joined).toEqual([session.id]);
  expect(result.presentIds).toContain(identity.id);
  expect(result.pong).toBe(true);
});
