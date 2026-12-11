import sharp from "sharp";
import {
  test,
  expect,
  createSessionViaApi,
  uploadTestPhoto,
  BASE_URL,
} from "./fixtures";
import { clerk as clerkTesting, setupClerkTestingToken } from "@clerk/testing/playwright";
import { parsePublishableKey } from "@clerk/shared/keys";
import type { BrowserContext, Page } from "@playwright/test";

const CACHE_DB = "reel-counter-flagged-photos";
const pinPosition = { x: 32, y: 65 };

async function makeFlaggedParent(
  request: import("@playwright/test").APIRequestContext,
  cleanupIds: number[],
  name: string,
): Promise<{ sessionId: number; pinId: number; photoId: number; photoUrl: string }> {
  const session = await createSessionViaApi(request, name);
  cleanupIds.push(session.id);
  const photo = await uploadTestPhoto(request, session.id);
  const response = await request.post(`/api/photos/${photo.id}/pins`, {
    data: {
      photoId: photo.id,
      label: "32",
      xPercent: pinPosition.x,
      yPercent: pinPosition.y,
      reelCount: 1,
      flagged: true,
      flagReason: "Cache regression fixture",
    },
  });
  expect(response.ok(), `flagged pin creation failed: ${await response.text()}`).toBe(true);
  const pin = await response.json() as { id: number };
  const flaggedResponse = await request.get(`/api/sessions/${session.id}/flagged-pins`);
  expect(flaggedResponse.ok(), await flaggedResponse.text()).toBe(true);
  const flaggedPins = await flaggedResponse.json() as Array<{ id: number; photoUrl: string }>;
  const flaggedPin = flaggedPins.find(item => item.id === pin.id);
  expect(flaggedPin, "newly flagged parent photo must appear in the Flagged response").toBeTruthy();
  return { sessionId: session.id, pinId: pin.id, photoId: photo.id, photoUrl: flaggedPin!.photoUrl };
}

async function activateFlaggedTab(page: Page): Promise<void> {
  const modeToggle = page.getByTestId("button-toggle-mobile");
  await expect(modeToggle).toBeVisible();
  if ((await modeToggle.textContent())?.trim() === "Reel IDs") {
    await modeToggle.click();
  }
  await expect(page.getByTestId("tab-flagged-mode")).toBeVisible();
  await page.getByTestId("tab-flagged-mode").click();
}

async function enterFlaggedTab(page: Page, sessionId: number): Promise<void> {
  await page.goto(`/session/${sessionId}?tab=flagged`);
  await activateFlaggedTab(page);
}

async function parentPhotoBytes(): Promise<Buffer> {
  return sharp({
    create: {
      width: 120,
      height: 80,
      channels: 3,
      background: { r: 35, g: 115, b: 205 },
    },
  }).png().toBuffer();
}

async function cacheRecordCount(page: Page): Promise<number> {
  return page.evaluate(() => new Promise<number>((resolve, reject) => {
    const request = indexedDB.open("reel-counter-flagged-photos", 1);
    request.onsuccess = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains("parent-photos")) {
        database.close();
        resolve(0);
        return;
      }
      const transaction = database.transaction("parent-photos", "readonly");
      const count = transaction.objectStore("parent-photos").count();
      count.onsuccess = () => resolve(count.result);
      count.onerror = () => reject(count.error);
      transaction.oncomplete = () => database.close();
      transaction.onerror = () => reject(transaction.error);
    };
    request.onerror = () => reject(request.error);
  }));
}

async function installParentPhotoRoute(page: Page, body: Buffer): Promise<string[]> {
  const requests: string[] = [];
  await page.route("**/uploads/**", async route => {
    requests.push(route.request().resourceType());
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body,
      headers: { "Cache-Control": "no-store" },
    });
  });
  return requests;
}

test.describe("mobile Flagged parent-photo cache @mobile-image-orientation", () => {
  test("reuses the persisted image after reload and keeps its pin aligned", async ({
    page,
    request,
    cleanupIds,
  }, testInfo) => {
    expect(testInfo.project.use.isMobile).toBe(true);
    const fixture = await makeFlaggedParent(request, cleanupIds, `Flagged Cache ${Date.now()}`);
    const requests = await installParentPhotoRoute(page, await parentPhotoBytes());
    let cacheFetches = 0;
    page.on("request", browserRequest => {
      if (
        new URL(browserRequest.url()).pathname === fixture.photoUrl &&
        browserRequest.resourceType() === "fetch"
      ) {
        cacheFetches++;
      }
    });

    await enterFlaggedTab(page, fixture.sessionId);
    const parent = page.getByTestId(`flagged-parent-photo-${fixture.pinId}`);
    const image = parent.locator("img");
    const marker = parent.getByTestId(`flagged-parent-photo-${fixture.pinId}-pin-marker`);
    await expect(image).toHaveAttribute("src", /^blob:/);
    await expect(marker).toBeVisible();
    expect(await marker.evaluate(element => ({
      left: (element as HTMLElement).style.left,
      top: (element as HTMLElement).style.top,
    }))).toEqual({ left: `${pinPosition.x}%`, top: `${pinPosition.y}%` });
    const alignment = await page.evaluate(({ parentSelector, markerSelector }) => {
      const parentElement = document.querySelector(parentSelector);
      const markerElement = document.querySelector(markerSelector);
      if (!parentElement || !markerElement) throw new Error("Missing parent photo or pin marker");
      const parentBounds = parentElement.getBoundingClientRect();
      const markerBounds = markerElement.getBoundingClientRect();
      return {
        xOffset: markerBounds.left + markerBounds.width / 2 - parentBounds.left,
        yOffset: markerBounds.top + markerBounds.height / 2 - parentBounds.top,
        width: parentBounds.width,
        height: parentBounds.height,
      };
    }, {
      parentSelector: `[data-testid="flagged-parent-photo-${fixture.pinId}"]`,
      markerSelector: `[data-testid="flagged-parent-photo-${fixture.pinId}-pin-marker"]`,
    });
    expect(Math.abs(alignment.xOffset - alignment.width * pinPosition.x / 100)).toBeLessThan(4);
    expect(Math.abs(alignment.yOffset - alignment.height * pinPosition.y / 100)).toBeLessThan(4);
    await expect.poll(() => cacheFetches).toBe(1);
    expect(requests.length).toBeGreaterThan(0);
    const initialRequestCount = requests.length;

    await page.reload();
    await activateFlaggedTab(page);
    await expect(page.getByTestId(`flagged-parent-photo-${fixture.pinId}`).locator("img"))
      .toHaveAttribute("src", /^blob:/);
    await expect(page.getByTestId(`flagged-parent-photo-${fixture.pinId}`)
      .getByTestId(`flagged-parent-photo-${fixture.pinId}-pin-marker`)).toBeVisible();
    expect(cacheFetches, "a reload should use IndexedDB instead of downloading the parent again").toBe(1);
    expect(
      requests.length,
      `reloading must not download another parent-photo response: ${requests.join(", ")}`,
    ).toBe(initialRequestCount);
  });

  test("shares one cache fill when several flagged pins use the same parent", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const fixture = await makeFlaggedParent(request, cleanupIds, `Shared Flagged Parent ${Date.now()}`);
    const secondPinResponse = await request.post(`/api/photos/${fixture.photoId}/pins`, {
      data: {
        photoId: fixture.photoId,
        label: "33",
        xPercent: 74,
        yPercent: 22,
        reelCount: 1,
        flagged: true,
        flagReason: "Shared parent fixture",
      },
    });
    expect(secondPinResponse.ok(), await secondPinResponse.text()).toBe(true);
    const secondPin = await secondPinResponse.json() as { id: number };
    let cacheFetches = 0;
    page.on("request", browserRequest => {
      if (
        new URL(browserRequest.url()).pathname === fixture.photoUrl &&
        browserRequest.resourceType() === "fetch"
      ) {
        cacheFetches++;
      }
    });
    await installParentPhotoRoute(page, await parentPhotoBytes());

    await enterFlaggedTab(page, fixture.sessionId);
    for (const pinId of [fixture.pinId, secondPin.id]) {
      const parent = page.getByTestId(`flagged-parent-photo-${pinId}`);
      await expect(parent.locator("img")).toHaveAttribute("src", /^blob:/);
      await expect(parent.getByTestId(`flagged-parent-photo-${pinId}-pin-marker`)).toBeVisible();
    }
    expect(cacheFetches, "concurrent cards must share the same protected image download").toBe(1);
  });

  test("falls back to the ordinary image request when cache reads are unavailable", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", error => {
      pageErrors.push(error.message);
    });
    const fixture = await makeFlaggedParent(request, cleanupIds, `Flagged Cache Read Failure ${Date.now()}`);
    await page.addInitScript((databaseName) => {
      const originalTransaction = IDBDatabase.prototype.transaction;
      IDBDatabase.prototype.transaction = function (...args: Parameters<typeof originalTransaction>) {
        if (this.name === databaseName && args[1] === "readwrite") {
          throw new DOMException("Cache read blocked", "InvalidStateError");
        }
        return originalTransaction.apply(this, args);
      };
    }, CACHE_DB);
    const requests = await installParentPhotoRoute(page, await parentPhotoBytes());
    await enterFlaggedTab(page, fixture.sessionId);

    const parent = page.getByTestId(`flagged-parent-photo-${fixture.pinId}`);
    await expect(parent.locator("img")).toHaveAttribute("src", fixture.photoUrl);
    await expect(parent.getByTestId(`flagged-parent-photo-${fixture.pinId}-pin-marker`)).toBeVisible();
    expect(requests.length).toBeGreaterThan(0);
    expect(pageErrors, "cache read failure must not trigger uncaught page errors").toEqual([]);
    await expect(page.locator("vite-error-overlay")).toHaveCount(0);
  });

  test("falls back to the ordinary image request when cache writes run out of space", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", error => {
      pageErrors.push(error.message);
    });
    const fixture = await makeFlaggedParent(request, cleanupIds, `Flagged Cache Full ${Date.now()}`);
    await page.addInitScript((databaseName) => {
      const originalPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args: Parameters<typeof originalPut>) {
        if (this.transaction.db.name === databaseName) {
          throw new DOMException("Cache quota exceeded", "QuotaExceededError");
        }
        return originalPut.apply(this, args);
      };
    }, CACHE_DB);
    const requests = await installParentPhotoRoute(page, await parentPhotoBytes());
    await enterFlaggedTab(page, fixture.sessionId);

    const parent = page.getByTestId(`flagged-parent-photo-${fixture.pinId}`);
    await expect(parent.locator("img")).toHaveAttribute("src", fixture.photoUrl);
    await expect(parent.getByTestId(`flagged-parent-photo-${fixture.pinId}-pin-marker`)).toBeVisible();
    expect(requests.length).toBeGreaterThanOrEqual(2);
    expect(pageErrors, "cache quota exhaustion must not trigger uncaught page errors").toEqual([]);
    await expect(page.locator("vite-error-overlay")).toHaveCount(0);
  });

  test("evicts the least recently used image without exceeding the cache bound", async ({
    page,
  }) => {
    await page.goto("/");
    const requests = new Map<string, number>();
    const body = await parentPhotoBytes();
    await page.route("**/uploads/cache-fixture-*.png", async route => {
      const path = new URL(route.request().url()).pathname;
      requests.set(path, (requests.get(path) ?? 0) + 1);
      await route.fulfill({ status: 200, contentType: "image/png", body });
    });
    const result = await page.evaluate(async () => {
      const moduleUrl = "/src/lib/flaggedPhotoCache.ts";
      const {
        clearFlaggedParentPhotoCache,
        loadFlaggedParentPhoto,
        MAX_FLAGGED_PHOTO_CACHE_ENTRIES,
      } = await import(/* @vite-ignore */ moduleUrl);
      await clearFlaggedParentPhotoCache();
      const identity = "lru-browser-test";
      const urls = Array.from({ length: MAX_FLAGGED_PHOTO_CACHE_ENTRIES + 1 }, (_, index) =>
        `/uploads/cache-fixture-${index}.png`);
      for (const url of urls.slice(0, MAX_FLAGGED_PHOTO_CACHE_ENTRIES)) {
        if (!await loadFlaggedParentPhoto(identity, url)) throw new Error(`Could not cache ${url}`);
      }
      await loadFlaggedParentPhoto(identity, urls[0]);
      if (!await loadFlaggedParentPhoto(identity, urls.at(-1)!)) {
        throw new Error("Could not cache the image that triggers eviction");
      }
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open("reel-counter-flagged-photos", 1);
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      const count = await new Promise<number>((resolve, reject) => {
        const transaction = database.transaction("parent-photos", "readonly");
        const request = transaction.objectStore("parent-photos").count();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
        transaction.oncomplete = () => database.close();
      });
      await loadFlaggedParentPhoto(identity, urls[0]);
      await loadFlaggedParentPhoto(identity, urls[1]);
      return { count, maximum: MAX_FLAGGED_PHOTO_CACHE_ENTRIES };
    });

    expect(result.count).toBeLessThanOrEqual(result.maximum);
    expect(requests.get("/uploads/cache-fixture-0.png")).toBe(1);
    expect(requests.get("/uploads/cache-fixture-1.png")).toBe(2);
  });

  test("clears the previous identity's protected images on logout and account switch", async ({
    browser,
    request,
    cleanupIds,
    secondApprovedIdentity,
  }) => {
    const fixture = await makeFlaggedParent(request, cleanupIds, `Flagged Cache Identity ${Date.now()}`);
    const collaborator = await request.post(`/api/sessions/${fixture.sessionId}/collaborators`, {
      data: { username: secondApprovedIdentity.userId, role: "editor" },
    });
    expect(collaborator.ok(), `collaborator setup failed: ${await collaborator.text()}`).toBe(true);

    const frontendApiUrl = parsePublishableKey(process.env.VITE_CLERK_PUBLISHABLE_KEY)?.frontendApi;
    const ownerEmail = process.env.E2E_CLERK_EMAIL;
    if (!frontendApiUrl || !ownerEmail) {
      throw new Error("Identity-transition browser coverage requires the configured Clerk test identities");
    }
    const context: BrowserContext = await browser.newContext({
      baseURL: BASE_URL,
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { "x-replit-e2e": "1" },
      viewport: { width: 393, height: 852 },
      isMobile: true,
      hasTouch: true,
      deviceScaleFactor: 2.75,
    });
    try {
      await setupClerkTestingToken({ context, options: { frontendApiUrl } });
      const page = await context.newPage();
      const imageRequests: string[] = [];
      const imageBody = await parentPhotoBytes();
      await page.route("**/uploads/**", async route => {
        imageRequests.push(new URL(route.request().url()).pathname);
        await route.fulfill({ status: 200, contentType: "image/png", body: imageBody });
      });

      await page.goto("/sign-in");
      await clerkTesting.signIn({ page, emailAddress: ownerEmail });
      const ownerIdentity = await context.request.get("/api/auth/user");
      expect(ownerIdentity.ok(), await ownerIdentity.text()).toBe(true);
      const ownerId = (await ownerIdentity.json()).id as string;
      await enterFlaggedTab(page, fixture.sessionId);
      const parent = page.getByTestId(`flagged-parent-photo-${fixture.pinId}`);
      await expect(parent.locator("img")).toHaveAttribute("src", /^blob:/);
      await expect.poll(() => imageRequests.length).toBeGreaterThan(0);
      await expect.poll(() => cacheRecordCount(page)).toBe(1);

      await page.goto("/settings");
      const logout = page.getByTestId("button-settings-logout");
      await expect(logout).toBeVisible();
      await logout.click();
      await expect(page).toHaveURL(/\/$/);
      await expect.poll(() => cacheRecordCount(page)).toBe(0);

      await page.goto("/sign-in");
      await clerkTesting.signIn({ page, emailAddress: secondApprovedIdentity.email });
      const secondIdentity = await context.request.get("/api/auth/user");
      expect(secondIdentity.ok(), await secondIdentity.text()).toBe(true);
      expect((await secondIdentity.json()).id).toBe(secondApprovedIdentity.userId);
      expect((await secondIdentity.json()).id).not.toBe(ownerId);

      await enterFlaggedTab(page, fixture.sessionId);
      const otherAccountParent = page.getByTestId(`flagged-parent-photo-${fixture.pinId}`);
      await expect(otherAccountParent.locator("img")).toHaveAttribute("src", /^blob:/);
      await expect.poll(() => imageRequests.length).toBeGreaterThan(1);
      await expect.poll(() => cacheRecordCount(page)).toBe(1);
    } finally {
      await context.close();
    }
  });

  test("reloads flagged parent photo and pin marker from cached bytes after taking a detail photo", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const fixture = await makeFlaggedParent(request, cleanupIds, `Flagged Detail Return ${Date.now()}`);
    const imageBody = await parentPhotoBytes();
    let parentCacheFetches = 0;
    page.on("request", browserRequest => {
      if (
        new URL(browserRequest.url()).pathname === fixture.photoUrl &&
        browserRequest.resourceType() === "fetch"
      ) {
        parentCacheFetches++;
      }
    });
    await page.route(`**${fixture.photoUrl}`, async route => {
      await route.fulfill({
        status: 200,
        contentType: "image/png",
        body: imageBody,
        headers: { "Cache-Control": "no-store" },
      });
    });

    await enterFlaggedTab(page, fixture.sessionId);
    const parent = page.getByTestId(`flagged-parent-photo-${fixture.pinId}`);
    const image = parent.locator("img");
    const marker = parent.getByTestId(`flagged-parent-photo-${fixture.pinId}-pin-marker`);
    await expect(image).toHaveAttribute("src", /^blob:/);
    await expect(marker).toBeVisible();
    await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await expect.poll(() => parentCacheFetches).toBe(1);

    const storedShape = await page.evaluate(() => new Promise<{ hasArrayBuffer: boolean; hasLegacyBlob: boolean; mimeType: string | null }>((resolve, reject) => {
      const open = indexedDB.open("reel-counter-flagged-photos", 1);
      open.onsuccess = () => {
        const database = open.result;
        const transaction = database.transaction("parent-photos", "readonly");
        const getAll = transaction.objectStore("parent-photos").getAll();
        getAll.onsuccess = () => {
          const records = getAll.result as Array<Record<string, unknown>>;
          const record = records[0];
          resolve({
            hasArrayBuffer: record?.bytes instanceof ArrayBuffer && (record.bytes as ArrayBuffer).byteLength > 0,
            hasLegacyBlob: record?.blob instanceof Blob,
            mimeType: typeof record?.mimeType === "string" ? record.mimeType : null,
          });
        };
        getAll.onerror = () => reject(getAll.error);
        transaction.oncomplete = () => database.close();
      };
      open.onerror = () => reject(open.error);
    }));
    expect(storedShape).toEqual({
      hasArrayBuffer: true,
      hasLegacyBlob: false,
      mimeType: "image/png",
    });

    await page.getByTestId(`button-edit-mobile-${fixture.pinId}`).click();
    await page.getByTestId(`button-reshoot-mobile-${fixture.pinId}`).click();
    await expect(page.getByTestId("text-detail-shot-banner")).toBeVisible();
    await page.getByTestId("input-mobile-camera").setInputFiles({
      name: "detail-shot.png",
      mimeType: "image/png",
      buffer: imageBody,
    });
    await expect(page.getByTestId("text-detail-review-banner")).toBeVisible();
    await page.getByTestId("button-detail-save-all").click();

    await expect(image).toHaveAttribute("src", /^blob:/);
    await expect(marker).toBeVisible();
    await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const detailContainer = page.getByTestId(`detail-photos-mobile-${fixture.pinId}`);
    await expect(detailContainer).toBeVisible();
    await expect.poll(() => detailContainer.locator("img").first().evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    expect(parentCacheFetches, "returning from detail capture should reuse IndexedDB bytes without re-fetching").toBe(1);
  });

  test("evicts a corrupt cached record and falls back to the direct photo URL when blob decoding fails", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const fixture = await makeFlaggedParent(request, cleanupIds, `Flagged Corrupt Cache ${Date.now()}`);
    const authResponse = await request.get("/api/auth/user");
    expect(authResponse.ok(), await authResponse.text()).toBe(true);
    const { id: identityId } = await authResponse.json() as { id: string };
    await installParentPhotoRoute(page, await parentPhotoBytes());

    await page.goto("/");
    await page.evaluate(async ({ dbName, userId, photoPath }) => {
      const canonicalUrl = new URL(photoPath, window.location.origin).href;
      const cacheKey = `${encodeURIComponent(userId)}:${canonicalUrl}`;
      const corruptBytes = new TextEncoder().encode("not-a-valid-image").buffer;
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open(dbName, 1);
        open.onupgradeneeded = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains("parent-photos")) {
            db.createObjectStore("parent-photos", { keyPath: "cacheKey" });
          }
        };
        open.onsuccess = () => resolve(open.result);
        open.onerror = () => reject(open.error);
      });
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction("parent-photos", "readwrite");
        const store = transaction.objectStore("parent-photos");
        store.clear();
        store.put({
          cacheKey,
          identityId: userId,
          url: canonicalUrl,
          bytes: corruptBytes,
          mimeType: "image/png",
          byteLength: corruptBytes.byteLength,
          lastAccessedAt: Date.now(),
        });
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      });
      database.close();
    }, { dbName: CACHE_DB, userId: identityId, photoPath: fixture.photoUrl });
    await expect.poll(() => cacheRecordCount(page)).toBe(1);

    await enterFlaggedTab(page, fixture.sessionId);
    const parent = page.getByTestId(`flagged-parent-photo-${fixture.pinId}`);
    const image = parent.locator("img");
    await expect(image).toHaveAttribute("src", fixture.photoUrl);
    await expect(parent.getByTestId(`flagged-parent-photo-${fixture.pinId}-pin-marker`)).toBeVisible();
    await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await expect.poll(() => cacheRecordCount(page)).toBe(0);
  });

  test("falls back to the direct photo URL when indexedDB.open stalls past its timeout", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const fixture = await makeFlaggedParent(request, cleanupIds, `Flagged Stalled IDB ${Date.now()}`);
    await page.addInitScript((databaseName) => {
      const originalOpen = indexedDB.open.bind(indexedDB);
      indexedDB.open = function (name: string, version?: number) {
        if (name === databaseName) {
          return {
            onupgradeneeded: null,
            onsuccess: null,
            onerror: null,
            onblocked: null,
          } as unknown as IDBOpenDBRequest;
        }
        return version === undefined ? originalOpen(name) : originalOpen(name, version);
      };
    }, CACHE_DB);
    const requests = await installParentPhotoRoute(page, await parentPhotoBytes());

    await enterFlaggedTab(page, fixture.sessionId);
    const parent = page.getByTestId(`flagged-parent-photo-${fixture.pinId}`);
    const image = parent.locator("img");
    await expect(image).toHaveAttribute("src", fixture.photoUrl, { timeout: 10000 });
    await expect(parent.getByTestId(`flagged-parent-photo-${fixture.pinId}-pin-marker`)).toBeVisible();
    await expect.poll(() => image.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    expect(requests.length).toBeGreaterThan(0);
  });
});
