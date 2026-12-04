import { test, expect, createSessionViaApi, createEntryViaApi } from "./fixtures";
import { openReviewSocket, secondReviewClient, socketBarrier, socketState } from "./review-sync-fixtures";

test("R2 review invalidation stays session scoped and excludes unadmitted and revoked clients", async ({
  page, browser, request, secondApprovedIdentity,
}) => {
  test.setTimeout(90_000);
  const session = await createSessionViaApi(request, `Review admission ${Date.now()}`);
  const other = await createSessionViaApi(request, `Other admission ${Date.now()}`);
  const entry = await createEntryViaApi(request, session.id);
  const added = await request.post(`/api/sessions/${session.id}/collaborators`, {
    data: { username: secondApprovedIdentity.userId, role: "editor" },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const membership = await added.json() as { id: number };
  const editor = await secondReviewClient(browser, secondApprovedIdentity);
  try {
    // A page need not navigate into a session to open the actual cookie-authenticated socket.
    await Promise.all([
      openReviewSocket(page, "member", session.id),
      openReviewSocket(page, "other", other.id),
      openReviewSocket(page, "unadmitted", null),
      openReviewSocket(editor.page, "revocable", session.id),
    ]);
    const endpoint = `/api/sessions/${session.id}/review-responses`;
    const save = () => request.post(endpoint, { data: {
      entryId: entry.id, verdict: "flagged", flagReason: "Protected reason must never be broadcast",
    } });
    expect((await save()).ok()).toBe(true);
    await expect.poll(async () => (await socketState(page, "member")).reviews).toEqual([
      { type: "sync", entity: "review-responses", sessionId: session.id },
    ]);
    await expect.poll(async () => (await socketState(editor.page, "revocable")).reviews.length).toBe(1);
    for (const key of ["other", "unadmitted"]) {
      await socketBarrier(page, key);
      expect((await socketState(page, key)).reviews).toEqual([]);
    }
    const removed = await request.delete(`/api/sessions/${session.id}/collaborators/${membership.id}`);
    expect(removed.ok(), await removed.text()).toBe(true);
    await expect.poll(async () => (await socketState(editor.page, "revocable")).closed).toBe(true);
    await openReviewSocket(editor.page, "denied", null);
    await editor.page.evaluate(sessionId => {
      (window as any).__reviewProbes.denied.socket.send(JSON.stringify({ type: "join", sessionId }));
    }, session.id);
    await expect.poll(async () => (await socketState(editor.page, "denied")).closed).toBe(true);
    for (const [method, suffix, data] of [
      ["POST", "", { entryId: entry.id, verdict: "approved" }],
      ["DELETE", `/${entry.id}`, undefined],
      ["POST", "/resolve", { entryId: entry.id }],
    ] as const) {
      const denied = await editor.context.request.fetch(endpoint + suffix, { method, data });
      expect(denied.status()).toBe(404);
    }
    const malformed = await request.post(endpoint, { data: { entryId: entry.id, verdict: "invalid" } });
    expect(malformed.status()).toBe(400);
    await socketBarrier(page, "member");
    expect((await socketState(page, "member")).reviews).toHaveLength(1);
    expect((await save()).ok()).toBe(true);
    await expect.poll(async () => (await socketState(page, "member")).reviews.length).toBe(2);
    expect((await socketState(editor.page, "revocable")).reviews).toHaveLength(1);
    expect((await socketState(editor.page, "denied")).reviews).toEqual([]);
    for (const key of ["other", "unadmitted"]) {
      await socketBarrier(page, key);
      expect((await socketState(page, key)).reviews).toEqual([]);
    }
  } finally {
    await editor.context.close();
    await page.evaluate(() => Object.values((window as any).__reviewProbes ?? {})
      .forEach((probe: any) => probe.socket.close()));
  }
});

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
