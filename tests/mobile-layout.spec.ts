/**
 * @feature mobile
 * Guards status indicators at 390×844 (iPhone 14-class viewport):
 *   1. Offline pending-count badge renders with a non-zero count.
 *   2. WS reconnect countdown banner (text-ws-reconnecting-mobile) renders when
 *      wsStatus=reconnecting (browser online, WS dropped).
 */
import { test, expect, createEntryViaApi, createSessionViaApi, uploadTestPhoto } from "./fixtures";
import type { Page } from "@playwright/test";
import { initializeOfflineQueueSchema } from "./helpers/offline-queue-database";
import {
  mobileInputMetrics, assertMobileInputFit, mobileInputVisibleInk, assertCompleteMobileGlyphs,
} from "./helpers/mobile-input-visibility";

async function dispatchTouchGesture(
  page: Page,
  selector: string,
  deltaX: number,
  deltaY: number,
) {
  await page.locator(selector).evaluate((element, delta) => {
    const target = element;
    const makeTouch = (x: number, y: number) => new Touch({
      identifier: 1,
      target,
      clientX: x,
      clientY: y,
    });
    const start = makeTouch(120, 40);
    target.dispatchEvent(new TouchEvent("touchstart", {
      bubbles: true,
      cancelable: true,
      touches: [start],
      changedTouches: [start],
    }));
    const end = makeTouch(120 + delta.x, 40 + delta.y);
    target.dispatchEvent(new TouchEvent("touchmove", {
      bubbles: true,
      cancelable: true,
      touches: [end],
      changedTouches: [end],
    }));
    target.dispatchEvent(new TouchEvent("touchend", {
      bubbles: true,
      cancelable: true,
      touches: [],
      changedTouches: [end],
    }));
  }, { x: deltaX, y: deltaY });
}

async function floorLabelMetrics(page: Page) {
  return page.getByTestId("checkbox-on-floor").evaluate((label) => {
    const text = label.querySelector("span");
    const checkbox = label.querySelector('[role="checkbox"]');
    const receiving = document.querySelector('[data-testid="checkbox-receiving"]');
    if (!text || !checkbox || !receiving) throw new Error("Missing floor-label controls");
    const range = document.createRange();
    range.selectNodeContents(text);
    const rect = (element: Element) => {
      const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
      return { left, right, top, bottom, width, height };
    };
    const textBounds = range.getBoundingClientRect();
    const textRect = rect(text);
    const labelRect = rect(label);
    const intersects = (a: DOMRect, b: DOMRect) =>
      Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
      Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top);
    const form = label.closest("form");
    if (!form) throw new Error("Missing capture form");
    const intersectingControls = Array.from(form.querySelectorAll("button, input, textarea"))
      .filter(control => !label.contains(control) && control.getBoundingClientRect().width > 0)
      .filter(control => intersects(label.getBoundingClientRect(), control.getBoundingClientRect()))
      .map(control => control.getAttribute("data-testid") || control.getAttribute("role") || control.tagName);
    return {
      text: text.textContent,
      fontSize: getComputedStyle(text).fontSize,
      // Range rectangles measure actual text lines, not a fixed-height wrapper.
      lines: new Set(Array.from(range.getClientRects(), line => line.top)).size,
      textFits: textBounds.left >= textRect.left && textBounds.right <= textRect.right + 0.5 &&
        textBounds.top >= textRect.top && textBounds.bottom <= textRect.bottom + 0.5 &&
        textBounds.left >= labelRect.left && textBounds.right <= labelRect.right + 0.5 &&
        textBounds.left >= 0 && textBounds.right <= document.documentElement.clientWidth,
      textClearsCheckbox: textBounds.left >= checkbox.getBoundingClientRect().right,
      checkbox: rect(checkbox),
      receiving: rect(receiving),
      label: labelRect,
      intersectingControls,
      pageWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
      viewportWidth: document.documentElement.clientWidth,
    };
  });
}

for (const browserMode of ["desktop", "touch @mobile-image-orientation"]) {
test.describe(`floor label regression ${browserMode}`, () => {
  test("Receiving restores the configured aisle when settings arrive late", async ({
    page, request, cleanupIds, hasTouch,
  }) => {
    const session = await createSessionViaApi(request, `Late Receiving settings ${Date.now()}`);
    cleanupIds.push(session.id);
    const identityResponse = await request.get("/api/auth/user");
    expect(identityResponse.ok()).toBe(true);
    const identity = await identityResponse.json() as { id?: unknown };
    expect(typeof identity.id).toBe("string");
    const initialSessionResponse = await request.get(`/api/sessions/${session.id}`);
    expect(initialSessionResponse.ok()).toBe(true);
    const initialSession = await initialSessionResponse.json() as { role: string };
    expect(initialSession.role).toBe("owner");

    let joinedSession = false;
    const authorizationChanges: string[] = [];
    page.on("websocket", socket => {
      socket.on("framereceived", ({ payload }) => {
        const text = typeof payload === "string" ? payload : payload.toString("utf8");
        try {
          const message = JSON.parse(text) as {
            type?: string;
            sessionId?: number;
            outcome?: string;
          };
          if (message.type === "joined" && message.sessionId === session.id) {
            joinedSession = true;
          }
          if (message.type === "authorization_changed" && message.outcome) {
            authorizationChanges.push(message.outcome);
          }
        } catch {
          // Ignore non-JSON websocket frames such as heartbeat payloads.
        }
      });
    });

    let releaseSettings!: () => void;
    let signalSettingsHeld!: () => void;
    const settingsHeld = new Promise<void>(resolve => { signalSettingsHeld = resolve; });
    const settingsRelease = new Promise<void>(resolve => { releaseSettings = resolve; });
    const configuredAisle = "A-77";
    await page.route("**/api/settings", async route => {
      if (route.request().method() !== "GET") return route.continue();
      signalSettingsHeld();
      await settingsRelease;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          defaultAislePrefix: configuredAisle,
          sectionAdvanceStep: 1,
          largerTouchTargets: false,
          photoQuality: 95,
          defaultExportFormat: "csv",
          companyName: null,
          exportFooterText: null,
          defaultUnit: "feet",
        }),
      });
    });

    try {
      await page.goto(`/session/${session.id}`);
      await expect(page.getByTestId("button-export")).toBeVisible();
      await expect.poll(() => joinedSession).toBe(true);
      const welcome = page.getByTestId("dialog-help-onboarding");
      if (await welcome.isVisible()) {
        await welcome.getByRole("button", { name: "Not now", exact: true }).click();
      }
      const toggle = page.getByTestId("button-toggle-mobile");
      await expect(toggle).toBeEnabled();
      await expect(toggle).toHaveText(/^(Mobile Flow|Reel IDs)$/);
      if ((await toggle.textContent())?.trim() === "Mobile Flow") await toggle.click();
      await settingsHeld;

      const aisle = page.getByTestId("input-mobile-aisle");
      const section = page.getByTestId("input-mobile-section");
      const receivingLabel = page.getByTestId("checkbox-receiving");
      const receiving = receivingLabel.getByRole("checkbox");
      const toggleReceiving = async () => {
        if (hasTouch) await receiving.tap();
        else await receiving.click();
      };
      await expect(aisle).toHaveValue("");
      await toggleReceiving();
      await expect(aisle).toHaveValue("Receiving");
      const settingsResponse = page.waitForResponse(response =>
        new URL(response.url()).pathname === "/api/settings" &&
        response.request().method() === "GET");
      releaseSettings();
      const response = await settingsResponse;
      expect(await response.json()).toMatchObject({ defaultAislePrefix: configuredAisle });
      await page.evaluate(() => new Promise<void>(resolve =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      expect(authorizationChanges).toEqual([]);
      const currentSessionResponse = await request.get(`/api/sessions/${session.id}`);
      expect(currentSessionResponse.ok()).toBe(true);
      const currentSession = await currentSessionResponse.json() as { role: string };
      expect(currentSession.role).toBe(initialSession.role);
      await expect(aisle).toHaveValue("Receiving");
      await expect(receiving).toBeChecked();

      for (let cycle = 0; cycle < 2; cycle++) {
        await expect(aisle).toHaveValue("Receiving");
        await expect(receiving).toBeChecked();
        await toggleReceiving();
        await expect(receiving).not.toBeChecked();
        await expect(aisle).toHaveValue(configuredAisle);
        await expect(section).toHaveValue("");
        await toggleReceiving();
        await expect(aisle).toHaveValue("Receiving");
      }
    } finally {
      releaseSettings();
      await page.unroute("**/api/settings");
    }
  });

  for (const width of [320, 390, 1280]) {
    test(`floor label remains horizontal and toggles notes at ${width}px`, async ({
      page, request, cleanupIds, hasTouch,
    }) => {
      await page.setViewportSize({ width, height: 844 });
      const session = await createSessionViaApi(request, `Floor label ${width} ${Date.now()}`);
      cleanupIds.push(session.id);
      await page.goto(`/session/${session.id}`);
      const toggle = page.getByTestId("button-toggle-mobile");
      await expect(toggle).toBeEnabled();
      await expect(toggle).toHaveText(/^(Mobile Flow|Reel IDs)$/);
      if ((await toggle.textContent())?.trim() === "Mobile Flow") await toggle.click();
      await expect(page.getByTestId("header-mobile-flow")).toBeVisible();
      await page.getByTestId("input-mobile-aisle").fill("12");
      await page.getByTestId("input-mobile-section").fill("7");
      const notes = page.getByTestId("input-mobile-capture-notes");
      await notes.fill("Keep this user note.\nThis reel is on the floor in front of aisle 12, section 7.");
      const label = page.getByTestId("checkbox-on-floor");
      const labelText = label.getByText("On Floor, In Front Of", { exact: true });
      const checkbox = label.getByRole("checkbox");
      await expect(labelText).toBeVisible();
      await expect(checkbox).not.toBeChecked();

      const metrics = await floorLabelMetrics(page);
      expect(metrics.text).toBe("On Floor, In Front Of");
      expect(metrics.lines, "full floor label must occupy exactly one text line").toBe(1);
      expect(metrics.fontSize).toBe("14px");
      expect(metrics.textFits, "full label must not be clipped or leave the viewport").toBe(true);
      expect(metrics.textClearsCheckbox, "label text must not intersect its checkbox").toBe(true);
      expect(metrics.checkbox.width).toBe(32);
      expect(metrics.checkbox.height).toBe(32);
      expect(metrics.checkbox.top).toBeGreaterThanOrEqual(metrics.receiving.bottom);
      expect(metrics.label.top).toBeGreaterThanOrEqual(metrics.receiving.bottom);
      expect(metrics.intersectingControls, "floor label must not intersect neighboring controls").toEqual([]);
      expect(metrics.pageWidth, "page must not scroll horizontally").toBe(metrics.viewportWidth);

      // Click/tap the text, not the checkbox: protect the label's hit target too.
      if (hasTouch) await labelText.tap(); else await labelText.click();
      await expect(checkbox).toBeChecked();
      await expect(notes).toHaveValue(
        "Keep this user note.\nThis reel is on the floor in front of aisle 12, section 7.\nThis reel is on the floor in front of aisle 12, section 7.",
      );
      await page.getByTestId("input-mobile-aisle").fill("13");
      await page.getByTestId("input-mobile-section").fill("8");
      await expect(notes).toHaveValue(
        "Keep this user note.\nThis reel is on the floor in front of aisle 12, section 7.\nThis reel is on the floor in front of aisle 13, section 8.",
      );
      if (hasTouch) await labelText.tap(); else await labelText.click();
      await expect(checkbox).not.toBeChecked();
      await expect(notes).toHaveValue(
        "Keep this user note.\nThis reel is on the floor in front of aisle 12, section 7.",
      );

      const damagesLabel = page.getByTestId("checkbox-damages-area");
      const damagesCheckbox = damagesLabel.getByRole("checkbox");
      const damagesText = damagesLabel.getByText("Damages Area", { exact: true });
      await expect(damagesText).toBeVisible();
      if (hasTouch) await damagesText.tap(); else await damagesText.click();
      await expect(damagesCheckbox).toBeChecked();
      if (hasTouch) await damagesText.tap(); else await damagesText.click();
      await expect(damagesCheckbox).not.toBeChecked();
    });
  }

  for (const startingValues of [
    { name: "populated", aisle: "A-12", section: "7" },
    { name: "blank", aisle: "", section: "" },
  ]) {
    test(`Receiving restores ${startingValues.name} aisle and section over repeated toggles`, async ({
      page, request, cleanupIds,
    }) => {
      const session = await createSessionViaApi(request, `Receiving restore ${startingValues.name} ${Date.now()}`);
      cleanupIds.push(session.id);
      await page.goto(`/session/${session.id}`);
      const toggle = page.getByTestId("button-toggle-mobile");
      await expect(toggle).toBeEnabled();
      await expect(toggle).toHaveText(/^(Mobile Flow|Reel IDs)$/);
      if ((await toggle.textContent())?.trim() === "Mobile Flow") await toggle.click();

      const aisle = page.getByTestId("input-mobile-aisle");
      const section = page.getByTestId("input-mobile-section");
      await aisle.fill(startingValues.aisle);
      await section.fill(startingValues.section);
      for (let cycle = 0; cycle < 2; cycle++) {
        await page.getByTestId("checkbox-receiving").click();
        await expect(aisle).toHaveValue("Receiving");
        await expect(section).toHaveValue("");
        await page.getByTestId("checkbox-receiving").click();
        await expect(aisle).toHaveValue(startingValues.aisle);
        await expect(section).toHaveValue(startingValues.section);
      }
    });
  }

  test("old floor-label styling is detected at 320px", async ({ page, request, cleanupIds }) => {
    await page.setViewportSize({ width: 320, height: 844 });
    const session = await createSessionViaApi(request, `Floor label negative control ${Date.now()}`);
    cleanupIds.push(session.id);
    await page.goto(`/session/${session.id}`);
    const toggle = page.getByTestId("button-toggle-mobile");
    await expect(toggle).toBeEnabled();
    await expect(toggle).toHaveText(/^(Mobile Flow|Reel IDs)$/);
    if ((await toggle.textContent())?.trim() === "Mobile Flow") await toggle.click();
    await expect(page.getByTestId("checkbox-on-floor")).toBeVisible();
    expect((await floorLabelMetrics(page)).lines).toBe(1);

    // Recreate only the two old class strings in this disposable browser DOM.
    // Never change production source or relax the positive layout assertions.
    const originalClasses = await page.getByTestId("checkbox-on-floor").evaluate(label => {
      const stack = label.parentElement!;
      const text = label.querySelector("span")!;
      const original = { stack: stack.className, text: text.className };
      stack.classList.remove("w-max", "self-start");
      stack.classList.add("w-full");
      text.classList.remove("whitespace-nowrap");
      return original;
    });
    try {
      const old = await floorLabelMetrics(page);
      expect(old.fontSize).toBe("14px");
      expect(old.lines, "the same one-line measurement must reject old wrapping").toBeGreaterThan(1);
    } finally {
      await page.getByTestId("checkbox-on-floor").evaluate((label, original) => {
        label.parentElement!.className = original.stack;
        label.querySelector("span")!.className = original.text;
      }, originalClasses);
    }
    expect((await floorLabelMetrics(page)).lines).toBe(1);
  });
});
}

type AdmissionSocket = {
  readyState: number;
  createdAt: number;
  sent: Array<Record<string, unknown>>;
  closeCalls: number;
  heartbeats: Array<() => void>;
  open: () => void;
  frame: (message: object) => void;
  staleFrame: (message: object) => void;
  drop: () => void;
  error: () => void;
};
declare global {
  interface Window {
    admissionTest: {
      sockets: AdmissionSocket[];
      state: { wsStatus: string; reconnectDelayMs: number | null; isRefreshing: boolean; accessOutcome: unknown };
      invalidations: string[][];
      send: (data: object) => void;
      retry: () => void;
      savedSend?: (data: object) => void;
      navigate: (sessionId: number | null) => void;
      unmount: () => void;
    };
  }
}

// An isolated browser document mounts the production hook without polling or
// backend auth dependencies. All sockets and callbacks belong to this page.
async function mountAdmissionHarness(page: Page, random = 0.5) {
  await installWebSocketMockCompatibility(page);
  await page.clock.install();
  // Pause before constructing the hook so its deadline starts at this exact time.
  await page.clock.pauseAt(new Date(Date.now() + 1_000));
  await page.route("**/__ws-admission-harness", (route) => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><div id="root"></div><script type="module">
      import React from "/@id/react";
      import ReactDOM from "/@id/react-dom/client";
      import { useSessionWebSocket } from "/src/hooks/use-websocket.ts";
      import { queryClient } from "/src/lib/queryClient.ts";
      Math.random = () => ${random};
      const harness = window.admissionTest = { sockets: [], invalidations: [] };
      class Socket {
        static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
        readyState = 0; sent = []; closeCalls = 0; createdAt = Date.now(); heartbeats = [];
        constructor() { harness.sockets.push(this); }
        send(data) {
          if (this.readyState !== 1) throw new Error("send on closed fixture");
          this.sent.push(JSON.parse(data));
        }
        open() { this.readyState = 1; this.onopen?.(); this.savedMessage = this.onmessage; }
        frame(data) { this.onmessage?.({ data: JSON.stringify(data) }); }
        staleFrame(data) { this.savedMessage?.({ data: JSON.stringify(data) }); }
        close() { this.closeCalls++; this.drop(); }
        drop() { this.readyState = 3; this.onclose?.(); }
        error() { this.onerror?.(); }
      }
      window.WebSocket = Socket;
      // Retain heartbeat callbacks so tests can replay a callback already queued
      // before cancellation, without changing timers in the production hook.
      for (const [method, delay] of [["setTimeout", 45000], ["setInterval", 25000]]) {
        const schedule = window[method].bind(window);
        window[method] = (callback, ms, ...args) => {
          if (ms === delay) harness.sockets.at(-1)?.heartbeats.push(() => callback(...args));
          return schedule(callback, ms, ...args);
        };
      }
      queryClient.invalidateQueries = (options) => {
        harness.invalidations.push(options.queryKey); return Promise.resolve();
      };
      function Fixture() {
        const [sessionId, navigate] = React.useState(41);
        const result = useSessionWebSocket(sessionId);
        harness.state = {
          wsStatus: result.wsStatus, reconnectDelayMs: result.reconnectDelayMs,
          isRefreshing: result.isRefreshing, accessOutcome: result.accessOutcome,
        };
        harness.send = result.sendMessage;
        harness.retry = result.forceReconnect;
        harness.navigate = navigate;
        return React.createElement("output", { id: "status" }, result.wsStatus);
      }
      const root = ReactDOM.createRoot(document.getElementById("root"));
      harness.unmount = () => root.unmount();
      root.render(React.createElement(Fixture));
    </script>`,
  }));
  await page.goto("/__ws-admission-harness");
  await expect.poll(() => page.evaluate(() => window.admissionTest?.sockets.length)).toBe(1);
}

async function installWebSocketMockCompatibility(page: Page) {
  await page.addInitScript(() => {
    // Playwright's routeWebSocket mock (_WebSocketMock) calls URL.parse() internally.
    // URL.parse is only available in Chrome 120+; polyfill it for older Chromium builds.
    if (typeof (URL as unknown as Record<string, unknown>).parse !== "function") {
      (URL as unknown as Record<string, unknown>).parse = (url: string, base?: string) => {
        try { return new URL(url, base); } catch { return null; }
      };
    }
  });
}

test.describe("mobile layout parity @mobile", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("Mobile Flow capture controls have accessible names and Quick Entry state", async ({
    page, request, cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Mobile capture accessibility ${Date.now()}`);
    cleanupIds.push(session.id);
    await page.goto(`/session/${session.id}`);

    await expect(page.getByTestId("button-export")).toBeVisible();
    const welcome = page.getByTestId("dialog-help-onboarding");
    if (await welcome.isVisible()) {
      await welcome.getByRole("button", { name: "Not now", exact: true }).click();
    }
    await expect(welcome).toBeHidden();

    const mobileHeader = page.getByTestId("header-mobile-flow");
    const mobileToggle = page.getByTestId("button-toggle-mobile");
    await expect(mobileToggle).toBeVisible();
    if (!(await mobileHeader.isVisible().catch(() => false))) await mobileToggle.click();
    await expect(mobileHeader).toBeVisible();

    await expect(page.getByText("Aisle:", { exact: true })).toBeVisible();
    await expect(page.getByText("Section:", { exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Aisle:" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Section:" })).toBeVisible();

    const quickEntryToggle = page.getByRole("button", { name: "Toggle Quick Entry panel" });
    const quickEntryPanel = page.getByTestId("mobile-quick-entry-panel");
    await expect(quickEntryToggle).toHaveAttribute("aria-expanded", "false");
    await expect(quickEntryPanel).not.toBeVisible();

    await quickEntryToggle.click();
    await expect(quickEntryToggle).toHaveAttribute("aria-expanded", "true");
    await expect(quickEntryPanel).toBeVisible();

    await page.getByTestId("button-mobile-quick-entry-close").click();
    await expect(quickEntryToggle).toHaveAttribute("aria-expanded", "false");
    await expect(quickEntryPanel).not.toBeVisible();
  });

  test("Quick Entry preserves Receiving sections across queued captures and toggle changes @mobile-image-orientation", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Receiving Quick Entry ${Date.now()}`);
    cleanupIds.push(session.id);
    const settingsResponse = await request.get("/api/settings");
    expect(settingsResponse.ok()).toBe(true);
    const settings = await settingsResponse.json() as { sectionAdvanceStep: number };
    const updateSettings = await request.patch("/api/settings", { data: { sectionAdvanceStep: 3 } });
    expect(updateSettings.ok()).toBe(true);

    try {
      const identityResponse = await request.get("/api/auth/user");
      expect(identityResponse.ok()).toBe(true);
      const identity = await identityResponse.json() as { id: string };
      await page.goto(`/session/${session.id}`);
      await page.evaluate(async ({ sessionId, userId }) => {
        const modulePath = "/src/lib/offlineQueue.ts";
        const queue = await import(/* @vite-ignore */ modulePath);
        await queue.saveToQueue({
          id: "receiving-quick-entry-pending",
          registrationKey: "receiving-quick-entry-pending",
          sessionId,
          userId,
          blob: new Blob(["queued photo"], { type: "image/jpeg" }),
          originalFilename: "queued-receiving.jpg",
          uploadFilename: "queued-receiving.jpg",
          photoQuality: 95,
          aisle: "Receiving",
          section: "012",
          notes: "",
          isReceiving: true,
          isOnFloor: false,
          createdAt: Date.now(),
          inFlight: true,
          claimedAt: Date.now(),
        });
      }, { sessionId: session.id, userId: identity.id });

      const mobileToggle = page.getByTestId("button-toggle-mobile");
      await expect(mobileToggle).toBeEnabled();
      if ((await mobileToggle.textContent())?.trim() === "Mobile Flow") await mobileToggle.click();
      await expect(page.getByTestId("header-mobile-flow")).toBeVisible();
      await page.getByTestId("checkbox-receiving").click();
      await expect(page.getByTestId("input-mobile-aisle")).toHaveValue("Receiving");
      await expect(page.getByTestId("upload-queue-status")).toBeVisible();
      await page.getByTestId("button-mobile-quick-entry-toggle").click();

      const panel = page.getByTestId("mobile-quick-entry-panel");
      const aisle = panel.getByTestId("input-aisle");
      const section = panel.getByTestId("input-section");
      const receiving = panel.getByTestId("checkbox-receiving");
      await expect(receiving).toBeChecked();
      await expect(aisle).toHaveValue("Receiving");
      await expect(section).toHaveValue("015");

      await receiving.click();
      await expect(receiving).not.toBeChecked();
      await expect(aisle).toHaveValue("");
      await expect(section).toHaveValue("");
      await aisle.fill("A-12");
      await section.fill("7");
      await expect(receiving).not.toBeChecked();
      await receiving.click();
      await expect(receiving).toBeChecked();
      await expect(section).toHaveValue("015");
      await receiving.click();
      await expect(receiving).not.toBeChecked();
      await expect(aisle).toHaveValue("A-12");
      await expect(section).toHaveValue("7");
      await receiving.click();
      await expect(receiving).toBeChecked();
      await expect(aisle).toHaveValue("Receiving");
      await expect(section).toHaveValue("015");

      const saved = page.waitForResponse(response =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/api/sessions/${session.id}/entries`);
      await panel.getByTestId("button-save-entry").click();
      const savedResponse = await saved;
      expect(savedResponse.ok()).toBe(true);
      expect(savedResponse.request().postDataJSON()).toMatchObject({
        aisle: "Receiving",
        section: "015",
      });
    } finally {
      const restoreSettings = await request.patch("/api/settings", {
        data: { sectionAdvanceStep: settings.sectionAdvanceStep },
      });
      expect(restoreSettings.ok()).toBe(true);
    }
  });

  for (const width of [320, 359, 360, 375, 393]) {
  test(`Mobile Flow two-digit glyphs remain complete at ${width}px across rotation @mobile-image-orientation`, async ({
    page,
    request,
    cleanupIds,
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width, height: 852 });
    const sess = await createSessionViaApi(request, `Mobile input glyphs ${width} ${Date.now()}`);
    cleanupIds.push(sess.id);

    await page.goto(`/session/${sess.id}`);
    await page.waitForLoadState("domcontentloaded");
    const mobileHeader = page.locator('[data-testid="header-mobile-flow"]');
    const mobileToggle = page.locator('[data-testid="button-toggle-mobile"]');
    await expect(mobileToggle).toBeVisible();
    if (!(await mobileHeader.isVisible().catch(() => false))) {
      await mobileToggle.click();
    }
    await expect(mobileHeader).toBeVisible();

    const aisle = page.locator('[data-testid="input-mobile-aisle"]');
    const section = page.locator('[data-testid="input-mobile-section"]');
    await aisle.fill("04");
    await section.fill("08");
    const surroundingMetrics = () => page.evaluate(() => ({
      labelFontSize: getComputedStyle(document.querySelector("label")!).fontSize,
      cameraFontSize: getComputedStyle(document.querySelector('[data-testid="button-mobile-camera"]')!).fontSize,
      columns: getComputedStyle(document.querySelector('[data-testid="input-mobile-aisle"]')!.closest("form")!)
        .gridTemplateColumns.split(" ").length,
    }));
    const surrounding = await surroundingMetrics();
    expect(surrounding.columns).toBe(3);
    const assertDigits = async (blurred: boolean) => {
      for (const [input, value] of [[aisle, "04"], [section, "08"]] as const) {
        const metrics = await mobileInputMetrics(input);
        assertMobileInputFit(metrics, value);
        if (blurred) {
          expect(metrics.scrollLeft, "no retained horizontal scroll after blur").toBe(0);
          expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth + 1);
        }
        assertCompleteMobileGlyphs(await mobileInputVisibleInk(input));
      }
      expect(await surroundingMetrics()).toEqual(surrounding);
    };
    const blur = () => page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    await blur();
    await assertDigits(true);

    // Calibrate BOTH geometry and painted-ink assertions against the exact old
    // padding, only in this disposable DOM. Restore before the positive matrix.
    if (width === 320) {
      for (const [input, value] of [[aisle, "04"], [section, "08"]] as const) {
        const originalStyle = await input.getAttribute("style");
        await input.evaluate(element => {
          (element as HTMLElement).style.setProperty("padding-left", "12px", "important");
          (element as HTMLElement).style.setProperty("padding-right", "12px", "important");
        });
        try {
          const clipped = await mobileInputMetrics(input);
          expect(() => assertMobileInputFit(clipped, value)).toThrow(/full text must fit/);
          const ink = await mobileInputVisibleInk(input);
          expect(() => assertCompleteMobileGlyphs(ink)).toThrow(/native input must paint/);
        } finally {
          await input.evaluate((element, style) => {
            if (style === null) element.removeAttribute("style");
            else element.setAttribute("style", style);
          }, originalStyle);
        }
      }
      await assertDigits(true);
    }

    for (const focus of [null, aisle, section]) {
      if (focus) await focus.focus(); else await blur();
      for (let cycle = 0; cycle < 2; cycle++) {
        await page.setViewportSize({ width: 852, height: width });
        await assertDigits(!focus);
        await page.setViewportSize({ width, height: 852 });
        await assertDigits(!focus);
      }
      await blur();
      await assertDigits(true);
    }
    for (const [name, input, original, incremented] of [
      ["aisle", aisle, "04", "05"], ["section", section, "08", "09"],
    ] as const) {
      await page.getByTestId(`button-${name}-increment`).click();
      await expect(input).toHaveValue(incremented);
      assertMobileInputFit(await mobileInputMetrics(input), incremented);
      assertCompleteMobileGlyphs(await mobileInputVisibleInk(input));
      await page.getByTestId(`button-${name}-decrement`).click();
      await expect(input).toHaveValue(original);
      await blur();
      await assertDigits(true);
    }
    const chooserPromise = page.waitForEvent("filechooser");
    await page.getByTestId("button-mobile-camera").click();
    await (await chooserPromise).setFiles([]);
    // Empty chooser plus synthetic foreground events, not physical iOS camera
    // suspension. No photo is selected or uploaded.
    await page.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
      window.dispatchEvent(new Event("focus"));
    });
    await blur();
    await assertDigits(true);
  });
  }

  test("offline pending-count badge is visible on mobile", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(request, `Mobile denied join ${Date.now()}`);
    cleanupIds.push(sess.id);

    await page.goto(`/session/${sess.id}`);
    await page.waitForLoadState("domcontentloaded");
    await expect(
      page.locator('[data-testid="text-session-name"]'),
      "the app identity must settle before testing an identity-scoped queue",
    ).toBeAttached({ timeout: 10_000 });

    const currentUserId = await page.evaluate(async () => {
      const response = await fetch("/api/auth/user", { credentials: "same-origin" });
      if (!response.ok) throw new Error(`Could not resolve current user (${response.status})`);
      return (await response.json()).id as string;
    });
    await initializeOfflineQueueSchema(page);
    await page.evaluate(({ sid, currentUserId }) => {
      return new Promise<void>((resolve, reject) => {
        const req = indexedDB.open("reel-counter-offline");
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("entry-queue", "readwrite");
          tx.objectStore("entry-queue").put({
            id: `mobile-test-${Date.now()}`,
            sessionId: sid,
            userId: currentUserId,
            data: { aisle: "A", section: "1", category: "TEST", footage: 100, reelCount: 1 },
            createdAt: Date.now(),
          });
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      });
    }, { sid: sess.id, currentUserId });

    await page.context().setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline-queue-change")));

    await expect(
      page.locator('[data-testid="network-status-indicator"]'),
      "NetworkStatusIndicator must be visible at 390px",
    ).toBeVisible({ timeout: 8_000 });

    const pendingCount = page.locator('[data-testid="text-pending-count"]');
    await expect(
      pendingCount,
      "text-pending-count badge must render on mobile when there are queued entries",
    ).toBeVisible({ timeout: 5_000 });
    expect(
      parseInt((await pendingCount.textContent()) ?? "0", 10),
      "Pending-count badge should display at least 1 queued item",
    ).toBeGreaterThan(0);

    await page.context().setOffline(false);
    await initializeOfflineQueueSchema(page);
    await page.evaluate(() => {
      return new Promise<void>((resolve, reject) => {
        const req = indexedDB.open("reel-counter-offline");
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("entry-queue", "readwrite");
          tx.objectStore("entry-queue").clear();
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      });
    });
  });

  test("WS reconnect countdown banner is visible on mobile", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(request, `Mobile denied join ${Date.now()}`);

    cleanupIds.push(sess.id);

    await installWebSocketMockCompatibility(page);
    // Explicit client-contract admission, independent of backend authentication.
    let firstConnection = true;
    let admitted = false;
    let closeFirstSocket: (() => Promise<void>) | undefined;
    let sendAdmissionSync: (() => void) | undefined;
    await page.routeWebSocket(/\/ws/, (ws) => {
      if (firstConnection) {
        firstConnection = false;
        closeFirstSocket = () => ws.close({ code: 1011, reason: "test-force-reconnect" });
        sendAdmissionSync = () => ws.send(JSON.stringify({
          type: "sync", entity: "entries", sessionId: sess.id,
        }));
        ws.onMessage((message) => {
          const frame = JSON.parse(String(message));
          if (frame.type === "join") {
            ws.send(JSON.stringify({ type: "joined", sessionId: sess.id }));
            admitted = true;
          }
        });
      }
      else ws.close();
    });

    const isEntriesResponse = (response: import("@playwright/test").Response) =>
      new URL(response.url()).pathname === `/api/sessions/${sess.id}/entries` &&
      response.request().method() === "GET" && response.ok();
    const initialEntries = page.waitForResponse(isEntriesResponse);
    await page.goto(`/session/${sess.id}`);
    await page.waitForLoadState("domcontentloaded");
    await initialEntries;
    await expect.poll(() => admitted).toBe(true);
    // The hook processes room sync only after joined. Observe that refresh to
    // establish browser-side admission, without tracking Vite's unrelated socket.
    const admissionRefresh = page.waitForResponse(isEntriesResponse);
    sendAdmissionSync!();
    await admissionRefresh;

    // A server-originated drop delivers the browser close event without requiring
    // the mock to echo a client-originated close handshake.
    await closeFirstSocket!();

    await expect(
      page.locator('[data-testid="text-ws-reconnecting-mobile"]'),
      "WS reconnect countdown banner must be visible at 390px when wsStatus=reconnecting",
    ).toBeVisible({ timeout: 15_000 });
  });

  test("denied join shows an access outcome without reconnecting", async ({
    page,
    request,
    cleanupIds,
  }) => {
    await installWebSocketMockCompatibility(page);
    const sess = await createSessionViaApi(request, `Mobile denied join ${Date.now()}`);

    cleanupIds.push(sess.id);

    let connectionCount = 0;
    await page.routeWebSocket(/\/ws/, (ws) => {
      connectionCount++;
      ws.onMessage((message) => {
        const parsed = JSON.parse(String(message));
        if (parsed.type === "join") {
          ws.send(JSON.stringify({
            type: "authorization_changed",
            outcome: "denied_join",
            message: "You are not authorized to join this session.",
          }));
        }
      });
    });

    await page.goto(`/session/${sess.id}`);
    await expect(
      page.locator('[data-testid="text-ws-access-outcome"]'),
      "denied joins must expose a stable access outcome",
    ).toContainText("not authorized", { timeout: 10_000 });

    await page.waitForTimeout(1_500);
    expect(connectionCount, "terminal authorization changes must not reconnect").toBe(1);
    await expect(page.locator('[data-testid="text-ws-reconnecting"]')).toHaveCount(0);
  });

  test("Dashboard pull refresh is top-only, reports failure, and supports keyboard refresh", async ({
    page, request,
  }) => {
    const names = Array.from({ length: 8 }, (_, index) => `Pull refresh session ${index} ${Date.now()}`);
    await Promise.all(names.map(name => createSessionViaApi(request, name)));
    let sessionReads = 0;
    let trashSessionReads = 0;
    let trashFolderReads = 0;
    let failNextRead = false;
    await page.route("**/api/sessions?*", async route => {
      if (route.request().method() === "GET") {
        sessionReads++;
        if (new URL(route.request().url()).searchParams.has("trash")) trashSessionReads++;
        if (failNextRead) {
          failNextRead = false;
          await route.fulfill({ status: 503, body: "temporary refresh failure" });
          return;
        }
      }
      await route.continue();
    });
    await page.route("**/api/folders/trash", async route => {
      if (route.request().method() === "GET") trashFolderReads++;
      await route.continue();
    });

    await page.goto("/");
    await expect(page.getByTestId("button-refresh-dashboard")).toBeVisible();
    await expect(page.getByText(names[0], { exact: true })).toBeVisible();
    const initialReads = sessionReads;

    await dispatchTouchGesture(page, '[data-testid="pull-to-refresh-area"]', 0, 100);
    await expect.poll(() => sessionReads).toBeGreaterThan(initialReads);
    const afterTopPull = sessionReads;

    await page.evaluate(() => window.scrollTo(0, 250));
    await dispatchTouchGesture(page, '[data-testid="pull-to-refresh-area"]', 0, 110);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    expect(sessionReads, "a pull from mid-scroll must not refetch sessions").toBe(afterTopPull);

    await page.evaluate(() => window.scrollTo(0, 0));
    await dispatchTouchGesture(page, '[data-testid="input-search-sessions"]', 0, 100);
    expect(sessionReads, "touching and pulling a form control must not refetch sessions").toBe(afterTopPull);

    failNextRead = true;
    await page.getByTestId("button-refresh-dashboard").click();
    await expect(page.getByTestId("text-refresh-error")).toBeVisible();
    await expect(page.getByText(names[0], { exact: true })).toBeVisible();

    const beforeKeyboardRefresh = sessionReads;
    const refreshButton = page.getByTestId("button-refresh-dashboard");
    await refreshButton.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => sessionReads).toBeGreaterThan(beforeKeyboardRefresh);

    const beforeTrashSessionRead = trashSessionReads;
    const beforeTrashFolderRead = trashFolderReads;
    await page.getByTestId("button-toggle-trash").click();
    await expect.poll(() => trashSessionReads).toBeGreaterThan(beforeTrashSessionRead);
    await expect.poll(() => trashFolderReads).toBeGreaterThan(beforeTrashFolderRead);
    const beforeTrashRefresh = { sessions: trashSessionReads, folders: trashFolderReads };
    await page.getByTestId("button-refresh-dashboard").click();
    await expect.poll(() => trashSessionReads).toBeGreaterThan(beforeTrashRefresh.sessions);
    await expect.poll(() => trashFolderReads).toBeGreaterThan(beforeTrashRefresh.folders);
  });

  test("Dashboard refresh keeps loaded session pages and includes new sessions", async ({ page, request }) => {
    const seed = await createSessionViaApi(request, `Paged refresh seed ${Date.now()}`);
    const sessionsResponse = await request.get("/api/sessions?limit=50&offset=0");
    expect(sessionsResponse.ok()).toBe(true);
    const sessionsPayload = await sessionsResponse.json() as { sessions: Record<string, unknown>[] };
    const sample = sessionsPayload.sessions.find(session => session.id === seed.id);
    if (!sample) throw new Error("Could not load a dashboard session fixture");

    const pageNames = Array.from({ length: 51 }, (_, index) => `Paged refresh session ${index}`);
    const rows = pageNames.map((name, index) => ({
      ...sample,
      id: 900_000_000 + index,
      name,
    }));
    let pageZeroReads = 0;
    let pageOneReads = 0;
    await page.route("**/api/sessions?*", async route => {
      const url = new URL(route.request().url());
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      const offset = Number(url.searchParams.get("offset") || 0);
      if (offset === 0) pageZeroReads++;
      if (offset === 50) pageOneReads++;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          sessions: rows.slice(offset, offset + 50),
          total: rows.length,
          limit: 50,
          offset,
        }),
      });
    });

    await page.goto("/");
    await expect(page.getByText(pageNames[0], { exact: true })).toBeVisible();
    await expect(page.getByTestId("button-load-more-sessions")).toBeVisible();
    await page.getByTestId("button-load-more-sessions").click();
    await expect(page.getByText(pageNames[50], { exact: true })).toBeVisible();
    const beforeRefresh = { pageZero: pageZeroReads, pageOne: pageOneReads };

    rows.unshift({
      ...sample,
      id: 900_001_000,
      name: "Paged refresh newly added session",
    });
    await page.getByTestId("button-refresh-dashboard").click();
    await expect.poll(() => pageZeroReads).toBeGreaterThan(beforeRefresh.pageZero);
    await expect.poll(() => pageOneReads).toBeGreaterThan(beforeRefresh.pageOne);
    await expect(page.getByText("Paged refresh newly added session", { exact: true })).toBeVisible();
    for (const name of pageNames) {
      await expect(page.getByText(name, { exact: true })).toHaveCount(1);
    }
  });

  test("Stats refresh remains usable and keeps existing content after failure", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 844 });
    let statsReads = 0;
    let failNextRead = false;
    let delayNextRead = false;
    await page.route("**/api/stats", async route => {
      if (route.request().method() === "GET") {
        statsReads++;
        if (failNextRead) {
          failNextRead = false;
          await route.fulfill({ status: 503, body: "temporary stats failure" });
          return;
        }
        if (delayNextRead) {
          delayNextRead = false;
          await new Promise(resolve => setTimeout(resolve, 300));
        }
      }
      await route.continue();
    });
    await page.goto("/stats");
    const refreshButton = page.getByTestId("button-refresh-stats");
    await expect(refreshButton).toBeVisible();
    await expect(page.getByTestId("text-stats-title")).toBeVisible();
    const initialReads = statsReads;
    await refreshButton.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => statsReads).toBeGreaterThan(initialReads);
    await expect(refreshButton).toBeEnabled();

    const beforeOverlapCheck = statsReads;
    delayNextRead = true;
    await page.evaluate(() => {
      const button = document.querySelector<HTMLButtonElement>('[data-testid="button-refresh-stats"]');
      if (!button) throw new Error("Missing Stats refresh control");
      button.click();
      button.click();
    });
    await expect(refreshButton).toBeDisabled();
    await expect(page.getByTestId("pull-to-refresh-area").getByRole("status")).toHaveText("Refreshing…");
    await expect.poll(() => statsReads).toBe(beforeOverlapCheck + 1);
    await expect(refreshButton).toBeEnabled();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.scrollTo(0, 0));
    const beforePull = statsReads;
    await dispatchTouchGesture(page, '[data-testid="pull-to-refresh-area"]', 0, 100);
    await expect.poll(() => statsReads).toBeGreaterThan(beforePull);

    failNextRead = true;
    await refreshButton.click();
    await expect(page.getByTestId("text-refresh-error")).toBeVisible();
    await expect(page.getByTestId("text-stats-title")).toBeVisible();
  });

  test("Flagged refresh preserves active edits and horizontal tab swipes", async ({
    page, request,
  }) => {
    const session = await createSessionViaApi(request, `Flagged pull refresh ${Date.now()}`);
    const photo = await uploadTestPhoto(request, session.id);
    const pinResponse = await request.post(`/api/photos/${photo.id}/pins`, {
      data: { xPercent: 50, yPercent: 50, label: "PULL-1", reelCount: 1 },
    });
    expect(pinResponse.ok()).toBe(true);
    const pin = await pinResponse.json() as { id: number };
    const flagResponse = await request.patch(`/api/pins/${pin.id}/flag`, {
      data: { flagged: true, flagReason: "Refresh test" },
    });
    expect(flagResponse.ok()).toBe(true);

    let flaggedReads = 0;
    let failNextRead = false;
    await page.route(`**/api/sessions/${session.id}/flagged-pins`, async route => {
      if (route.request().method() === "GET") {
        flaggedReads++;
        if (failNextRead) {
          failNextRead = false;
          await route.fulfill({ status: 503, body: "temporary flagged data failure" });
          return;
        }
      }
      await route.continue();
    });
    await page.goto(`/session/${session.id}?tab=flagged`);
    const welcomeDialog = page.getByRole("dialog", { name: "Welcome to Master Reel Counter" });
    if (await welcomeDialog.isVisible()) {
      await welcomeDialog.getByRole("button", { name: "Not now", exact: true }).click();
    }
    await page.getByTestId("button-toggle-mobile").click();
    await expect(page.getByTestId("button-refresh-flagged")).toBeVisible();
    const pinLabel = page.getByTestId(`text-pin-label-mobile-${pin.id}`);
    await expect(pinLabel).toBeVisible();
    const initialReads = flaggedReads;
    await dispatchTouchGesture(page, '[data-testid="pull-to-refresh-area"]', 0, 100);
    await expect.poll(() => flaggedReads).toBeGreaterThan(initialReads);
    const beforeButtonRefresh = flaggedReads;
    const refreshButton = page.getByTestId("button-refresh-flagged");
    await refreshButton.click();
    await expect.poll(() => flaggedReads).toBeGreaterThan(beforeButtonRefresh);
    await expect(refreshButton).toBeEnabled();

    const beforeKeyboardRefresh = flaggedReads;
    await refreshButton.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => flaggedReads).toBeGreaterThan(beforeKeyboardRefresh);
    await expect(refreshButton).toBeEnabled();

    failNextRead = true;
    await refreshButton.click();
    await expect(page.getByTestId("text-refresh-error")).toBeVisible();
    await expect(pinLabel).toBeVisible();

    const editButton = page.locator(
      `[data-testid="button-edit-${pin.id}"]:visible, [data-testid="button-edit-mobile-${pin.id}"]:visible`,
    ).first();
    await editButton.click();
    const editField = page.locator(
      `[data-testid="input-wire-details-${pin.id}"]:visible, [data-testid="input-wire-details-mobile-${pin.id}"]:visible`,
    ).first();
    await editField.fill("Unsaved local edit");
    await expect(page.getByTestId("button-refresh-flagged")).toBeDisabled();
    const beforeSuppressedPull = flaggedReads;
    await dispatchTouchGesture(page, '[data-testid="pull-to-refresh-area"]', 0, 100);
    expect(flaggedReads, "pulling during an active edit must not refetch data").toBe(beforeSuppressedPull);
    await expect(editField).toHaveValue("UNSAVED LOCAL EDIT");
    await editButton.click();

    const beforeSwipe = flaggedReads;
    await dispatchTouchGesture(page, '[data-testid="tab-flagged-mode"]', -100, 2);
    await expect(page.getByTestId("tab-review-mode")).toHaveAttribute("aria-selected", "true");
    expect(flaggedReads, "a horizontal tab swipe must not refresh Flagged data").toBe(beforeSwipe);
  });

  test("mobile session tabs show only the Flagged issue count and keep it current", async ({
    page, request,
  }) => {
    const session = await createSessionViaApi(request, `Session tab issue badge ${Date.now()}`);
    const makePhotoEntry = async (tag: string) => {
      const photo = await uploadTestPhoto(request, session.id);
      const entry = await createEntryViaApi(request, session.id, { reelTag: tag });
      const linked = await request.patch(`/api/entries/${entry.id}`, { data: { photoId: photo.id } });
      expect(linked.ok(), await linked.text()).toBe(true);
      return { photo, entry };
    };
    const addPin = async (
      photoId: number,
      entryId: number | undefined,
      label: string,
      xPercent = 45,
      yPercent = 45,
    ) => {
      const response = await request.post(`/api/photos/${photoId}/pins`, {
        data: {
          sessionId: session.id,
          ...(entryId === undefined ? {} : { entryId }),
          xPercent,
          yPercent,
          label,
          reelCount: 1,
          wireDetails: label,
          vendorCode: "SWR",
          footage: 250,
        },
      });
      expect(response.ok(), await response.text()).toBe(true);
      return response.json() as Promise<{ id: number }>;
    };

    const duplicateOne = await makePhotoEntry("DUPLICATE-ONE");
    const duplicateTwo = await makePhotoEntry("DUPLICATE-TWO");
    const flaggedPhoto = await uploadTestPhoto(request, session.id);
    const flaggedPin = await addPin(flaggedPhoto.id, undefined, "FLAGGED-ONLY");
    await addPin(duplicateOne.photo.id, duplicateOne.entry.id, "DUP-CHECK");
    await addPin(duplicateTwo.photo.id, duplicateTwo.entry.id, "DUP-CHECK");
    const flagResponse = await request.patch(`/api/pins/${flaggedPin.id}/flag`, {
      data: { flagged: true, flagReason: "Badge count regression" },
    });
    expect(flagResponse.ok(), await flagResponse.text()).toBe(true);

    const reviewFixture = await makePhotoEntry("REVIEW-FLAGGED");
    await addPin(reviewFixture.photo.id, reviewFixture.entry.id, "REVIEW-CHECK");
    const reviewResponse = await request.post(`/api/sessions/${session.id}/review-responses`, {
      data: { entryId: reviewFixture.entry.id, verdict: "flagged", flagReason: "Review badge count" },
    });
    expect(reviewResponse.ok(), await reviewResponse.text()).toBe(true);

    const noPin = await makePhotoEntry("NO-PIN-ENTRY");
    const noPhoto = await createEntryViaApi(request, session.id, { reelTag: "NO-PHOTO-ENTRY" });

    await page.goto(`/session/${session.id}?tab=strip`);
    const welcomeDialog = page.getByRole("dialog", { name: "Welcome to Master Reel Counter" });
    if (await welcomeDialog.isVisible({ timeout: 2000 }).catch(() => false)) {
      await welcomeDialog.getByRole("button", { name: "Not now", exact: true }).click();
    }
    await page.getByTestId("button-toggle-mobile").click();
    await expect(page.getByTestId("tab-strip-mode")).toBeVisible();
    await expect(page.getByTestId("tab-flagged-mode")).toBeVisible();
    await expect(page.getByTestId("badge-tab-flagged")).toHaveText("5");
    for (const tabTestId of ["tab-strip-mode", "tab-photo-mode", "tab-review-mode", "tab-results-mode"]) {
      await expect(page.getByTestId(tabTestId).locator(".tabular-nums")).toHaveCount(0);
    }

    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(page.getByTestId("tab-strip-mode")).toContainText("Photos Reel");
    await expect(page.getByTestId("tab-photo-mode")).toContainText("Reel IDs");
    await expect(page.getByTestId("tab-flagged-mode")).toContainText("Flagged");
    await expect(page.getByTestId("tab-review-mode")).toContainText("Review");
    await expect(page.getByTestId("tab-results-mode")).toContainText("Final Results");
    await expect(page.getByTestId("badge-tab-flagged")).toBeHidden();
    await page.setViewportSize({ width: 390, height: 844 });

    await page.getByTestId("tab-flagged-mode").click();
    await expect(page.getByTestId("text-flagged-heading")).toBeVisible();
    await expect(page.getByTestId("section-no-pin")).toContainText("Entries Without Pin Markers (1)");
    await expect(page.getByTestId("section-no-photo")).toContainText("Entries Without Photos (1)");
    await expect(page.getByTestId("section-duplicates")).toContainText("Possible Duplicates (1)");

    await page.getByTestId("button-disregard-label||DUP-CHECK||A||1").click();
    await expect(page.getByTestId("badge-tab-flagged")).toHaveText("4");
    await page.getByTestId(`button-resolve-mobile-${flaggedPin.id}`).click();
    await expect(page.getByTestId("badge-tab-flagged")).toHaveText("3");
    await page.getByTestId(`button-unflag-review-${reviewFixture.entry.id}`).click();
    await page.getByTestId("button-confirm-unflag-review").click();
    await expect(page.getByTestId("badge-tab-flagged")).toHaveText("2");

    await page.getByTestId(`button-issue-link-photo-${noPhoto.id}`).click();
    await page.getByTestId(`select-issue-photo-${noPhoto.id}`).selectOption(String(duplicateOne.photo.id));
    await page.getByTestId(`button-issue-save-photo-${noPhoto.id}`).click();
    await expect(page.getByTestId(`text-issue-photo-status-${noPhoto.id}`)).toHaveText("Photo linked — missing pin marker");
    await expect(page.getByTestId("badge-tab-flagged")).toHaveText("2");
    const linkedPin = await addPin(duplicateOne.photo.id, noPhoto.id, "NO-PHOTO-LINK", 5, 5);
    await expect(page.getByTestId("badge-tab-flagged")).toHaveText("1");
    await page.getByTestId(`button-issue-delete-entry-${noPin.entry.id}`).click();
    await page.getByTestId(`button-issue-delete-confirm-${noPin.entry.id}`).click();
    await expect(page.getByTestId("badge-tab-flagged")).toHaveCount(0);
    expect(linkedPin.id).toBeGreaterThan(0);
  });

  test("iOS standalone pull-to-refresh works across all Session tabs and ignores excluded gestures", async ({
    page, request, cleanupIds,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window.navigator, "standalone", { value: true, configurable: true });
    });
    const session = await createSessionViaApi(request, `Standalone Session PTR ${Date.now()}`);
    cleanupIds.push(session.id);
    const photo = await uploadTestPhoto(request, session.id);
    const entryRes = await request.post(`/api/sessions/${session.id}/entries`, {
      data: {
        aisle: "A",
        section: "1",
        reelTag: "12-2 MC",
        manufacturer: "SWR",
        reelCount: 1,
        footage: 250,
        photoId: photo.id,
      },
    });
    expect(entryRes.ok()).toBe(true);
    const entry = await entryRes.json() as { id: number };
    const pinRes = await request.post(`/api/photos/${photo.id}/pins`, {
      data: {
        sessionId: session.id,
        entryId: entry.id,
        xPercent: 45,
        yPercent: 45,
        label: "001",
        reelCount: 1,
        wireDetails: "12-2 MC",
        vendorCode: "SWR",
        footage: 250,
      },
    });
    expect(pinRes.ok()).toBe(true);

    const counts = {
      photos: 0,
      pins: 0,
      entries: 0,
      reviewResponses: 0,
      incompletePins: 0,
      dashboardList: 0,
      stats: 0,
    };
    let failNextReviewRead = false;

    await page.route(`**/api/sessions/${session.id}/photos`, async (route) => {
      if (route.request().method() === "GET") counts.photos++;
      await route.continue();
    });
    await page.route(`**/api/sessions/${session.id}/pins`, async (route) => {
      if (route.request().method() === "GET") counts.pins++;
      await route.continue();
    });
    await page.route(`**/api/sessions/${session.id}/entries`, async (route) => {
      if (route.request().method() === "GET") counts.entries++;
      await route.continue();
    });
    await page.route(`**/api/sessions/${session.id}/review-responses`, async (route) => {
      if (route.request().method() === "GET") {
        counts.reviewResponses++;
        if (failNextReviewRead) {
          failNextReviewRead = false;
          await route.fulfill({ status: 503, body: "temporary review failure" });
          return;
        }
      }
      await route.continue();
    });
    await page.route(`**/api/sessions/${session.id}/incomplete-pins`, async (route) => {
      if (route.request().method() === "GET") counts.incompletePins++;
      await route.continue();
    });
    await page.route("**/api/stats", async (route) => {
      if (route.request().method() === "GET") counts.stats++;
      await route.continue();
    });
    await page.route("**/api/sessions?*", async (route) => {
      if (route.request().method() === "GET") counts.dashboardList++;
      await route.continue();
    });

    await page.goto(`/session/${session.id}?tab=strip`);
    const welcomeDialog = page.getByRole("dialog", { name: "Welcome to Master Reel Counter" });
    if (await welcomeDialog.isVisible({ timeout: 2000 }).catch(() => false)) {
      await welcomeDialog.getByRole("button", { name: "Not now", exact: true }).click();
    }
    await page.getByTestId("button-toggle-mobile").click();

    // ── Photos Reel tab: standalone indicator + pull progress + exclusions ──
    const area = page.getByTestId("pull-to-refresh-area");
    await expect(area).toHaveAttribute("data-standalone", "true");
    await expect(page.getByTestId("button-refresh-strip")).toBeVisible();
    await expect(page.getByTestId(`strip-card-${photo.id}`)).toBeVisible();

    const beforeStripPull = counts.photos;
    await area.evaluate((el) => {
      const start = new Touch({ identifier: 7, target: el, clientX: 120, clientY: 40 });
      el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, cancelable: true, touches: [start], changedTouches: [start] }));
      const mid = new Touch({ identifier: 7, target: el, clientX: 120, clientY: 80 });
      el.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, cancelable: true, touches: [mid], changedTouches: [mid] }));
    });
    await expect(page.getByTestId("pull-to-refresh-indicator")).toHaveText("Pull to refresh");
    await expect(page.getByTestId("pull-to-refresh-indicator")).toHaveAttribute("data-pull-state", "pulling");

    await area.evaluate((el) => {
      const ready = new Touch({ identifier: 7, target: el, clientX: 120, clientY: 135 });
      el.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, cancelable: true, touches: [ready], changedTouches: [ready] }));
    });
    await expect(page.getByTestId("pull-to-refresh-indicator")).toHaveText("Release to refresh");
    await expect(page.getByTestId("pull-to-refresh-indicator")).toHaveAttribute("data-pull-state", "ready");

    await area.evaluate((el) => {
      const end = new Touch({ identifier: 7, target: el, clientX: 120, clientY: 135 });
      el.dispatchEvent(new TouchEvent("touchend", { bubbles: true, cancelable: true, touches: [], changedTouches: [end] }));
    });
    await expect.poll(() => counts.photos).toBeGreaterThan(beforeStripPull);
    await expect(page.getByTestId("button-refresh-strip")).toBeEnabled();
    expect(counts.stats, "Session tab refresh must not refetch Stats").toBe(0);
    expect(counts.dashboardList, "Session tab refresh must not refetch Dashboard list").toBe(0);

    // Multi-touch pinch gesture must never trigger pull-to-refresh
    const beforePinch = counts.photos;
    await area.evaluate((el) => {
      const t1 = new Touch({ identifier: 1, target: el, clientX: 100, clientY: 40 });
      const t2 = new Touch({ identifier: 2, target: el, clientX: 200, clientY: 40 });
      el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, cancelable: true, touches: [t1, t2], changedTouches: [t1, t2] }));
      const t1m = new Touch({ identifier: 1, target: el, clientX: 100, clientY: 150 });
      const t2m = new Touch({ identifier: 2, target: el, clientX: 200, clientY: 150 });
      el.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, cancelable: true, touches: [t1m, t2m], changedTouches: [t1m, t2m] }));
      el.dispatchEvent(new TouchEvent("touchend", { bubbles: true, cancelable: true, touches: [], changedTouches: [t1m, t2m] }));
    });
    expect(counts.photos, "two-finger pinch must not trigger pull-to-refresh").toBe(beforePinch);

    // Mid-scroll pull must never trigger pull-to-refresh
    await page.evaluate(() => {
      const spacer = document.createElement("div");
      spacer.id = "ptr-scroll-spacer";
      spacer.style.height = "1400px";
      document.body.appendChild(spacer);
      window.scrollTo(0, 320);
    });
    const beforeMidScroll = counts.photos;
    await dispatchTouchGesture(page, '[data-testid="pull-to-refresh-area"]', 0, 110);
    expect(counts.photos, "mid-scroll pull must not trigger refresh").toBe(beforeMidScroll);
    await page.evaluate(() => {
      window.scrollTo(0, 0);
      document.getElementById("ptr-scroll-spacer")?.remove();
    });

    // Horizontal swipe switches from Photos Reel to Reel IDs without triggering pull-to-refresh
    const beforeSwipeToPhoto = counts.photos;
    await dispatchTouchGesture(page, '[data-testid="tab-strip-mode"]', -100, 2);
    await expect(page.getByTestId("tab-photo-mode")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("button-refresh-photo")).toBeVisible();
    expect(counts.photos, "horizontal tab swipe must not trigger pull-to-refresh").toBe(beforeSwipeToPhoto);

    // ── Reel IDs tab: canvas opt-out + eligible pull + Quick Entry exclusion ──
    await expect(page.getByTestId("photo-viewer")).toBeVisible();
    const beforeCanvasPull = counts.photos;
    await dispatchTouchGesture(page, '[data-testid="photo-viewer"]', 0, 110);
    expect(counts.photos, "pulling inside the photo canvas must not trigger refresh").toBe(beforeCanvasPull);

    const beforePhotoPull = counts.incompletePins;
    await dispatchTouchGesture(page, '[data-testid="pull-to-refresh-area"]', 0, 110);
    await expect.poll(() => counts.incompletePins).toBeGreaterThan(beforePhotoPull);
    await expect(page.getByTestId("button-refresh-photo")).toBeEnabled();

    await page.getByTestId("button-quick-entry-toggle-mobile").click();
    await expect(page.getByTestId("quick-entry-panel")).toBeVisible();
    await expect(page.getByTestId("button-refresh-photo")).toBeDisabled();
    const beforeQuickEntryPull = counts.photos;
    await dispatchTouchGesture(page, '[data-testid="pull-to-refresh-area"]', 0, 110);
    expect(counts.photos, "pulling while Quick Entry is open must not trigger refresh").toBe(beforeQuickEntryPull);
    await page.getByTestId("button-quick-entry-close").click();

    // ── Review tab: scrub-bar opt-out + eligible pull + error feedback ──
    await page.getByTestId("tab-review-mode").click();
    await expect(page.getByTestId("button-refresh-review")).toBeVisible();
    await expect(page.getByTestId("scrub-bar-review")).toBeVisible();

    const beforeScrubPull = counts.reviewResponses;
    await dispatchTouchGesture(page, '[data-testid="scrub-bar-review"]', 0, 110);
    expect(counts.reviewResponses, "dragging on the review scrub bar must not trigger refresh").toBe(beforeScrubPull);

    const beforeReviewPull = counts.reviewResponses;
    await dispatchTouchGesture(page, '[data-testid="pull-to-refresh-area"]', 0, 110);
    await expect.poll(() => counts.reviewResponses).toBeGreaterThan(beforeReviewPull);
    await expect(page.getByTestId("button-refresh-review")).toBeEnabled();

    failNextReviewRead = true;
    await page.getByTestId("button-refresh-review").click();
    await expect(page.getByTestId("text-refresh-error")).toBeVisible();
    await expect(page.getByTestId("heading-review")).toBeVisible();

    // ── Final Results tab: eligible pull + parent modal exclusion ──
    await page.getByTestId("tab-results-mode").click();
    await expect(page.getByTestId("button-refresh-results")).toBeVisible();
    const beforeResultsPull = counts.entries;
    await dispatchTouchGesture(page, '[data-testid="pull-to-refresh-area"]', 0, 110);
    await expect.poll(() => counts.entries).toBeGreaterThan(beforeResultsPull);
    await expect(page.getByTestId("button-refresh-results")).toBeEnabled();

    // Opening the parent Edit Entry modal disables pull-to-refresh
    const editEntryBtn = page.getByTestId(`button-edit-entry-${entry.id}`);
    if (await editEntryBtn.isVisible()) {
      await editEntryBtn.click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect(page.getByTestId("button-refresh-results")).toBeDisabled();
      const beforeModalPull = counts.entries;
      await dispatchTouchGesture(page, '[data-testid="pull-to-refresh-area"]', 0, 110);
      expect(counts.entries, "pulling while Edit Entry dialog is open must not trigger refresh").toBe(beforeModalPull);
      await page.keyboard.press("Escape");
    }
  });

  test("Settings and Admin tabs support pull-to-refresh and preserve unsaved form edits", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(window.navigator, "standalone", { value: true, configurable: true });
    });

    const counts = {
      settings: 0,
      storageUsage: 0,
      adminUsers: 0,
      globalUsage: 0,
    };
    await page.route("**/api/settings", async (route) => {
      if (route.request().method() === "GET") counts.settings++;
      await route.continue();
    });
    await page.route("**/api/storage/usage", async (route) => {
      if (route.request().method() === "GET") counts.storageUsage++;
      await route.continue();
    });
    await page.route("**/api/admin/users", async (route) => {
      if (route.request().method() === "GET") counts.adminUsers++;
      await route.continue();
    });
    await page.route("**/api/storage/global-usage", async (route) => {
      if (route.request().method() === "GET") counts.globalUsage++;
      await route.continue();
    });

    await page.goto("/settings");
    const welcomeDialog = page.getByRole("dialog", { name: "Welcome to Master Reel Counter" });
    if (await welcomeDialog.isVisible()) {
      await welcomeDialog.getByRole("button", { name: "Not now", exact: true }).click();
    }

    await expect(page.getByTestId("button-refresh-settings")).toBeVisible();
    await expect(page.getByTestId("pull-to-refresh-area")).toHaveAttribute("data-standalone", "true");

    const beforeSettingsPull = counts.settings;
    const beforeStoragePull = counts.storageUsage;
    const beforeAdminOnSettings = counts.adminUsers;
    await dispatchTouchGesture(page, '[data-testid="pull-to-refresh-area"]', 0, 110);
    await expect.poll(() => counts.settings).toBeGreaterThan(beforeSettingsPull);
    await expect.poll(() => counts.storageUsage).toBeGreaterThan(beforeStoragePull);
    expect(counts.adminUsers, "Settings tab refresh must not refetch Admin queries").toBe(beforeAdminOnSettings);
    await expect(page.getByTestId("button-refresh-settings")).toBeEnabled();

    // Unsaved form input in Settings disables pull-to-refresh and keeps user text intact
    const feedbackBox = page.getByTestId("textarea-feedback-message");
    await feedbackBox.fill("Unsaved feedback draft that must survive");
    await expect(page.getByTestId("button-refresh-settings")).toBeDisabled();
    const beforeUnsavedPull = counts.settings;
    await page.evaluate(() => window.scrollTo(0, 0));
    await dispatchTouchGesture(page, '[data-testid="pull-to-refresh-area"]', 0, 110);
    expect(counts.settings, "pulling during unsaved Settings edit must not refetch").toBe(beforeUnsavedPull);
    await expect(feedbackBox).toHaveValue("Unsaved feedback draft that must survive");
    await feedbackBox.fill("");
    await expect(page.getByTestId("button-refresh-settings")).toBeEnabled();

    // Admin tab pull-to-refresh
    await page.getByTestId("tab-trigger-admin").click();
    await expect(page.getByTestId("button-refresh-admin")).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    const beforeAdminPull = counts.adminUsers;
    const beforeGlobalUsagePull = counts.globalUsage;
    const beforeSettingsOnAdmin = counts.settings;
    await dispatchTouchGesture(page, '[data-testid="pull-to-refresh-area"]', 0, 110);
    await expect.poll(() => counts.adminUsers).toBeGreaterThan(beforeAdminPull);
    await expect.poll(() => counts.globalUsage).toBeGreaterThan(beforeGlobalUsagePull);
    expect(counts.settings, "Admin tab refresh must not refetch personal Settings query").toBe(beforeSettingsOnAdmin);
    await expect(page.getByTestId("button-refresh-admin")).toBeEnabled();
  });

  test("guest session standalone pull-to-refresh refetches only guest-accessible queries across Photos Reel, Reel IDs, and Flagged", async ({
    browser, request, baseURL, cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Guest Standalone PTR ${Date.now()}`);
    cleanupIds.push(session.id);
    const photo = await uploadTestPhoto(request, session.id);
    const entryRes = await request.post(`/api/sessions/${session.id}/entries`, {
      data: {
        aisle: "G",
        section: "1",
        reelTag: "12-2 MC",
        manufacturer: "SWR",
        reelCount: 1,
        footage: 250,
        photoId: photo.id,
      },
    });
    expect(entryRes.ok()).toBe(true);
    const entry = await entryRes.json() as { id: number };
    const pinRes = await request.post(`/api/photos/${photo.id}/pins`, {
      data: {
        sessionId: session.id,
        xPercent: 45,
        yPercent: 45,
        label: "001",
        reelCount: 1,
        wireDetails: "12-2 MC",
        vendorCode: "SWR",
        footage: 250,
      },
    });
    expect(pinRes.ok()).toBe(true);
    const pin = await pinRes.json() as { id: number };
    const flagRes = await request.patch(`/api/pins/${pin.id}/flag`, {
      data: { flagged: true, flagReason: "Verify guest flag refresh" },
    });
    expect(flagRes.ok()).toBe(true);

    const inviteRes = await request.post(`/api/sessions/${session.id}/invite-links`);
    expect(inviteRes.ok(), await inviteRes.text()).toBe(true);
    const invite = await inviteRes.json() as { token: string };

    const guestContext = await browser.newContext({
      baseURL,
      storageState: { cookies: [], origins: [] },
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    try {
      const guestPage = await guestContext.newPage();
      await guestPage.addInitScript(() => {
        Object.defineProperty(window.navigator, "standalone", { value: true, configurable: true });
      });

      const counts = {
        photos: 0,
        pins: 0,
        entries: 0,
        incompletePins: 0,
        flaggedPins: 0,
        dismissedDuplicates: 0,
      };
      const forbiddenRequests: string[] = [];
      const authFailures: { path: string; status: number }[] = [];
      let joined = false;

      guestPage.on("request", (req) => {
        const pathname = new URL(req.url()).pathname;
        if (
          /^\/api\/(?:settings|wire-catalogs|user-wire-catalogs|shared-wire-catalogs|stats|admin|auth\/user)/.test(pathname) ||
          new RegExp(`^/api/sessions/${session.id}/(?:review-responses|collaborators|active-tasks)$`).test(pathname)
        ) {
          forbiddenRequests.push(`${req.method()} ${pathname}`);
        }
      });
      guestPage.on("response", (res) => {
        if (!joined) return;
        const status = res.status();
        if (status === 401 || status === 403) {
          authFailures.push({ path: new URL(res.url()).pathname, status });
        }
      });

      await guestPage.route(`**/api/sessions/${session.id}/photos`, async (route) => {
        if (route.request().method() === "GET") counts.photos++;
        await route.continue();
      });
      await guestPage.route(`**/api/sessions/${session.id}/pins`, async (route) => {
        if (route.request().method() === "GET") counts.pins++;
        await route.continue();
      });
      await guestPage.route(`**/api/sessions/${session.id}/entries`, async (route) => {
        if (route.request().method() === "GET") counts.entries++;
        await route.continue();
      });
      await guestPage.route(`**/api/sessions/${session.id}/incomplete-pins`, async (route) => {
        if (route.request().method() === "GET") counts.incompletePins++;
        await route.continue();
      });
      await guestPage.route(`**/api/sessions/${session.id}/flagged-pins`, async (route) => {
        if (route.request().method() === "GET") counts.flaggedPins++;
        await route.continue();
      });
      await guestPage.route(`**/api/sessions/${session.id}/dismissed-duplicates`, async (route) => {
        if (route.request().method() === "GET") counts.dismissedDuplicates++;
        await route.continue();
      });

      await guestPage.goto(`/j/${invite.token}`);
      await guestPage.getByLabel("Display name").fill("Guest Riley");
      await guestPage.getByRole("button", { name: "Join as guest" }).click();
      await expect(guestPage).toHaveURL(new RegExp(`/session/${session.id}$`));
      await expect(guestPage.getByText("Guest: Guest Riley", { exact: true })).toBeVisible();
      await expect(guestPage.getByTestId("text-session-name")).toHaveText(session.name);
      joined = true;

      // Switch from Mobile Flow to the guest-accessible Full Mode tabs
      await guestPage.getByTestId("button-toggle-mobile").click();
      await expect(guestPage.getByTestId("tab-strip-mode")).toBeVisible();
      await expect(guestPage.getByTestId("tab-photo-mode")).toBeVisible();
      await expect(guestPage.getByTestId("tab-flagged-mode")).toBeVisible();
      await expect(guestPage.getByTestId("tab-review-mode")).toHaveCount(0);
      await expect(guestPage.getByTestId("tab-results-mode")).toHaveCount(0);
      await expect(guestPage.getByTestId("badge-tab-flagged")).toHaveText("2");
      await expect(guestPage.getByTestId("badge-tab-strip")).toHaveCount(0);
      await expect(guestPage.getByTestId("badge-tab-photo")).toHaveCount(0);

      // ── Photos Reel tab ──
      const area = guestPage.getByTestId("pull-to-refresh-area");
      await expect(area).toHaveAttribute("data-standalone", "true");
      await expect(guestPage.getByTestId("button-refresh-strip")).toBeVisible();
      await expect(guestPage.getByTestId(`strip-card-${photo.id}`)).toBeVisible();

      const beforeStripPhotos = counts.photos;
      const beforeStripPins = counts.pins;
      await dispatchTouchGesture(guestPage, '[data-testid="pull-to-refresh-area"]', 0, 110);
      await expect.poll(() => counts.photos).toBeGreaterThan(beforeStripPhotos);
      await expect.poll(() => counts.pins).toBeGreaterThan(beforeStripPins);
      await expect(guestPage.getByTestId("button-refresh-strip")).toBeEnabled();
      await expect(guestPage.getByTestId("text-refresh-error")).toHaveCount(0);
      await expect(guestPage.getByText("Guest: Guest Riley", { exact: true })).toBeVisible();
      await expect(guestPage.getByTestId("tab-strip-mode")).toHaveAttribute("aria-selected", "true");

      // ── Reel IDs tab ──
      await guestPage.getByTestId("tab-photo-mode").click();
      await expect(guestPage.getByTestId("button-refresh-photo")).toBeVisible();
      await expect(guestPage.getByTestId("photo-viewer")).toBeVisible();
      const photoLocation = guestPage.getByTestId("text-photo-location-mobile");
      await expect(photoLocation).toContainText("A · 1");
      await expect(guestPage.getByTestId("input-photo-aisle")).toHaveCount(0);

      const beforePhotoIncomplete = counts.incompletePins;
      const beforePhotoEntries = counts.entries;
      await guestPage.evaluate(() => window.scrollTo(0, 0));
      await dispatchTouchGesture(guestPage, '[data-testid="pull-to-refresh-area"]', 0, 110);
      await expect.poll(() => counts.incompletePins).toBeGreaterThan(beforePhotoIncomplete);
      await expect.poll(() => counts.entries).toBeGreaterThan(beforePhotoEntries);
      await expect(guestPage.getByTestId("button-refresh-photo")).toBeEnabled();
      await expect(guestPage.getByTestId("text-refresh-error")).toHaveCount(0);
      await expect(photoLocation).toContainText("A · 1");
      await expect(guestPage.getByText("Guest: Guest Riley", { exact: true })).toBeVisible();
      await expect(guestPage.getByTestId("tab-photo-mode")).toHaveAttribute("aria-selected", "true");

      // ── Flagged tab ──
      await guestPage.getByTestId("tab-flagged-mode").click();
      await expect(guestPage.getByTestId("button-refresh-flagged")).toBeVisible();
      await expect(guestPage.getByTestId("text-flagged-heading")).toBeVisible();
      await expect(guestPage.getByTestId("section-no-pin")).toContainText("Entries Without Pin Markers (1)");
      const sortSelect = guestPage.getByTestId("select-sort");
      await expect(sortSelect).toBeVisible();
      await sortSelect.selectOption("label");

      const beforeFlaggedPins = counts.flaggedPins;
      const beforeDismissed = counts.dismissedDuplicates;
      await guestPage.evaluate(() => window.scrollTo(0, 0));
      await dispatchTouchGesture(guestPage, '[data-testid="pull-to-refresh-area"]', 0, 110);
      await expect.poll(() => counts.flaggedPins).toBeGreaterThan(beforeFlaggedPins);
      await expect.poll(() => counts.dismissedDuplicates).toBeGreaterThan(beforeDismissed);
      await expect(guestPage.getByTestId("button-refresh-flagged")).toBeEnabled();
      await expect(guestPage.getByTestId("text-refresh-error")).toHaveCount(0);
      await expect(sortSelect).toHaveValue("label");
      await expect(guestPage.getByText("Guest: Guest Riley", { exact: true })).toBeVisible();
      await expect(guestPage.getByTestId("tab-flagged-mode")).toHaveAttribute("aria-selected", "true");
      await expect(guestPage.getByText("Guest access unavailable")).toHaveCount(0);

      expect(forbiddenRequests, "guest pull-to-refresh must never request account-only or review endpoints").toEqual([]);
      expect(authFailures, "guest pull-to-refresh must never receive 401/403 responses").toEqual([]);
    } finally {
      await guestContext.close();
    }
  });
});

test.describe("room admission client contract", () => {
  test.afterEach(async ({ page }) => {
    await page.evaluate(() => window.admissionTest?.unmount());
  });

  for (const recovery of [false, true]) {
    test(`R1 ${recovery ? "readmission" : "initial admission"} retains exponential backoff through transport opens`, async ({ page }) => {
      await mountAdmissionHarness(page);
      if (recovery) {
        await page.evaluate(() => {
          const socket = window.admissionTest.sockets[0];
          socket.open();
          socket.frame({ type: "joined", sessionId: 41 });
        });
        await expect(page.locator("#status")).toHaveText("connected");
        await page.evaluate(() => window.admissionTest.sockets[0].drop());
        await page.clock.runFor(1_000);
      }
      const expected = recovery ? "reconnecting" : "connecting";
      const delays = recovery ? [2_000, 4_000, 8_000, 16_000, 30_000, 30_000]
        : [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000];
      for (const delay of delays) {
        const before = await page.evaluate(() => {
          const h = window.admissionTest;
          h.sockets.at(-1)!.open();
          h.sockets.at(-1)!.frame({ type: "pong" });
          h.sockets.at(-1)!.frame({ type: "presence", users: [] });
          h.sockets.at(-1)!.frame({ type: "joined", sessionId: 99 });
          return h.sockets.length;
        });
        await expect(page.locator("#status")).toHaveText(expected);
        expect(await page.evaluate(() => window.admissionTest.invalidations)).toEqual([]);
        await page.evaluate(() => window.admissionTest.sockets.at(-1)!.drop());
        if (recovery) {
          await expect.poll(() => page.evaluate(() => window.admissionTest.state.reconnectDelayMs)).toBe(delay);
        }
        await page.clock.runFor(delay - 1);
        expect(await page.evaluate(() => window.admissionTest.sockets.length)).toBe(before);
        await page.clock.runFor(1);
        expect(await page.evaluate(() => window.admissionTest.sockets.length)).toBe(before + 1);
      }
      await page.evaluate(() => {
        const s = window.admissionTest.sockets.at(-1)!;
        s.open(); s.frame({ type: "joined", sessionId: 41 });
      });
      await expect(page.locator("#status")).toHaveText("connected");
      await page.evaluate(() => window.admissionTest.sockets.at(-1)!.drop());
      const count = await page.evaluate(() => window.admissionTest.sockets.length);
      await page.clock.runFor(999);
      expect(await page.evaluate(() => window.admissionTest.sockets.length)).toBe(count);
      await page.clock.runFor(1);
      expect(await page.evaluate(() => window.admissionTest.sockets.length)).toBe(count + 1);
    });
  }

  test("R1 jitter is retained and capped before admission", async ({ page }) => {
    await mountAdmissionHarness(page, 0.999);
    for (const delay of [1_499, 2_499, 4_499, 8_499, 16_499, 30_000]) {
      const count = await page.evaluate(() => {
        const h = window.admissionTest;
        h.sockets.at(-1)!.open(); h.sockets.at(-1)!.drop();
        return h.sockets.length;
      });
      await page.clock.runFor(delay - 1);
      expect(await page.evaluate(() => window.admissionTest.sockets.length)).toBe(count);
      await page.clock.runFor(1);
      expect(await page.evaluate(() => window.admissionTest.sockets.length)).toBe(count + 1);
    }
  });

  test("R2 matching joined alone flushes bounded ordered messages and refreshes once on readmission", async ({ page }) => {
    await mountAdmissionHarness(page);
    await page.evaluate(() => {
      const h = window.admissionTest;
      h.send({ type: "room", n: 0 });
      h.sockets[0].open();
      h.send({ type: "room", n: 1 });
      h.sockets[0].frame({ type: "pong" });
      h.sockets[0].frame({ type: "joined", sessionId: "41" });
      h.sockets[0].frame({ type: "sync", entity: "entries", sessionId: 41 });
      h.sockets[0].frame({ type: "presence", users: [] });
    });
    await expect(page.locator("#status")).toHaveText("connecting");
    expect(await page.evaluate(() => window.admissionTest.sockets[0].sent)).toEqual([{ type: "join", sessionId: 41 }]);
    expect(await page.evaluate(() => window.admissionTest.invalidations)).toEqual([]);
    await page.evaluate(() => window.admissionTest.sockets[0].frame({ type: "joined", sessionId: 41 }));
    await expect(page.locator("#status")).toHaveText("connected");
    expect(await page.evaluate(() => window.admissionTest.sockets[0].sent)).toEqual([
      { type: "join", sessionId: 41 }, { type: "room", n: 0 }, { type: "room", n: 1 },
    ]);
    expect(await page.evaluate(() => window.admissionTest.invalidations)).toEqual([]);
    await page.evaluate(() => window.admissionTest.sockets[0].drop());
    await page.clock.runFor(1_000);
    await page.evaluate(() => {
      const h = window.admissionTest;
      h.sockets[1].open();
      for (let n = 0; n < 25; n++) h.send({ type: "room", n });
      h.sockets[0].staleFrame({ type: "joined", sessionId: 41 });
      h.sockets[1].frame({ type: "joined", sessionId: 42 });
      h.sockets[1].frame({ type: "pong" });
    });
    await expect(page.locator("#status")).toHaveText("reconnecting");
    expect(await page.evaluate(() => window.admissionTest.invalidations)).toEqual([]);
    expect(await page.evaluate(() => window.admissionTest.sockets[1].sent)).toEqual([{ type: "join", sessionId: 41 }]);
    await page.evaluate(() => {
      const s = window.admissionTest.sockets[1];
      s.frame({ type: "joined", sessionId: 41 });
      s.frame({ type: "joined", sessionId: 41 });
    });
    await expect(page.locator("#status")).toHaveText("connected");
    expect(await page.evaluate(() => window.admissionTest.sockets[1].sent)).toEqual([
      { type: "join", sessionId: 41 }, ...Array.from({ length: 20 }, (_, n) => ({ type: "room", n })),
    ]);
    expect(await page.evaluate(() => window.admissionTest.invalidations)).toEqual([
      ["/api/sessions", "41"],
      ...["collaborators", "entries", "photos", "pins", "incomplete-pins"].map((entity) => ["/api/sessions", "41", entity]),
    ]);
    await page.clock.runFor(2_000);
    expect(await page.evaluate(() => window.admissionTest.state.isRefreshing)).toBe(false);
  });

  test("R3 pongs cannot extend admission and successful admission cancels its deadline", async ({ page }) => {
    await mountAdmissionHarness(page);
    await page.evaluate(() => window.admissionTest.sockets[0].open());
    for (let n = 0; n < 3; n++) {
      await page.clock.runFor(4_000);
      await page.evaluate(() => window.admissionTest.sockets.at(-1)!.frame({ type: "pong" }));
    }
    await page.clock.runFor(3_000);
    expect(await page.evaluate(() => window.admissionTest.sockets[0].closeCalls)).toBe(1);
    await page.clock.runFor(1_000);
    await page.evaluate(() => window.admissionTest.sockets[1].open());
    await page.clock.runFor(15_000);
    expect(await page.evaluate(() => window.admissionTest.sockets[1].closeCalls)).toBe(1);
    await page.clock.runFor(1_999);
    expect(await page.evaluate(() => window.admissionTest.sockets.length)).toBe(2);
    await page.clock.runFor(1);
    await page.evaluate(() => {
      const s = window.admissionTest.sockets[2];
      s.open(); s.frame({ type: "joined", sessionId: 41 });
    });
    await expect(page.locator("#status")).toHaveText("connected");
    await page.clock.runFor(25_000);
    expect(await page.evaluate(() => window.admissionTest.sockets[2].sent)).toContainEqual({ type: "ping" });
    expect(await page.evaluate(() => window.admissionTest.sockets[2].closeCalls)).toBe(0);
  });

  test("H1 admitted silence closes at 45000 ms and refreshes once only after readmission", async ({ page }) => {
    await mountAdmissionHarness(page);
    await page.evaluate(() => {
      const s = window.admissionTest.sockets[0];
      s.open(); s.frame({ type: "joined", sessionId: 41 });
    });
    await expect(page.locator("#status")).toHaveText("connected");
    await page.clock.runFor(24_999);
    expect(await page.evaluate(() => window.admissionTest.sockets[0].sent)).toEqual([{ type: "join", sessionId: 41 }]);
    await page.clock.runFor(1);
    expect(await page.evaluate(() => window.admissionTest.sockets[0].sent)).toEqual([
      { type: "join", sessionId: 41 }, { type: "ping" },
    ]);
    await page.clock.runFor(19_999);
    expect(await page.evaluate(() => window.admissionTest.sockets[0].closeCalls)).toBe(0);
    await expect(page.locator("#status")).toHaveText("connected");
    await page.clock.runFor(1);
    expect(await page.evaluate(() => window.admissionTest.sockets[0].closeCalls)).toBe(1);
    await expect(page.locator("#status")).toHaveText("reconnecting");
    await expect.poll(() => page.evaluate(() => window.admissionTest.state.reconnectDelayMs)).toBe(1_000);
    await page.clock.runFor(999);
    expect(await page.evaluate(() => window.admissionTest.sockets.length)).toBe(1);
    await page.clock.runFor(1);
    expect(await page.evaluate(() => window.admissionTest.sockets.length)).toBe(2);
    await page.evaluate(() => {
      const s = window.admissionTest.sockets[1];
      s.open(); s.frame({ type: "pong" }); s.frame({ type: "joined", sessionId: 42 });
    });
    await expect(page.locator("#status")).toHaveText("reconnecting");
    expect(await page.evaluate(() => window.admissionTest.invalidations)).toEqual([]);
    expect(await page.evaluate(() => window.admissionTest.state.isRefreshing)).toBe(false);
    await page.evaluate(() => {
      const s = window.admissionTest.sockets[1];
      s.frame({ type: "joined", sessionId: 41 });
      s.frame({ type: "joined", sessionId: 41 });
      s.frame({ type: "pong" });
    });
    await expect(page.locator("#status")).toHaveText("connected");
    const refreshKeys = [
      ["/api/sessions", "41"],
      ...["collaborators", "entries", "photos", "pins", "incomplete-pins"].map((entity) => ["/api/sessions", "41", entity]),
    ];
    expect(await page.evaluate(() => window.admissionTest.invalidations)).toEqual(refreshKeys);
    expect(await page.evaluate(() => window.admissionTest.state.isRefreshing)).toBe(true);
    await page.clock.runFor(2_000);
    expect(await page.evaluate(() => window.admissionTest.state.isRefreshing)).toBe(false);
    await page.evaluate(() => window.admissionTest.sockets[1].frame({ type: "pong" }));
    expect(await page.evaluate(() => window.admissionTest.invalidations)).toEqual(refreshKeys);
    expect(await page.evaluate(() => window.admissionTest.state.isRefreshing)).toBe(false);
    expect(await page.evaluate(() => window.admissionTest.sockets[1].sent)).toEqual([{ type: "join", sessionId: 41 }]);
  });

  test("H2 pong resets exactly the admitted silence window without restarting ping or admission", async ({ page }) => {
    await mountAdmissionHarness(page);
    await page.evaluate(() => {
      const s = window.admissionTest.sockets[0];
      s.open(); s.frame({ type: "joined", sessionId: 41 });
    });
    await expect(page.locator("#status")).toHaveText("connected");
    await page.clock.runFor(30_000);
    await page.evaluate(() => window.admissionTest.sockets[0].frame({ type: "pong" }));
    // Cross both the original silence deadline and a fresh admission deadline.
    await page.clock.runFor(19_999);
    expect(await page.evaluate(() => window.admissionTest.sockets[0].closeCalls)).toBe(0);
    expect(await page.evaluate(() => window.admissionTest.sockets[0].sent)).toEqual([
      { type: "join", sessionId: 41 }, { type: "ping" },
    ]);
    await page.clock.runFor(1);
    expect(await page.evaluate(() => window.admissionTest.sockets[0].sent)).toEqual([
      { type: "join", sessionId: 41 }, { type: "ping" }, { type: "ping" },
    ]);
    await page.clock.runFor(24_999);
    await expect(page.locator("#status")).toHaveText("connected");
    expect(await page.evaluate(() => window.admissionTest.sockets[0].closeCalls)).toBe(0);
    expect(await page.evaluate(() => window.admissionTest.invalidations)).toEqual([]);
    expect(await page.evaluate(() => window.admissionTest.state.isRefreshing)).toBe(false);
    await page.clock.runFor(1);
    expect(await page.evaluate(() => window.admissionTest.sockets[0].closeCalls)).toBe(1);
    await expect(page.locator("#status")).toHaveText("reconnecting");
  });

  test("H3 obsolete admitted heartbeat timers and callbacks cannot affect a replacement", async ({ page }) => {
    await mountAdmissionHarness(page);
    await page.evaluate(() => {
      const s = window.admissionTest.sockets[0];
      s.open(); s.frame({ type: "joined", sessionId: 41 });
    });
    await expect(page.locator("#status")).toHaveText("connected");
    await page.clock.runFor(20_000);
    await page.evaluate(() => window.admissionTest.retry());
    await expect.poll(() => page.evaluate(() => window.admissionTest.sockets.length)).toBe(2);
    await page.evaluate(() => {
      const s = window.admissionTest.sockets[1];
      s.open(); s.frame({ type: "joined", sessionId: 41 });
    });
    await expect(page.locator("#status")).toHaveText("connected");
    // The original socket's 25s ping and 45s silence deadlines pass while
    // the replacement is still inside its own 45s window.
    await page.clock.runFor(25_000);
    expect(await page.evaluate(() => window.admissionTest.sockets.map((s) => s.closeCalls))).toEqual([1, 0]);
    expect(await page.evaluate(() => window.admissionTest.sockets[0].sent)).toEqual([{ type: "join", sessionId: 41 }]);
    const before = await page.evaluate(() => ({
      sent: window.admissionTest.sockets.map((s) => s.sent),
      invalidations: window.admissionTest.invalidations,
    }));
    expect(await page.evaluate(() => window.admissionTest.sockets[0].heartbeats.length)).toBe(3);
    await page.evaluate(() => {
      const s = window.admissionTest.sockets[0];
      for (const callback of s.heartbeats) callback();
      s.staleFrame({ type: "pong" });
      s.staleFrame({ type: "joined", sessionId: 41 });
      s.error(); s.drop();
    });
    await expect(page.locator("#status")).toHaveText("connected");
    expect(await page.evaluate(() => ({
      sent: window.admissionTest.sockets.map((s) => s.sent),
      invalidations: window.admissionTest.invalidations,
    }))).toEqual(before);
    // A stale pong at t=45s must not extend the replacement's t=65s deadline.
    await page.clock.runFor(19_999);
    expect(await page.evaluate(() => window.admissionTest.sockets.map((s) => s.closeCalls))).toEqual([1, 0]);
    expect(await page.evaluate(() => window.admissionTest.sockets.length)).toBe(2);
    await page.clock.runFor(1);
    expect(await page.evaluate(() => window.admissionTest.sockets.map((s) => s.closeCalls))).toEqual([1, 1]);
    await expect(page.locator("#status")).toHaveText("reconnecting");
    await page.clock.runFor(1_000);
    expect(await page.evaluate(() => window.admissionTest.sockets.length)).toBe(3);
  });

  test("H3 unmount cancels admitted heartbeat timers and ignores queued callbacks", async ({ page }) => {
    await mountAdmissionHarness(page);
    await page.evaluate(() => {
      const s = window.admissionTest.sockets[0];
      s.open(); s.frame({ type: "joined", sessionId: 41 });
    });
    await expect(page.locator("#status")).toHaveText("connected");
    await page.clock.runFor(24_999);
    await page.evaluate(() => {
      const h = window.admissionTest; const s = h.sockets[0];
      h.unmount();
      for (const callback of s.heartbeats) callback();
      s.staleFrame({ type: "pong" }); s.error(); s.drop();
    });
    await page.clock.runFor(90_000);
    expect(await page.evaluate(() => window.admissionTest.sockets.length)).toBe(1);
    expect(await page.evaluate(() => window.admissionTest.sockets[0].closeCalls)).toBe(1);
    expect(await page.evaluate(() => window.admissionTest.sockets[0].sent)).toEqual([{ type: "join", sessionId: 41 }]);
    expect(await page.evaluate(() => window.admissionTest.invalidations)).toEqual([]);
  });

  test("R3 terminal denial clears admission, retries and buffered sends", async ({ page }) => {
    await mountAdmissionHarness(page);
    await page.evaluate(() => {
      const h = window.admissionTest; const s = h.sockets[0];
      s.open(); h.send({ type: "room", n: 1 });
      s.frame({ type: "authorization_changed", outcome: "denied_join", message: "Not authorized" });
      s.staleFrame({ type: "joined", sessionId: 41 });
      h.send({ type: "room", n: 2 });
    });
    await expect(page.locator("#status")).toHaveText("access-denied");
    await page.clock.runFor(90_000);
    expect(await page.evaluate(() => window.admissionTest.sockets.length)).toBe(1);
    expect(await page.evaluate(() => window.admissionTest.sockets[0].closeCalls)).toBe(1);
    expect(await page.evaluate(() => window.admissionTest.sockets[0].sent)).toEqual([{ type: "join", sessionId: 41 }]);
  });

  test("R3 navigation and unmount reject obsolete open, message, error and close callbacks", async ({ page }) => {
    await mountAdmissionHarness(page);
    await page.evaluate(() => {
      const h = window.admissionTest;
      h.sockets[0].open(); h.send({ type: "old-room" }); h.navigate(42);
    });
    await expect.poll(() => page.evaluate(() => window.admissionTest.sockets.length)).toBe(2);
    await page.evaluate(() => {
      const h = window.admissionTest;
      h.sockets[0].open(); // Even a delayed open from the obsolete socket.
      h.sockets[0].staleFrame({ type: "joined", sessionId: 41 });
      h.sockets[0].staleFrame({ type: "authorization_changed", outcome: "denied_join" });
      h.sockets[0].error();
      h.sockets[0].drop();
      h.sockets[1].open(); h.send({ type: "new-room" });
      h.sockets[1].frame({ type: "joined", sessionId: 41 });
    });
    await expect(page.locator("#status")).toHaveText("connecting");
    await page.evaluate(() => window.admissionTest.sockets[1].frame({ type: "joined", sessionId: 42 }));
    await expect(page.locator("#status")).toHaveText("connected");
    expect(await page.evaluate(() => window.admissionTest.sockets[1].sent)).toEqual([
      { type: "join", sessionId: 42 }, { type: "new-room" },
    ]);
    expect(await page.evaluate(() => window.admissionTest.invalidations)).toEqual([]);
    await page.evaluate(() => {
      const h = window.admissionTest;
      h.navigate(null);
    });
    await expect(page.locator("#status")).toHaveText("connecting");
    await page.evaluate(() => {
      const h = window.admissionTest;
      h.sockets[1].staleFrame({ type: "joined", sessionId: 42 });
      h.unmount();
      h.sockets[1].open(); h.sockets[1].drop();
    });
    await page.clock.runFor(90_000);
    expect(await page.evaluate(() => window.admissionTest.sockets.length)).toBe(2);
    expect(await page.evaluate(() => window.admissionTest.invalidations)).toEqual([]);
  });

  test("R3 expired authentication retains sign-in navigation without retry", async ({ page }) => {
    await mountAdmissionHarness(page);
    await page.route("**/sign-in", (route) => route.fulfill({ contentType: "text/html", body: "Sign in" }));
    await page.evaluate(() => {
      const s = window.admissionTest.sockets[0];
      s.open(); s.frame({ type: "auth_expired" });
    });
    await expect(page).toHaveURL(/\/sign-in$/);
  });

  test("R3 supersession and teardown cancel pending admission and retry timers", async ({ page }) => {
    await mountAdmissionHarness(page);
    await page.evaluate(() => {
      const h = window.admissionTest;
      h.sockets[0].open(); h.send({ type: "same-room" }); h.retry();
    });
    await expect.poll(() => page.evaluate(() => window.admissionTest.sockets.length)).toBe(2);
    await page.evaluate(() => {
      const h = window.admissionTest;
      h.sockets[0].staleFrame({ type: "joined", sessionId: 41 });
      h.sockets[0].error();
      h.sockets[1].open();
    });
    await expect(page.locator("#status")).toHaveText("connecting");
    expect(await page.evaluate(() => window.admissionTest.sockets[1].sent)).toEqual([{ type: "join", sessionId: 41 }]);
    await page.evaluate(() => window.admissionTest.unmount());
    await page.clock.runFor(90_000);
    expect(await page.evaluate(() => window.admissionTest.sockets.length)).toBe(2);
    expect(await page.evaluate(() => window.admissionTest.sockets.map((s) => s.closeCalls))).toEqual([1, 1]);
    expect(await page.evaluate(() => window.admissionTest.invalidations)).toEqual([]);
  });

  test("R3 navigation during retry cancels it and rejects the previous room sender", async ({ page }) => {
    await mountAdmissionHarness(page);
    await page.evaluate(() => {
      const h = window.admissionTest; const s = h.sockets[0];
      s.open(); s.frame({ type: "joined", sessionId: 41 });
    });
    await expect(page.locator("#status")).toHaveText("connected");
    await page.evaluate(() => {
      const h = window.admissionTest;
      h.sockets[0].drop();
      h.savedSend = h.send;
      h.send({ type: "old-room" });
      h.navigate(42);
    });
    await expect.poll(() => page.evaluate(() => window.admissionTest.sockets.length)).toBe(2);
    await page.evaluate(() => {
      const h = window.admissionTest; const s = h.sockets[1];
      h.savedSend!({ type: "obsolete-sender" });
      s.open(); h.send({ type: "new-room" });
      s.frame({ type: "joined", sessionId: 42 });
    });
    await expect(page.locator("#status")).toHaveText("connected");
    await page.clock.runFor(2_000);
    expect(await page.evaluate(() => window.admissionTest.sockets.length)).toBe(2);
    expect(await page.evaluate(() => window.admissionTest.sockets[1].sent)).toEqual([
      { type: "join", sessionId: 42 }, { type: "new-room" },
    ]);
    expect(await page.evaluate(() => window.admissionTest.invalidations)).toEqual([]);
    await page.evaluate(() => {
      const h = window.admissionTest;
      h.sockets[1].drop(); h.unmount();
    });
    await page.clock.runFor(90_000);
    expect(await page.evaluate(() => window.admissionTest.sockets.length)).toBe(2);
  });
});
