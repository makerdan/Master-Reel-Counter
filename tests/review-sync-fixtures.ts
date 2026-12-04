import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { parsePublishableKey } from "@clerk/shared/keys";
import type { Browser, Page } from "@playwright/test";
import { BASE_URL, expect } from "./fixtures";

export async function secondReviewClient(browser: Browser, identity: { email: string; userId: string }) {
  const context = await browser.newContext({
    baseURL: BASE_URL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { "x-replit-e2e": "1" }, viewport: { width: 1280, height: 900 },
  });
  try {
    const frontendApiUrl = parsePublishableKey(process.env.VITE_CLERK_PUBLISHABLE_KEY)?.frontendApi;
    if (!frontendApiUrl) throw new Error("Review sync requires a valid Clerk publishable key");
    await setupClerkTestingToken({ context, options: { frontendApiUrl } });
    const page = await context.newPage();
    await page.goto("/sign-in");
    await clerk.signIn({ page, emailAddress: identity.email });
    const result = await context.request.get("/api/auth/user");
    expect(result.status()).toBe(200);
    expect((await result.json()).id).toBe(identity.userId);
    return { context, page };
  } catch (error) {
    await context.close();
    throw error;
  }
}

export function observeReview(page: Page, sessionId: number) {
  const state = { reads: 0, events: 0, joins: 0, navigations: 0, badReads: [] as number[], badEvents: 0 };
  page.on("response", response => {
    if (new URL(response.url()).pathname === `/api/sessions/${sessionId}/review-responses`
      && response.request().method() === "GET") {
      if (response.status() === 200) state.reads++;
      else state.badReads.push(response.status());
    }
  });
  page.on("framenavigated", frame => { if (frame === page.mainFrame()) state.navigations++; });
  page.on("websocket", socket => socket.on("framereceived", ({ payload }) => {
    const frame = JSON.parse(String(payload));
    if (frame.type === "joined" && frame.sessionId === sessionId) state.joins++;
    if (frame.type === "sync" && frame.entity === "review-responses") {
      if (frame.sessionId !== sessionId ||
        Object.keys(frame).sort().join(",") !== "entity,sessionId,type") state.badEvents++;
      state.events++;
    }
  }));
  return state;
}

// Retain only real application sockets, never Vite's development connection.
// A controlled outgoing join barrier can delay readmission without taking HTTP
// offline (which would independently refetch queries on the online event).
export async function trackNativeSockets(page: Page) {
  await page.addInitScript(() => {
    const sockets: WebSocket[] = [];
    (window as any).__reviewSockets = sockets;
    (window as any).__reviewHoldAdmission = false;
    const heldJoins: Array<() => void> = [];
    (window as any).__reviewReleaseAdmission = () => {
      (window as any).__reviewHoldAdmission = false;
      for (const send of heldJoins.splice(0)) send();
    };
    const NativeSocket = window.WebSocket;
    window.WebSocket = new Proxy(NativeSocket, {
      construct(Target, args) {
        const socket = new Target(...args as [string, (string | string[])?]);
        if (new URL(String(args[0]), location.href).pathname === "/ws") {
          sockets.push(socket);
          const send = socket.send.bind(socket);
          socket.send = data => {
            if ((window as any).__reviewHoldAdmission && typeof data === "string" &&
              JSON.parse(data).type === "join") {
              heldJoins.push(() => { if (socket.readyState === WebSocket.OPEN) send(data); });
            } else send(data);
          };
        }
        return socket;
      },
    });
    (window as any).__reviewFocusChanges = 0;
    for (const name of ["focus", "blur", "visibilitychange"]) {
      window.addEventListener(name, () => { (window as any).__reviewFocusChanges++; });
    }
  });
}

export async function openReviewSocket(page: Page, key: string, sessionId: number | null) {
  await page.evaluate(({ key, sessionId }) => {
    const registry = (window as any).__reviewProbes ??= {};
    const socket = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`);
    const state = { socket, frames: [] as any[], closed: false, pongs: 0 };
    registry[key] = state;
    socket.onopen = () => {
      if (sessionId !== null) socket.send(JSON.stringify({ type: "join", sessionId }));
      socket.send(JSON.stringify({ type: "ping" }));
    };
    socket.onmessage = event => {
      const message = JSON.parse(event.data);
      state.frames.push(message);
      if (message.type === "pong") state.pongs++;
    };
    socket.onclose = () => { state.closed = true; };
  }, { key, sessionId });
  await expect.poll(() => socketState(page, key)).toMatchObject(sessionId === null
    ? { pongs: 1 } : { joined: true });
}

export async function socketState(page: Page, key: string) {
  return page.evaluate(key => {
    const state = (window as any).__reviewProbes[key];
    return {
      joined: state.frames.some((frame: any) => frame.type === "joined"),
      closed: state.closed, pongs: state.pongs,
      reviews: state.frames.filter((frame: any) => frame.type === "sync" && frame.entity === "review-responses"),
    };
  }, key);
}

export async function socketBarrier(page: Page, key: string) {
  const before = (await socketState(page, key)).pongs;
  await page.evaluate(key => (window as any).__reviewProbes[key].socket.send(JSON.stringify({ type: "ping" })), key);
  await expect.poll(async () => (await socketState(page, key)).pongs).toBeGreaterThan(before);
}
