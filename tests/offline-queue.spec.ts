/**
 * @feature offline-queue
 * Guards the logout guard flow: attempting to sign out while there are
 * unsynced offline items must show a warning dialog. After cancelling and
 * clearing the queue the pending-count badge must return to 0 (or hide).
 */
import { clerk as clerkTesting, setupClerkTestingToken } from "@clerk/testing/playwright";
import { parsePublishableKey } from "@clerk/shared/keys";
import { BASE_URL, test, expect, createSessionViaApi, uploadTestPhoto } from "./fixtures";
import type { Page } from "@playwright/test";
import sharp from "sharp";
import { mountIdentityQueue } from "./helpers/queue-identity-harness";
import { initializeOfflineQueueSchema } from "./helpers/offline-queue-database";

async function unloadIsBlocked(page: Page) {
  return page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
}

test.describe("queue identity transitions @offline-queue", () => {
  test("logout and replacement fence delayed counts, retain originals and recover once", async ({ page }) => {
    await mountIdentityQueue(page);
    await expect(page.getByTestId("text-pending-count")).toHaveText("2");
    await expect(page.getByText("private A failure")).toBeVisible();
    const original = await page.evaluate(() => window.queueIdentity.snapshot("owner-A"));
    expect(await unloadIsBlocked(page)).toBe(true);
    await page.evaluate(() => {
      window.queueIdentity.hold = "getPendingCount:owner-A";
      window.queueIdentity.refresh();
    });
    await expect.poll(() => page.evaluate(() => window.queueIdentity.held.length)).toBeGreaterThan(0);
    await page.evaluate(() => window.queueIdentity.setOwner(undefined));
    await expect(page.getByTestId("text-pending-count")).toHaveCount(0);
    await expect(page.getByTestId("text-entry-sync-failed")).toHaveCount(0);
    await expect(page.getByTestId("panel-sync-failures")).toHaveCount(0);
    expect(await unloadIsBlocked(page)).toBe(false);
    await page.evaluate(() => window.queueIdentity.releaseReads());
    await expect.poll(() => page.evaluate(() => window.queueIdentity.completed.length)).toBeGreaterThan(0);
    await expect(page.getByTestId("text-pending-count")).toHaveCount(0);
    await expect(page.getByTestId("text-offline-status")).toBeVisible();
    await page.evaluate(() => window.queueIdentity.setOwner("owner-B"));
    await expect(page.getByTestId("text-pending-count")).toHaveText("1");
    await expect(page.getByText("private A failure")).toHaveCount(0);
    expect(await page.evaluate(() => window.queueIdentity.counts.every(Boolean))).toBe(true);
    expect(await page.evaluate(() => window.queueIdentity.submitted)).toEqual([]);
    expect(await page.evaluate(() => window.queueIdentity.snapshot("owner-A"))).toEqual(original);
    await page.evaluate(() => window.queueIdentity.setOwner("owner-A"));
    await expect(page.getByTestId("text-pending-count")).toHaveText("2");
    // Recovery uses the real failed-entry retry and both durable original records.
    await page.evaluate(() => window.queueIdentity.online(true));
    await expect(page.getByTestId("button-retry-all-failed")).toBeVisible();
    await page.getByTestId("button-retry-all-failed").click();
    await expect(page.getByTestId("network-status-indicator")).toHaveCount(0);
    const recovered = await page.evaluate(() => ({
      submitted: window.queueIdentity.submitted,
      accepted: window.queueIdentity.accepted,
    }));
    expect(recovered.submitted.every(item => item.owner === "owner-A")).toBe(true);
    expect(recovered.submitted.filter(item => item.key === "A-photo")).toHaveLength(1);
    expect(recovered.submitted.filter(item => item.key === "A-failed")).toHaveLength(1);
    expect(recovered.accepted).toContain("A-photo");
    expect(await page.evaluate(() => window.queueIdentity.snapshot("owner-A"))).toEqual({ photos: [], entries: [] });
    expect(await page.evaluate(() => window.queueIdentity.snapshot("owner-B"))).toMatchObject({
      entries: [{ id: "B-entry", userId: "owner-B" }],
    });
  });

  test("the count assertions detect the previous logout defect", async ({ page }) => {
    await mountIdentityQueue(page, { oldCount: true });
    await expect(page.getByTestId("text-pending-count")).toHaveText("2");
    await page.evaluate(() => window.queueIdentity.setOwner(undefined));
    await expect(page.getByTestId("text-pending-count")).toHaveText("2");
  });

  test("returning to A does not revive A's previous count generation", async ({ page }) => {
    await mountIdentityQueue(page);
    await expect(page.getByTestId("text-pending-count")).toHaveText("2");
    await page.evaluate(() => {
      window.queueIdentity.hold = "getPendingCount:owner-A";
      window.queueIdentity.refresh();
    });
    await expect.poll(() => page.evaluate(() => window.queueIdentity.held.length)).toBe(1);
    await page.evaluate(() => window.queueIdentity.setOwner("owner-B"));
    await expect(page.getByTestId("text-pending-count")).toHaveText("1");
    await page.evaluate(async () => {
      const path = "/src/lib/offlineQueue.ts";
      const queue = await import(path);
      await queue.saveEntryToQueue({ id: "A-new", userId: "owner-A", sessionId: 41,
        data: { aisle: "new" }, createdAt: Date.now() });
      window.queueIdentity.setOwner("owner-A");
    });
    await expect(page.getByTestId("text-pending-count")).toHaveText("3");
    await page.evaluate(() => window.queueIdentity.releaseReads());
    await expect.poll(() => page.evaluate(() => window.queueIdentity.completed.length)).toBe(1);
    await expect(page.getByTestId("text-pending-count")).toHaveText("3");
    expect(await page.evaluate(() => window.queueIdentity.counts.every(Boolean))).toBe(true);
  });

  test("a late photo upload cannot register after logout or under the replacement owner", async ({ page }) => {
    await mountIdentityQueue(page, { activePhoto: true });
    await expect(page.getByTestId("text-syncing-status")).toBeVisible();
    const original = await page.evaluate(() => window.queueIdentity.snapshot("owner-A"));
    await page.evaluate(() => window.queueIdentity.setOwner(undefined));
    await expect(page.getByTestId("network-status-indicator")).toHaveCount(0);
    expect(await unloadIsBlocked(page)).toBe(false);
    await page.evaluate(() => window.queueIdentity.setOwner("owner-B"));
    await expect(page.getByTestId("text-pending-status")).toHaveText("1 pending");
    await page.evaluate(() => window.queueIdentity.networkReleases.shift()?.());
    await expect.poll(() => page.evaluate(() => window.queueIdentity.settled)).toBe(1);
    await expect(page.getByTestId("text-pending-status")).toHaveText("1 pending");
    expect(await page.evaluate(() => window.queueIdentity.submitted.map(item => item.key)))
      .toEqual(["upload:photo-A-photo.jpg"]);
    expect(await page.evaluate(() => window.queueIdentity.snapshot("owner-A"))).toEqual(original);
  });

  test("late old drain cannot clear replacement activity or publish failure details", async ({ page }) => {
    await mountIdentityQueue(page, { active: true });
    await expect(page.getByTestId("text-syncing-status")).toBeVisible();
    const original = await page.evaluate(() => window.queueIdentity.snapshot("owner-A"));
    await page.evaluate(() => window.queueIdentity.setOwner(undefined));
    await expect(page.getByTestId("network-status-indicator")).toHaveCount(0);
    expect(await unloadIsBlocked(page)).toBe(false);
    // B has its own eligible entry; its request remains held while A finishes.
    await page.evaluate(async () => {
      const path = "/src/lib/offlineQueue.ts";
      const queue = await import(path);
      await queue.clearEntryInFlight("B-entry", "owner-B");
      window.queueIdentity.networkOwner = "owner-B";
      window.queueIdentity.setOwner("owner-B");
    });
    await expect.poll(() => page.evaluate(() => window.queueIdentity.submitted.length)).toBe(2);
    await expect(page.getByTestId("text-syncing-status")).toBeVisible();
    await page.evaluate(() => window.queueIdentity.networkReleases.shift()?.());
    await expect.poll(() => page.evaluate(() => window.queueIdentity.settled)).toBe(1);
    await expect(page.getByTestId("text-syncing-status")).toBeVisible();
    await expect(page.getByTestId("panel-sync-failures")).toHaveCount(0);
    expect(await page.evaluate(() => window.queueIdentity.snapshot("owner-A"))).toEqual(original);
    expect(await page.evaluate(() => window.queueIdentity.submitted)).toEqual([
      { owner: "owner-A", key: "A-active" }, { owner: "owner-B", key: "B-entry" },
    ]);
    await page.evaluate(() => window.queueIdentity.networkReleases.shift()?.());
    await expect(page.getByTestId("network-status-indicator")).toHaveCount(0);
  });

  test("A to B to A and unmount reject late failure restoration", async ({ page }) => {
    await mountIdentityQueue(page);
    await expect(page.getByTestId("text-pending-count")).toHaveText("2");
    await page.evaluate(() => {
      window.queueIdentity.hold = "getFailedQueuedEntries:owner-A";
      window.queueIdentity.setOwner("owner-B");
    });
    await expect(page.getByTestId("text-pending-count")).toHaveText("1");
    await page.evaluate(() => window.queueIdentity.setOwner("owner-A"));
    await expect.poll(() => page.evaluate(() => window.queueIdentity.held.length)).toBeGreaterThan(0);
    await page.evaluate(() => window.queueIdentity.setOwner("owner-B"));
    await expect(page.getByTestId("text-pending-count")).toHaveText("1");
    await page.evaluate(() => window.queueIdentity.releaseReads());
    await expect.poll(() => page.evaluate(() => window.queueIdentity.completed.length)).toBeGreaterThan(0);
    await expect(page.getByText("private A failure")).toHaveCount(0);
    await page.evaluate(() => {
      window.queueIdentity.hold = "getPendingCount:owner-B";
      window.queueIdentity.refresh();
    });
    await expect.poll(() => page.evaluate(() => window.queueIdentity.releases.length)).toBeGreaterThan(0);
    await page.evaluate(() => {
      window.queueIdentity.unmount();
      window.queueIdentity.releaseReads();
    });
    expect(await unloadIsBlocked(page)).toBe(false);
    expect(await page.evaluate(() => window.queueIdentity.submitted)).toEqual([]);
  });
});

declare global {
  interface Window {
    __queueFailure?: "recovery" | "read";
    queueIndicatorFixture: {
      scans: number;
      recoveries: number;
      appearances: string[];
      submitted: string[];
      release: () => void;
      reconnect: () => void;
    };
  }
}

async function delayQueueReads(page: Page) {
  // Delay after the transaction finishes (never hold an IDB transaction open
  // across a timer). The observer sees intermediate React commits, not just the
  // final hidden state. Count completed drains independently of pending reads.
  await page.route("**/src/lib/offlineQueue.ts", async route => {
    const response = await route.fetch();
    let body = await response.text();
    for (const name of ["getQueuedEntries", "getQueuedPhotos"]) {
      body = body.replace(`async function ${name}(`, `async function original_${name}(`);
      body += `\nexport async function ${name}(...args) {
        if (window.__queueFailure === "read") throw new Error("fixture queue read failed");
        const result = await original_${name}(...args);
        await new Promise(resolve => setTimeout(resolve, 200));
        ${name === "getQueuedPhotos" ? "window.queueIndicatorFixture.scans++;" : ""}
        return result;
      }\n`;
    }
    body = body.replace("async function clearStaleInFlight(", "async function original_clearStaleInFlight(");
    body += `\nexport async function clearStaleInFlight(...args) {
      if (window.__queueFailure === "recovery") throw new Error("fixture recovery failed");
      await original_clearStaleInFlight(...args);
      window.queueIndicatorFixture.recoveries++;
    }\n`;
    await route.fulfill({ response, body });
  });
}

// Real hook, indicator and IndexedDB, with a fixed authenticated identity and
// page-owned API responses. Nothing is submitted to a real account or service.
async function mountQueueIndicator(
  page: Page,
  mode: "empty" | "fresh" | "active" | "fresh-photo" | "active-photo" | "failed" | "recovery-error",
  oldActivity = false,
) {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/src/hooks/use-auth.ts", route => route.fulfill({
    contentType: "application/javascript",
    body: `const aliases = []; export const useAuth = () => ({
      identityId: "indicator-owner", identityAliases: aliases
    });`,
  }));
  await delayQueueReads(page);
  // Safe negative control: recreate the old state transition only in this
  // disposable page's served module, without editing application source.
  if (oldActivity) await page.route("**/src/hooks/use-network-status.ts", async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace(
      "syncingRef.current = true;",
      "syncingRef.current = true; setIsSyncing(true);",
    );
    await route.fulfill({ response, body });
  });
  await page.route("**/__queue-indicator-fixture", route => route.fulfill({
    contentType: "text/html",
    body: `<!doctype html><div id="root"></div><script type="module">
      import RefreshRuntime from "/@react-refresh";
      RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$ = () => {};
      window.$RefreshSig$ = () => (type) => type;
      window.__vite_plugin_react_preamble_installed__ = true;
    </script><script type="module">
      import React from "/@id/react";
      import ReactDOM from "/@id/react-dom/client";
      import { NetworkStatusIndicator } from "/src/components/NetworkStatusIndicator.tsx";
      import * as queue from "/src/lib/offlineQueue.ts";
      const h = window.queueIndicatorFixture = {
        scans: 0, recoveries: 0, appearances: [], submitted: [], release: () => {}, reconnect: () => {}
      };
      const observe = () => {
        const status = document.querySelector('[data-testid="text-syncing-status"]');
        if (status) h.appearances.push(status.textContent);
      };
      new MutationObserver(observe).observe(document.documentElement, {
        childList: true, subtree: true, characterData: true
      });
      const mode = ${JSON.stringify(mode)};
      const record = { id: "fixture-entry", userId: "indicator-owner", sessionId: 41,
        data: { aisle: "A", footage: 10 }, createdAt: Date.now() };
      // Foreign records must never affect activity or be submitted.
      await queue.saveEntryToQueue({ ...record, id: "foreign", userId: "foreign-owner" });
      if (mode.endsWith("-photo")) {
        await queue.saveToQueue({ ...record, id: "fixture-photo", registrationKey: "fixture-photo",
          blob: new Blob(["fixture"], { type: "image/jpeg" }), aisle: "A", section: "1", notes: "",
          isReceiving: false, isOnFloor: false,
          ...(mode === "fresh-photo" ? { inFlight: true, claimedAt: Date.now() } : {})
        });
      } else if (mode !== "empty" && mode !== "recovery-error") {
        await queue.saveEntryToQueue({ ...record,
          ...(mode === "fresh" ? { inFlight: true, claimedAt: Date.now() } : {}),
          ...(mode === "failed" ? { permanentlyFailed: true, failureReason: "Server error (500)" } : {})
        });
      }
      if (mode === "recovery-error") {
        indexedDB.open = () => { throw new Error("fixture database unavailable"); };
      }
      window.fetch = async (url, options) => {
        if (String(url) === "/api/sessions/41/entries" && options?.method === "POST") {
          h.submitted.push(options.headers["Idempotency-Key"]);
          await new Promise(resolve => { h.release = resolve; });
          return new Response(JSON.stringify({ id: 101 }), {
            status: 200, headers: { "Content-Type": "application/json" }
          });
        }
        if (String(url) === "/api/uploads/direct" && options?.method === "POST") {
          h.submitted.push("fixture-photo-upload");
          await new Promise(resolve => { h.release = resolve; });
          return new Response(JSON.stringify({ objectPath: "/objects/fixture-photo" }), { status: 200 });
        }
        if (String(url) === "/api/sessions/41/photos" && options?.method === "POST") {
          h.submitted.push(JSON.parse(options.body).registrationKey);
          return new Response(JSON.stringify({ id: 102 }), { status: 200 });
        }
        throw new Error("Unexpected fixture request: " + url);
      };
      function Fixture() {
        const [wsStatus, setStatus] = React.useState("connected");
        h.reconnect = () => setStatus("reconnecting");
        return React.createElement(NetworkStatusIndicator, { wsStatus, reconnectCountdown: 4 });
      }
      ReactDOM.createRoot(document.getElementById("root")).render(React.createElement(Fixture));
    </script>`,
  }));
  await page.goto("/__queue-indicator-fixture");
  if (mode !== "recovery-error") {
    await expect.poll(async () => {
      expect(errors, "fixture modules must load before testing queue behavior").toEqual([]);
      return page.evaluate(() => window.queueIndicatorFixture?.scans);
    }).toBeGreaterThan(0);
  }
}

test.describe("queue indicator activity @offline-queue", () => {
  test("authenticated mobile startup and idle sweeps stay silent", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => {
      const h: Window["queueIndicatorFixture"] = window.queueIndicatorFixture = {
        scans: 0, recoveries: 0, appearances: [], submitted: [],
        release: () => {}, reconnect: () => {},
      };
      new MutationObserver(() => {
        const syncing = document.querySelector('[data-testid="text-syncing-status"]');
        if (syncing) h.appearances.push(syncing.textContent || "");
      }).observe(document, { childList: true, subtree: true, characterData: true });
    });
    await delayQueueReads(page);
    await page.goto("/");
    await expect(page.getByTestId("text-dashboard-title")).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.queueIndicatorFixture.recoveries),
      { timeout: 18_000 }).toBeGreaterThanOrEqual(4);
    await page.waitForTimeout(700);
    expect(await page.evaluate(() => window.queueIndicatorFixture.appearances)).toEqual([]);
    await expect(page.getByTestId("network-status-indicator")).toHaveCount(0);
  });

  for (const mode of ["empty", "fresh", "fresh-photo", "failed"] as const) {
    test(`idle-sweep-no-flash ${mode}`, async ({ page }) => {
      await mountQueueIndicator(page, mode);
      const before = await page.evaluate(() => window.queueIndicatorFixture.recoveries);
      // Real five-second scheduling, with reads delayed 200ms. Observe multiple
      // complete sweeps rather than relying on a final hidden-state assertion.
      await expect.poll(() => page.evaluate(() => window.queueIndicatorFixture.recoveries),
        { timeout: 18_000 }).toBeGreaterThanOrEqual(before + 3);
      // Include both delayed queue reads after the final recovery callback.
      await page.waitForTimeout(700);
      expect(await page.evaluate(() => window.queueIndicatorFixture.appearances)).toEqual([]);
      expect(await page.evaluate(() => window.queueIndicatorFixture.submitted)).toEqual([]);
      if (mode === "empty") await expect(page.getByTestId("network-status-indicator")).toHaveCount(0);
      if (mode === "failed") await expect(page.getByTestId("text-entry-sync-failed")).toBeVisible();
    });
  }

  test("observer detects the old idle activity transition", async ({ page }) => {
    await mountQueueIndicator(page, "empty", true);
    await expect.poll(() => page.evaluate(() => window.queueIndicatorFixture.appearances.length))
      .toBeGreaterThan(0);
    expect(await page.evaluate(() => window.queueIndicatorFixture.appearances))
      .toContain("Syncing...");
  });

  for (const mode of ["active", "fresh", "active-photo", "fresh-photo"] as const) {
    test(`active-sync-visibility and claim expiry ${mode}`, async ({ page }) => {
      await mountQueueIndicator(page, mode);
      if (mode.startsWith("fresh")) {
        expect(await page.evaluate(() => window.queueIndicatorFixture.submitted)).toEqual([]);
        // Advance claim age only, preserving the real periodic sweep callback.
        await page.evaluate(() => {
          const now = Date.now;
          Date.now = () => now() + 121_000;
        });
      }
      await expect(page.getByTestId("text-syncing-status")).toBeVisible({ timeout: 10_000 });
      const isPhoto = mode.endsWith("-photo");
      expect(await page.evaluate(() => window.queueIndicatorFixture.submitted))
        .toEqual([isPhoto ? "fixture-photo-upload" : "fixture-entry"]);
      await page.evaluate(() => window.queueIndicatorFixture.release());
      await expect(page.getByTestId("network-status-indicator")).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => window.queueIndicatorFixture.scans))
        .toBeGreaterThan(3);
      expect(await page.evaluate(() => window.queueIndicatorFixture.submitted))
        .toEqual(isPhoto ? ["fixture-photo-upload", "fixture-photo"] : ["fixture-entry"]);
    });
  }

  for (const failure of ["recovery", "read"] as const) {
    test(`post-startup ${failure} failure is visible and recovers once`, async ({ page }) => {
      const rejections: string[] = [];
      page.on("pageerror", error => rejections.push(error.message));
      await mountQueueIndicator(page, "active");
      // Initial drain already claimed the entry; finish it, then fail later work.
      await expect.poll(() => page.evaluate(() => window.queueIndicatorFixture.submitted.length))
        .toBe(1);
      await page.evaluate(() => window.queueIndicatorFixture.release());
      await expect(page.getByTestId("network-status-indicator")).toHaveCount(0);
      const submittedBefore = await page.evaluate(() => window.queueIndicatorFixture.submitted.length);
      const appearancesBefore = await page.evaluate(() => window.queueIndicatorFixture.appearances.length);
      await page.evaluate(f => { window.__queueFailure = f; }, failure);
      await expect(page.getByTestId("text-queue-recovery-failed")).toBeVisible({ timeout: 12_000 });
      expect(await page.evaluate(() => window.queueIndicatorFixture.submitted.length)).toBe(submittedBefore);
      expect(await page.evaluate(() => window.queueIndicatorFixture.appearances.length)).toBe(appearancesBefore);
      await page.evaluate(() => { window.__queueFailure = undefined; });
      await expect(page.getByTestId("text-queue-recovery-failed")).toHaveCount(0, { timeout: 12_000 });
      expect(await page.evaluate(() => window.queueIndicatorFixture.submitted.length)).toBe(submittedBefore);
      expect(rejections).toEqual([]);
    });
  }

  test("genuine offline reconnect and recovery warnings remain visible", async ({ page }) => {
    await mountQueueIndicator(page, "empty");
    await page.context().setOffline(true);
    await expect(page.getByTestId("text-offline-status")).toBeVisible();
    await page.context().setOffline(false);
    await page.evaluate(() => window.queueIndicatorFixture.reconnect());
    await expect(page.getByTestId("text-ws-reconnecting-mobile")).toHaveText("Reconnecting in 4s…");
    await mountQueueIndicator(page, "recovery-error");
    await expect(page.getByTestId("text-queue-recovery-failed")).toBeVisible();
    await expect(page.getByTestId("button-reload-queue-recovery")).toBeVisible();
  });
});

test.describe("Flagged capture queue association @mobile-image-orientation", () => {
  for (const drainer of ["global", "local"] as const) {
    test(`${drainer} recovery retains capture metadata and leaves legacy photos unlinked`, async ({
      page, request, cleanupIds,
    }) => {
      const session = await createSessionViaApi(request, `Flagged queue ${drainer} ${Date.now()}`);
      cleanupIds.push(session.id);
      const parent = await uploadTestPhoto(request, session.id);
      const otherParent = await uploadTestPhoto(request, session.id);
      const pinIds: number[] = [];
      for (const [photoId, label] of [[parent.id, "019"], [otherParent.id, "020"]] as const) {
        const response = await request.post(`/api/photos/${photoId}/pins`, {
          data: { label, xPercent: 30, yPercent: 45, reelCount: 1, flagged: true, flagReason: "Close-up needed" },
        });
        expect(response.ok()).toBe(true);
        pinIds.push((await response.json()).id);
      }
      // Keep queue consumers offline while allowing navigation/API reads. The
      // real offline/online events and real IndexedDB control both drainers.
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "onLine", { configurable: true, value: false });
      });
      await page.setViewportSize({ width: 390, height: 844 });
      const enterCapture = async (pinId: number) => {
        await page.goto(`/session/${session.id}?tab=flagged`);
        await page.getByTestId("button-toggle-mobile").click();
        await page.getByTestId(`button-edit-mobile-${pinId}`).click();
        await page.getByTestId(`button-reshoot-mobile-${pinId}`).click();
        await expect(page.getByTestId("text-detail-shot-banner")).toBeVisible();
      };
      await enterCapture(pinIds[0]);
      const image = await sharp({ create: { width: 24, height: 32, channels: 3, background: "orange" } })
        .jpeg().toBuffer();
      await page.getByTestId("input-mobile-file").setInputFiles({
        name: "queued-pin-019.jpg", mimeType: "image/jpeg", buffer: image,
      });
      const queuedPhotos = () => page.evaluate(async sessionId => {
        const modulePath = "/src/lib/offlineQueue.ts";
        const queue = await import(modulePath) as typeof import("../client/src/lib/offlineQueue");
        const user = await (await fetch("/api/auth/user")).json();
        return (await queue.getQueuedPhotos(sessionId, user.id)).map(({ blob, ...record }) => record);
      }, session.id);
      await expect.poll(queuedPhotos).toHaveLength(1);
      const [captured] = await queuedPhotos();
      expect(captured).toMatchObject({ parentPhotoId: parent.id, linkedPinLabel: "019", isDetailShot: true });
      await page.evaluate(async sessionId => {
        const modulePath = "/src/lib/offlineQueue.ts";
        const queue = await import(modulePath) as typeof import("../client/src/lib/offlineQueue");
        const user = await (await fetch("/api/auth/user")).json();
        const [photo] = await queue.getQueuedPhotos(sessionId, user.id);
        const { parentPhotoId, linkedPinLabel, isDetailShot, ...ordinary } = photo;
        await queue.saveToQueue({ ...ordinary, id: "ordinary-control", registrationKey: "ordinary-control" });
        // Compatibility record predating registration keys and detail metadata.
        await queue.saveToQueue({
          ...ordinary, id: "legacy-control", registrationKey: undefined,
        } as unknown as import("../client/src/lib/offlineQueue").QueuedPhoto);
      }, session.id);
      if (drainer === "global") {
        await page.goto("/"); // Capture unmounted; global startup owns recovery.
      } else {
        await enterCapture(pinIds[1]); // Local restore while a different parent/pin is active.
      }
      expect(await queuedPhotos()).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: captured.id, parentPhotoId: parent.id, linkedPinLabel: "019" }),
      ]));
      let uploads = 0;
      let lostResponse = false;
      const registrationKeys: string[] = [];
      // Count successful byte uploads, not Clerk redirect/handshake requests.
      page.on("response", response => {
        if (response.request().method() === "POST" && new URL(response.url()).pathname === "/api/uploads/direct" && response.ok()) uploads++;
      });
      await page.route(`**/api/sessions/${session.id}/photos`, async route => {
        if (route.request().method() !== "POST") return route.continue();
        const body = route.request().postDataJSON();
        registrationKeys.push(body.registrationKey);
        if (drainer === "global" && body.registrationKey === captured.registrationKey && !lostResponse) {
          const response = await request.post(`/api/sessions/${session.id}/photos`, { data: body });
          expect(response.ok(), `initial registration: ${response.status()} ${await response.text()}`).toBe(true);
          lostResponse = true;
          return route.abort("connectionreset");
        }
        return route.continue();
      });
      const reconnect = () => page.evaluate(() => {
        Object.defineProperty(navigator, "onLine", { configurable: true, value: true });
        window.dispatchEvent(new Event("online"));
      });
      await reconnect();
      if (drainer === "global") {
        await expect.poll(() => lostResponse).toBe(true);
        await expect.poll(async () => (await queuedPhotos()).find(photo => photo.id === captured.id)?.inFlight)
          .toBe(false);
        const pending = (await queuedPhotos()).find(photo => photo.id === captured.id);
        expect(pending?.uploadedObjectPath).toBeTruthy();
        await page.reload(); // The uploaded object/key and association survive reload.
        await reconnect();
      }
      await expect.poll(async () => (await request.get(`/api/sessions/${session.id}/photos`)).json()
        .then((photos: any[]) => photos.filter(photo => photo.registrationKey).length),
      { timeout: 25_000 }).toBe(3);
      const response = await request.get(`/api/sessions/${session.id}/photos`);
      expect(response.ok()).toBe(true);
      const persisted = await response.json() as any[];
      expect(persisted.filter(photo => photo.registrationKey === captured.registrationKey))
        .toMatchObject([{ parentPhotoId: parent.id, linkedPinLabel: "019", isDetailShot: true }]);
      for (const key of ["ordinary-control", "legacy-control"]) {
        expect(persisted.find(photo => photo.registrationKey === key))
          .toMatchObject({ parentPhotoId: null, linkedPinLabel: null, isDetailShot: false });
      }
      for (const overviewId of [parent.id, otherParent.id]) {
        expect(persisted.find(photo => photo.id === overviewId))
          .toMatchObject({ parentPhotoId: null, linkedPinLabel: null, isDetailShot: false });
      }
      await expect.poll(queuedPhotos).toHaveLength(0);
      expect(uploads).toBe(3);
      if (drainer === "local") await expect(page.getByTestId("button-detail-save-unflag")).toHaveCount(0);
      if (drainer === "global") {
        expect(registrationKeys.filter(key => key === captured.registrationKey).length).toBeGreaterThanOrEqual(2);
      }
    });
  }
});

const protectedPaths = (sessionId: number) => [
  `/api/sessions/${sessionId}`,
  `/api/sessions/${sessionId}/entries`,
  `/api/sessions/${sessionId}/photos`,
  `/api/sessions/${sessionId}/pins`,
];

async function createProtectedUpload(
  request: import("@playwright/test").APIRequestContext,
  sessionId: number,
) {
  const pngBuffer = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  const uploadResponse = await request.post("/api/uploads/direct", {
    multipart: {
      file: {
        name: "offline-cache-test.png",
        mimeType: "image/png",
        buffer: pngBuffer,
      },
    },
  });
  if (!uploadResponse.ok()) {
    throw new Error(
      `protected upload failed: ${uploadResponse.status()} ${await uploadResponse.text()}`,
    );
  }
  const upload = await uploadResponse.json();
  const photoResponse = await request.post(`/api/sessions/${sessionId}/photos`, {
    data: {
      objectStorageKey: upload.objectPath,
      originalFilename: "offline-cache-test.png",
      mimeType: "image/png",
      fileSize: pngBuffer.byteLength,
      aisle: "A",
      section: "1",
      notes: "",
      isDetailShot: false,
    },
  });
  if (!photoResponse.ok()) {
    throw new Error(
      `photo registration failed: ${photoResponse.status()} ${await photoResponse.text()}`,
    );
  }
  return upload.objectPath as string;
}

async function installServiceWorker(page: import("@playwright/test").Page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
  });
  if (!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))) {
    await page.reload();
  }
  await expect.poll(
    () => page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
  ).toBe(true);
}

async function seedOfflineQueueRecord(page: import("@playwright/test").Page) {
  await initializeOfflineQueueSchema(page);
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open("reel-counter-offline");
    request.onsuccess = () => {
      const transaction = request.result.transaction("entry-queue", "readwrite");
      transaction.objectStore("entry-queue").put({
        id: "worker-upgrade-preservation",
        sessionId: 1,
        userId: "worker-test",
        data: {},
        createdAt: Date.now(),
      });
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    };
    request.onerror = () => reject(request.error);
  }));
}

async function installServiceWorkerWithCacheFailure(
  page: import("@playwright/test").Page,
  request: import("@playwright/test").APIRequestContext,
  failure: "open" | "put",
) {
  const workerResponse = await request.get("/sw.js");
  expect(workerResponse.ok()).toBe(true);
  const source = await workerResponse.text();
  const rewrittenSource = source.replaceAll("caches.open", "testCaches.open");
  const cacheFailureHook =
    failure === "open"
      ? `
let testCacheOpenCount = 0;
const testCaches = Object.create(caches);
testCaches.open = (...args) => {
  testCacheOpenCount += 1;
  if (testCacheOpenCount > 2) {
    return Promise.reject(new Error("forced cache.open failure"));
  }
  return caches.open(...args);
};
`
      : `
const testCaches = Object.create(caches);
testCaches.open = (...args) =>
  caches.open(...args).then((cache) => new Proxy(cache, {
    get(target, property) {
      if (property === "put") {
        return () => Promise.reject(new Error("forced cache.put failure"));
      }
      const value = Reflect.get(target, property);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }));
`;

  await page.route("**/sw.js", (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: rewrittenSource.replace("const CACHE_NAME", `${cacheFailureHook}\nconst CACHE_NAME`),
    }),
  );
  await page.evaluate(async () => {
    await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
  });
  if (!(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))) {
    await page.reload();
  }
  await expect.poll(
    () => page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
  ).toBe(true);
}

async function putLegacyProtectedCache(
  page: import("@playwright/test").Page,
  paths: string[],
  uploadPath: string,
) {
  await page.evaluate(async ({ paths, uploadPath }) => {
    const apiCache = await caches.open("reel-counter-api-v1");
    await Promise.all(
      paths.map((path) =>
        apiCache.put(
          path,
          new Response(JSON.stringify({ secret: "legacy-protected-response" }), {
            headers: { "Content-Type": "application/json" },
          }),
        ),
      ),
    );
    const shellCache = await caches.open("reel-counter-v1");
    await shellCache.put(
      uploadPath,
      new Response("legacy-protected-photo", {
        headers: { "Content-Type": "image/png" },
      }),
    );
  }, { paths, uploadPath });
}

async function clearOfflineQueue(page: import("@playwright/test").Page) {
  await initializeOfflineQueueSchema(page);
  await page.evaluate(() => {
    return new Promise<void>((resolve, reject) => {
      const req = indexedDB.open("reel-counter-offline");
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("entry-queue")) { resolve(); return; }
        const tx = db.transaction("entry-queue", "readwrite");
        tx.objectStore("entry-queue").clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  });
}

test.describe("offline queue warning @offline-queue", () => {
  test("script cache admits only valid application assets and cleans legacy errors", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: BASE_URL,
      storageState: { cookies: [], origins: [] },
    });
    const assetPath = "/assets/e2e-valid.js";
    await context.route(`**${assetPath}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/javascript",
        body: "export const e2eCacheFixture = true;",
      });
    });
    const page = await context.newPage();

    try {
      await page.goto("/");
      await seedOfflineQueueRecord(page);
      await page.evaluate(async () => {
        const cache = await caches.open("reel-counter-v1");
        await cache.put(
          "/assets/legacy-error.js",
          new Response("<!doctype html><title>error</title>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          }),
        );
        await cache.put(
          "/auth/clerk.js",
          new Response("legacy auth transport", {
            status: 200,
            headers: { "Content-Type": "application/javascript" },
          }),
        );
      });

      await installServiceWorker(page);
      await expect.poll(
        () => page.evaluate(() => caches.match("/assets/legacy-error.js").then(Boolean)),
      ).toBe(false);
      expect(
        await page.evaluate(() => caches.match("/auth/clerk.js").then(Boolean)),
      ).toBe(false);

      const validAsset = await page.evaluate(async (path) => {
        const cache = await caches.open("reel-counter-v1");
        await cache.delete(path);
        const response = await fetch(path);
        return {
          status: response.status,
          contentType: response.headers.get("content-type"),
        };
      }, assetPath);
      expect(validAsset.status).toBe(200);
      expect(validAsset.contentType).toContain("javascript");
      await expect.poll(
        () => page.evaluate((path) => caches.match(path).then(Boolean), assetPath),
      ).toBe(true);

      const rejected = await page.evaluate(async () => {
        const htmlResponse = await fetch("/assets/missing-script.js");
        const authResponse = await fetch("/api/__clerk/missing.js");
        await new Promise((resolve) => setTimeout(resolve, 100));
        return {
          htmlStatus: htmlResponse.status,
          htmlType: htmlResponse.headers.get("content-type"),
          htmlCached: Boolean(await caches.match("/assets/missing-script.js")),
          authCached: Boolean(await caches.match("/api/__clerk/missing.js")),
        };
      });
      expect(
        rejected.htmlStatus >= 400 || rejected.htmlType?.includes("text/html"),
      ).toBe(true);
      expect(rejected.htmlCached).toBe(false);
      expect(rejected.authCached).toBe(false);

      await initializeOfflineQueueSchema(page);
      expect(await page.evaluate(() => new Promise<boolean>((resolve, reject) => {
        const request = indexedDB.open("reel-counter-offline");
        request.onsuccess = () => {
          const transaction = request.result.transaction("entry-queue", "readonly");
          const getRequest = transaction.objectStore("entry-queue").get("worker-upgrade-preservation");
          getRequest.onsuccess = () => resolve(Boolean(getRequest.result));
          getRequest.onerror = () => reject(getRequest.error);
        };
        request.onerror = () => reject(request.error);
      }))).toBe(true);
    } finally {
      await context.close();
    }
  });

  test("logout and identity changes cannot expose legacy protected caches offline", async ({
    context,
    page,
    request,
  }) => {
    const sessionResponse = await request.post("/api/sessions", {
      data: { name: `Offline Guard ${Date.now()}`, location: null },
    });
    expect(sessionResponse.ok()).toBe(true);
    const sess = await sessionResponse.json() as { id: number };
    try {
      const paths = protectedPaths(sess.id);
      const objectPath = await createProtectedUpload(request, sess.id);
      const uploadPath = objectPath.startsWith("/")
        ? objectPath
        : `/uploads/${objectPath}`;

      await page.goto("/");
      await installServiceWorker(page);
      await expect(page.getByTestId("text-dashboard-title")).toBeVisible();

      for (const path of paths) {
        const response = await page.request.get(path);
        expect(response.headers()["cache-control"]).toContain("no-store");
      }

      const uploadResponse = await page.evaluate(async (uploadPath) => {
        const response = await fetch(uploadPath);
        return {
          status: response.status,
          cacheControl: response.headers.get("cache-control"),
          byteLength: (await response.arrayBuffer()).byteLength,
        };
      }, uploadPath);
      expect(uploadResponse.status).toBe(200);
      expect(uploadResponse.cacheControl).toContain("no-store");
      expect(uploadResponse.byteLength).toBeGreaterThan(0);
      expect(await page.evaluate((path) => caches.match(path).then(Boolean), uploadPath)).toBe(false);

      const cleanupResponse = await request.delete(`/api/sessions/${sess.id}/permanent`);
      expect(cleanupResponse.ok()).toBe(true);
      await putLegacyProtectedCache(page, paths, uploadPath);
      await page.getByTestId("button-logout").click();
      await expect(page.locator('[data-testid="button-login"]')).toBeVisible();
      await expect.poll(
        () => page.evaluate(() => caches.has("reel-counter-api-v1")),
      ).toBe(false);
      expect(await page.evaluate((path) => caches.match(path).then(Boolean), uploadPath)).toBe(false);

      await page.goto("/");
      await expect.poll(
        () => page.evaluate(() => caches.has("reel-counter-api-v1")).catch(() => null),
        { timeout: 15_000 },
      ).toBe(false);
      expect(await page.evaluate((path) => caches.match(path).then(Boolean), uploadPath)).toBe(false);
      expect((await context.request.get("/api/auth/user")).status()).toBe(401);
      await expect(page.locator('[data-testid="button-login"]')).toBeVisible();

      // Even if stale protected responses appear after cleanup, the current
      // network-only worker must never consult them during offline fallback.
      await putLegacyProtectedCache(page, paths, uploadPath);
      await context.setOffline(true);
      const results = await page.evaluate(async (paths) =>
        Promise.all(paths.map(async (path) => {
          const response = await fetch(path);
          return { status: response.status, body: await response.text() };
        })), paths);
      expect(results).toEqual(
        paths.map(() => ({ status: 503, body: '{"error":"offline"}' })),
      );
      const offlineUpload = await page.evaluate(async (path) => {
        const response = await fetch(path);
        return { status: response.status, body: await response.text() };
      }, uploadPath);
      expect(offlineUpload).toEqual({ status: 503, body: "" });

      const shellResponse = await page.evaluate(async () => {
        const response = await fetch("/", { headers: { Accept: "text/html" } });
        return { status: response.status, text: await response.text() };
      });
      expect(shellResponse.status).toBe(200);
      expect(shellResponse.text).toContain('<div id="root"></div>');
    } finally {
      await context.setOffline(false);
      await request.delete(`/api/sessions/${sess.id}`).catch(() => {});
      await request.delete(`/api/sessions/${sess.id}/permanent`).catch(() => {});
    }
  });

  test("public cache writes survive offline use and handled storage failures", async ({
    browser,
    request,
  }) => {
    const context = await browser.newContext({
      baseURL: BASE_URL,
      storageState: { cookies: [], origins: [] },
    });
    const page = await context.newPage();
    const webErrors: string[] = [];
    context.on("weberror", (webError) => webErrors.push(webError.error().message));

    try {
      await page.goto("/");
      await installServiceWorker(page);

      const onlineShell = await page.evaluate(async () => {
        const response = await fetch("/", { headers: { Accept: "text/html" } });
        return { status: response.status, text: await response.text() };
      });
      expect(onlineShell.status).toBe(200);
      expect(onlineShell.text).toContain('<div id="root"></div>');
      await expect.poll(
        () => page.evaluate(() => caches.match("/").then(Boolean)),
      ).toBe(true);

      await page.evaluate(async () => {
        const cache = await caches.open("reel-counter-v1");
        await cache.delete("/icon-192.svg");
      });
      const onlineAsset = await page.evaluate(async () => {
        const response = await fetch("/icon-192.svg");
        return { status: response.status, byteLength: (await response.arrayBuffer()).byteLength };
      });
      expect(onlineAsset.status).toBe(200);
      expect(onlineAsset.byteLength).toBeGreaterThan(0);
      await expect.poll(
        () => page.evaluate(() => caches.match("/icon-192.svg").then(Boolean)),
      ).toBe(true);

      await context.setOffline(true);
      const offlineShell = await page.evaluate(async () => {
        const response = await fetch("/", { headers: { Accept: "text/html" } });
        return { status: response.status, text: await response.text() };
      });
      expect(offlineShell.status).toBe(200);
      expect(offlineShell.text).toContain('<div id="root"></div>');
      const offlineAsset = await page.evaluate(async () => {
        const response = await fetch("/icon-192.svg");
        return { status: response.status, byteLength: (await response.arrayBuffer()).byteLength };
      });
      expect(offlineAsset.status).toBe(200);
      expect(offlineAsset.byteLength).toBeGreaterThan(0);
      await context.setOffline(false);

      for (const failure of ["open", "put"] as const) {
        const failureContext = await browser.newContext({
          baseURL: BASE_URL,
          storageState: { cookies: [], origins: [] },
        });
        const failurePage = await failureContext.newPage();
        const failureErrors: string[] = [];
        failureContext.on("weberror", (webError) =>
          failureErrors.push(webError.error().message),
        );
        try {
          await failurePage.goto("/");
          await installServiceWorkerWithCacheFailure(failurePage, request, failure);
          const response = await failurePage.evaluate(async () => {
            const result = await fetch("/", { headers: { Accept: "text/html" } });
            return { status: result.status, text: await result.text() };
          });
          expect(response.status).toBe(200);
          expect(response.text).toContain('<div id="root"></div>');
          await failurePage.evaluate(async () => {
            const cache = await caches.open("reel-counter-v1");
            await cache.delete("/icon-192.svg");
            const result = await fetch("/icon-192.svg");
            return { status: result.status, byteLength: (await result.arrayBuffer()).byteLength };
          }).then((asset) => {
            expect(asset.status).toBe(200);
            expect(asset.byteLength).toBeGreaterThan(0);
          });
          await failurePage.waitForTimeout(250);
          expect(failureErrors).toEqual([]);
        } finally {
          await failureContext.close();
        }
      }
      expect(webErrors).toEqual([]);
    } finally {
      await context.setOffline(false);
      await context.close();
    }
  });

  test("logout guard dialog appears when there are pending offline items", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(request, `Offline Guard ${Date.now()}`);
    cleanupIds.push(sess.id);

    // Navigate to "/" while ONLINE so the page is loaded before going offline.
    // In dev mode there is no service worker, so page.goto() while offline would
    // fail with a network error. Loading the page first avoids that.
    await page.goto("/");
    await expect(page.locator('[data-testid="text-dashboard-title"]')).toBeVisible();

    const currentUserId = await page.evaluate(async () => {
      const response = await fetch("/api/auth/user", { credentials: "same-origin" });
      if (!response.ok) throw new Error(`Could not resolve current user (${response.status})`);
      return (await response.json()).id as string;
    });

    // Plant a queued entry in IndexedDB (works on any page; IndexedDB is browser-wide)
    await initializeOfflineQueueSchema(page);
    await page.evaluate(({ sid, currentUserId }) => {
      return new Promise<void>((resolve, reject) => {
        const req = indexedDB.open("reel-counter-offline");
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction("entry-queue", "readwrite");
          const store = tx.objectStore("entry-queue");
          store.put({
            id: `test-offline-owner-${Date.now()}`,
            sessionId: sid,
            userId: currentUserId,
            data: { aisle: "A", section: "99", category: "OWNER", footage: 100, reelCount: 1 },
            createdAt: Date.now(),
          });
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      });
    }, { sid: sess.id, currentUserId });

    // Go offline and notify the app about the queue change
    await page.context().setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline-queue-change")));

    const indicator = page.locator('[data-testid="network-status-indicator"]');
    await expect(indicator).toBeVisible({ timeout: 8_000 });
    await expect(page.locator('[data-testid="text-pending-count"]')).toHaveText("1");

    // Click the logout button (icon-only button in the header; no visible text)
    const logoutBtn = page.locator('[data-testid="button-logout"]');
    await logoutBtn.click({ timeout: 8_000 });

    // Guard dialog must appear
    const guardDialog = page.locator('[data-testid="dialog-logout-guard"]');
    await expect(
      guardDialog,
      "Logout guard dialog must appear when there are pending offline items",
    ).toBeVisible({ timeout: 8_000 });

    // Cancel — dialog must hide
    await page.click('[data-testid="button-logout-guard-cancel"]');
    await expect(
      guardDialog,
      "Guard dialog must hide after clicking cancel",
    ).toBeHidden({ timeout: 5_000 });

    // Restore network, clear queue, dispatch change event
    await page.context().setOffline(false);
    await clearOfflineQueue(page);
    await page.evaluate(() => window.dispatchEvent(new Event("offline-queue-change")));

    await page.waitForTimeout(1_000);

    // After queue is empty the pending-count badge should show 0 or be hidden
    const pendingCountEl = page.locator('[data-testid="text-pending-count"]');
    if (await pendingCountEl.isVisible({ timeout: 2_000 }).catch(() => false)) {
      const count = parseInt((await pendingCountEl.textContent()) ?? "0", 10);
      expect(count, "Pending-count badge must be 0 after queue is cleared").toBe(0);
    }
  });

  test("replays a lost entry response once and commits its intended photo pin", async ({
    page,
    browser,
    request,
    anonymousRequest,
    cleanupIds,
    secondApprovedIdentity,
  }) => {
    const sess = await createSessionViaApi(request, `Offline Entry Replay ${Date.now()}`);
    cleanupIds.push(sess.id);
    const photo = await uploadTestPhoto(request, sess.id);
    expect(photo.id, "photo upload must succeed for this replay scenario").toBeGreaterThan(0);

    const draftClientId = `offline-entry-pin-${Date.now()}`;
    const draftResponse = await request.post(`/api/photos/${photo.id}/pins`, {
      data: {
        xPercent: 32,
        yPercent: 67,
        label: "77",
        reelCount: 1,
        wireDetails: "TC1241000",
        vendorCode: "COP",
        footage: 1000,
        draftClientId,
      },
    });
    expect(draftResponse.ok(), `draft pin creation failed: ${await draftResponse.text()}`).toBe(true);

    await page.goto("/");
    await expect(page.locator('[data-testid="text-dashboard-title"]')).toBeVisible();
    const userId = await page.evaluate(async () => {
      const response = await fetch("/api/auth/user", { credentials: "same-origin" });
      if (!response.ok) throw new Error(`Could not resolve current user (${response.status})`);
      return (await response.json()).id as string;
    });
    const apiUserResponse = await request.get("/api/auth/user");
    expect(apiUserResponse.status()).toBe(200);
    expect((await apiUserResponse.json()).id).toBe(userId);
    const sessionResponse = await request.get(`/api/sessions/${sess.id}`);
    expect(sessionResponse.status()).toBe(200);
    expect((await sessionResponse.json()).userId).toBe(userId);

    const entryPath = `/api/sessions/${sess.id}/entries`;
    let attempts = 0;
    let originalEntryId: number | undefined;
    let replayStatus: number | undefined;
    let initialBody: Buffer | null = null;
    const operationIds: string[] = [];
    page.on("response", (response) => {
      if (new URL(response.url()).pathname === entryPath && response.request().method() === "POST") {
        replayStatus = response.status();
      }
    });
    await page.route(`**${entryPath}`, async (route) => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      attempts++;
      const headers = route.request().headers();
      const operationId = headers["idempotency-key"] || "";
      operationIds.push(operationId);
      if (attempts === 1) {
        initialBody = route.request().postDataBuffer();
        expect(initialBody, "initial entry POST must have a body").not.toBeNull();
        expect(operationId, "initial entry POST must have an idempotency key").toBeTruthy();
        expect(headers["content-type"]).toContain("application/json");
        const committedResponse = await request.post(entryPath, {
          data: initialBody!,
          headers: {
            "Content-Type": headers["content-type"],
            "Idempotency-Key": operationId,
          },
        });
        expect(committedResponse.ok(), `initial entry POST failed: ${await committedResponse.text()}`).toBe(true);
        originalEntryId = (await committedResponse.json()).id;
        await route.abort("connectionreset");
        return;
      }
      await route.continue();
    });

    const queued = await page.evaluate(async ({ sessionId, userId, photoId, draftClientId }) => {
      const modulePath = "/src/lib/offlineEntryCreate.ts";
      const offlineEntryCreate = await import(modulePath);
      return offlineEntryCreate.createEntryWithOfflineFallback(sessionId, {
        aisle: "A",
        section: "1",
        position: "77",
        reelTag: "TC1241000",
        manufacturer: "COP",
        footage: 1000,
        reelCount: 1,
        photoId,
        pinCommit: {
          photoId,
          draftClientId,
          xPercent: 32,
          yPercent: 67,
          label: "77",
          reelCount: 1,
          wireDetails: "TC1241000",
          vendorCode: "COP",
          footage: 1000,
          flagged: false,
          flagReason: null,
        },
      }, userId);
    }, { sessionId: sess.id, userId, photoId: photo.id, draftClientId });

    expect(queued.queued).toBe(true);
    expect(originalEntryId, "the owner must commit before the browser loses the response").toBeGreaterThan(0);
    const firstEntriesResponse = await request.get(entryPath);
    expect(firstEntriesResponse.status()).toBe(200);
    expect((await firstEntriesResponse.json()).map((entry: { id: number }) => entry.id)).toEqual([originalEntryId]);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => attempts, { timeout: 15_000 }).toBe(2);
    await expect.poll(() => replayStatus, { timeout: 15_000 }).toBe(200);

    const entriesResponse = await request.get(`/api/sessions/${sess.id}/entries`);
    expect(entriesResponse.ok()).toBe(true);
    const entries = await entriesResponse.json();
    expect(entries).toHaveLength(1);
    expect(entries[0].id).toBe(originalEntryId);

    const pinsResponse = await request.get(`/api/photos/${photo.id}/pins`);
    expect(pinsResponse.ok()).toBe(true);
    const pins = await pinsResponse.json();
    expect(pins).toHaveLength(1);
    expect(pins[0].draftClientId).toBe(draftClientId);
    expect(pins[0].entryId).toBe(originalEntryId);
    expect(operationIds).toHaveLength(2);
    expect(operationIds[0]).toBeTruthy();
    expect(operationIds[1]).toBe(operationIds[0]);

    const rejectedHeaders = {
      "Content-Type": "application/json",
      "Idempotency-Key": operationIds[0],
    };
    // The fixture verifies that this separate request has no owner identity.
    const anonymous = await anonymousRequest.post(entryPath, {
      headers: rejectedHeaders,
      data: initialBody!,
    });
    expect(anonymous.status(), `anonymous replay: ${await anonymous.text()}`).toBe(401);

    const frontendApiUrl = parsePublishableKey(process.env.VITE_CLERK_PUBLISHABLE_KEY)?.frontendApi;
    if (!frontendApiUrl) throw new Error("Browser replay requires a valid Clerk publishable key");
    const otherContext = await browser.newContext({
      baseURL: BASE_URL,
      storageState: { cookies: [], origins: [] },
    });
    try {
      await setupClerkTestingToken({ context: otherContext, options: { frontendApiUrl } });
      const otherPage = await otherContext.newPage();
      await otherPage.goto("/sign-in");
      await clerkTesting.signIn({ page: otherPage, emailAddress: secondApprovedIdentity.email });
      const otherUserResponse = await otherContext.request.get("/api/auth/user");
      expect(otherUserResponse.status()).toBe(200);
      expect((await otherUserResponse.json()).id).not.toBe(userId);
      const denied = await otherContext.request.post(entryPath, {
        data: initialBody!,
        headers: rejectedHeaders,
      });
      expect(denied.status(), "another approved owner must not replay this entry").toBe(404);
    } finally {
      await otherContext.close();
    }
    const finalEntries = await request.get(entryPath);
    expect(finalEntries.status()).toBe(200);
    expect((await finalEntries.json()).map((entry: { id: number }) => entry.id)).toEqual([originalEntryId]);
  });

  test("Dashboard refresh leaves queued entries and photos untouched while offline", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.getByTestId("button-refresh-dashboard")).toBeVisible();
    const user = await page.evaluate(async () => {
      const response = await fetch("/api/auth/user", { credentials: "same-origin" });
      if (!response.ok) throw new Error(`Could not resolve current user (${response.status})`);
      return response.json() as Promise<{ id: string }>;
    });

    let submittedQueueWork = 0;
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (request.method() === "POST" &&
        (/\/api\/sessions\/\d+\/entries$/.test(path) || path === "/api/uploads/direct")) {
        submittedQueueWork++;
      }
    });
    await page.route("**/api/sessions?*", route => route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ sessions: [], total: 0, limit: 50, offset: 0 }),
    }));
    await page.route("**/api/sessions/shared", route => route.fulfill({
      status: 200, contentType: "application/json", body: "[]",
    }));
    await page.route("**/api/folders", route => route.fulfill({
      status: 200, contentType: "application/json", body: "[]",
    }));
    await page.context().setOffline(true);

    const before = await page.evaluate(async userId => {
      const modulePath = "/src/lib/offlineQueue.ts";
      const queue = await import(modulePath) as typeof import("../client/src/lib/offlineQueue");
      await queue.saveEntryToQueue({
        id: "pull-refresh-pending-entry",
        sessionId: 1,
        userId,
        data: { aisle: "A", section: "4", footage: 250 },
        createdAt: Date.now(),
      });
      await queue.saveToQueue({
        id: "pull-refresh-pending-photo",
        registrationKey: "pull-refresh-photo-registration",
        sessionId: 1,
        userId,
        blob: new Blob(["pending photo bytes"], { type: "image/jpeg" }),
        originalFilename: "pending-photo.jpg",
        aisle: "A",
        section: "4",
        notes: "Keep this queued",
        isReceiving: false,
        isOnFloor: false,
        createdAt: Date.now(),
      });
      const entries = await queue.getQueuedEntries(undefined, userId);
      const photos = await queue.getQueuedPhotos(undefined, userId);
      return {
        entries: entries.map(({ id, sessionId, userId: owner, data, createdAt, inFlight }) =>
          ({ id, sessionId, userId: owner, data, createdAt, inFlight })),
        photos: photos.map(({ id, registrationKey, sessionId, userId: owner, originalFilename,
          aisle, section, notes, isReceiving, isOnFloor, createdAt, blob, inFlight }) =>
          ({ id, registrationKey, sessionId, userId: owner, originalFilename, aisle, section,
            notes, isReceiving, isOnFloor, createdAt, blobSize: blob.size, blobType: blob.type, inFlight })),
      };
    }, user.id);

    try {
      await page.getByTestId("button-refresh-dashboard").click();
      await expect(page.getByTestId("text-refresh-error")).toHaveCount(0);
      const after = await page.evaluate(async userId => {
        const modulePath = "/src/lib/offlineQueue.ts";
        const queue = await import(modulePath) as typeof import("../client/src/lib/offlineQueue");
        const entries = await queue.getQueuedEntries(undefined, userId);
        const photos = await queue.getQueuedPhotos(undefined, userId);
        return {
          entries: entries.map(({ id, sessionId, userId: owner, data, createdAt, inFlight }) =>
            ({ id, sessionId, userId: owner, data, createdAt, inFlight })),
          photos: photos.map(({ id, registrationKey, sessionId, userId: owner, originalFilename,
            aisle, section, notes, isReceiving, isOnFloor, createdAt, blob, inFlight }) =>
            ({ id, registrationKey, sessionId, userId: owner, originalFilename, aisle, section,
              notes, isReceiving, isOnFloor, createdAt, blobSize: blob.size, blobType: blob.type, inFlight })),
        };
      }, user.id);
      expect(after).toEqual(before);
      expect(submittedQueueWork, "refresh must not submit queued entries or photos").toBe(0);
    } finally {
      await page.context().setOffline(false);
      await page.evaluate(async () => {
        const modulePath = "/src/lib/offlineQueue.ts";
        const queue = await import(modulePath) as typeof import("../client/src/lib/offlineQueue");
        await queue.removeEntryFromQueue("pull-refresh-pending-entry");
        await queue.removeFromQueue("pull-refresh-pending-photo");
      });
    }
  });

  test("pull-to-refresh on a Session tab preserves pending offline queued entries and photos", async ({
    page, request, cleanupIds,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const session = await createSessionViaApi(request, `Offline Session PTR ${Date.now()}`);
    cleanupIds.push(session.id);

    const userRes = await request.get("/api/auth/user");
    expect(userRes.ok()).toBe(true);
    const user = await userRes.json() as { id: string };
    expect(typeof user.id).toBe("string");

    await page.goto(`/session/${session.id}?tab=strip`);
    const welcomeDialog = page.getByRole("dialog", { name: "Welcome to Master Reel Counter" });
    if (await welcomeDialog.isVisible({ timeout: 2000 }).catch(() => false)) {
      await welcomeDialog.getByRole("button", { name: "Not now", exact: true }).click();
    }
    await page.getByTestId("button-toggle-mobile").click();
    await expect(page.getByTestId("button-refresh-strip")).toBeVisible();

    let submittedQueueWork = 0;
    await page.route(`**/api/sessions/${session.id}/entries`, (route) => {
      if (route.request().method() === "POST") {
        submittedQueueWork++;
        return route.abort();
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    });
    await page.route(`**/api/sessions/${session.id}/photos`, (route) => {
      if (route.request().method() === "POST") {
        submittedQueueWork++;
        return route.abort();
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: "[]" });
    });
    await page.route(`**/api/sessions/${session.id}/pins`, (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: "[]" }),
    );
    await page.route(`**/api/sessions/${session.id}`, (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(session) }),
    );
    await page.route("**/api/settings", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ defaultUnit: "feet" }) }),
    );
    await page.route("**/api/uploads/request-url", (route) => {
      submittedQueueWork++;
      return route.abort();
    });

    await page.context().setOffline(true);

    const entryId = `session-ptr-pending-entry-${session.id}`;
    const photoId = `session-ptr-pending-photo-${session.id}`;
    const before = await page.evaluate(async ({ userId, sid, entryId, photoId }) => {
      const modulePath = "/src/lib/offlineQueue.ts";
      const queue = await import(modulePath) as typeof import("../client/src/lib/offlineQueue");
      await queue.saveEntryToQueue({
        id: entryId,
        sessionId: sid,
        userId,
        data: { aisle: "B", section: "2", footage: 180 },
        createdAt: Date.now(),
      });
      await queue.saveToQueue({
        id: photoId,
        registrationKey: `session-ptr-photo-reg-${sid}`,
        sessionId: sid,
        userId,
        blob: new Blob(["pending session photo bytes"], { type: "image/jpeg" }),
        originalFilename: "session-pending-photo.jpg",
        aisle: "B",
        section: "2",
        notes: "Keep queued during session tab PTR",
        isReceiving: false,
        isOnFloor: false,
        createdAt: Date.now(),
      });
      const entries = await queue.getQueuedEntries(sid, userId);
      const photos = await queue.getQueuedPhotos(sid, userId);
      return {
        entries: entries.map(({ id, sessionId, userId: owner, data, createdAt, inFlight }) =>
          ({ id, sessionId, userId: owner, data, createdAt, inFlight })),
        photos: photos.map(({ id, registrationKey, sessionId, userId: owner, originalFilename,
          aisle, section, notes, isReceiving, isOnFloor, createdAt, blob, inFlight }) =>
          ({ id, registrationKey, sessionId, userId: owner, originalFilename, aisle, section,
            notes, isReceiving, isOnFloor, createdAt, blobSize: blob.size, blobType: blob.type, inFlight })),
      };
    }, { userId: user.id, sid: session.id, entryId, photoId });

    try {
      await page.getByTestId("pull-to-refresh-area").evaluate((el) => {
        const start = new Touch({ identifier: 1, target: el, clientX: 120, clientY: 40 });
        el.dispatchEvent(new TouchEvent("touchstart", { bubbles: true, cancelable: true, touches: [start], changedTouches: [start] }));
        const end = new Touch({ identifier: 1, target: el, clientX: 120, clientY: 150 });
        el.dispatchEvent(new TouchEvent("touchmove", { bubbles: true, cancelable: true, touches: [end], changedTouches: [end] }));
        el.dispatchEvent(new TouchEvent("touchend", { bubbles: true, cancelable: true, touches: [], changedTouches: [end] }));
      });
      await expect(page.getByTestId("button-refresh-strip")).toBeEnabled();
      await expect(page.getByTestId("text-refresh-error")).toHaveCount(0);

      const after = await page.evaluate(async ({ userId, sid }) => {
        const modulePath = "/src/lib/offlineQueue.ts";
        const queue = await import(modulePath) as typeof import("../client/src/lib/offlineQueue");
        const entries = await queue.getQueuedEntries(sid, userId);
        const photos = await queue.getQueuedPhotos(sid, userId);
        return {
          entries: entries.map(({ id, sessionId, userId: owner, data, createdAt, inFlight }) =>
            ({ id, sessionId, userId: owner, data, createdAt, inFlight })),
          photos: photos.map(({ id, registrationKey, sessionId, userId: owner, originalFilename,
            aisle, section, notes, isReceiving, isOnFloor, createdAt, blob, inFlight }) =>
            ({ id, registrationKey, sessionId, userId: owner, originalFilename, aisle, section,
              notes, isReceiving, isOnFloor, createdAt, blobSize: blob.size, blobType: blob.type, inFlight })),
        };
      }, { userId: user.id, sid: session.id });
      expect(after).toEqual(before);
      expect(submittedQueueWork, "Session tab pull-to-refresh must not submit queued entries or photos").toBe(0);
    } finally {
      await page.context().setOffline(false);
      await page.evaluate(async ({ entryId, photoId }) => {
        const modulePath = "/src/lib/offlineQueue.ts";
        const queue = await import(modulePath) as typeof import("../client/src/lib/offlineQueue");
        await queue.removeEntryFromQueue(entryId);
        await queue.removeFromQueue(photoId);
      }, { entryId, photoId });
    }
  });
});
