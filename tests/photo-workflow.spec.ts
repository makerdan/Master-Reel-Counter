import { test, expect, createEntryViaApi, createSessionViaApi, uploadTestPhoto } from "./fixtures";
import type { Page } from "@playwright/test";

const photoFile = {
  name: "desktop-busy.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
};

async function openUpload(page: Page, sessionId: number, single: boolean) {
  // Keep collaboration admission deterministic: these cases exercise HTTP
  // uploads, not WebSocket authentication or ownership transitions.
  await page.addInitScript(() => {
    if (typeof (URL as unknown as Record<string, unknown>).parse !== "function") {
      (URL as unknown as Record<string, unknown>).parse = (url: string, base?: string) => {
        try { return new URL(url, base); } catch { return null; }
      };
    }
  });
  await page.routeWebSocket(/\/ws(?:\?|$)/, ws => {
    ws.onMessage(message => {
      const frame = JSON.parse(String(message));
      if (frame.type === "join") ws.send(JSON.stringify({ type: "joined", sessionId }));
      else if (frame.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
    });
  });
  await page.goto(`/session/${sessionId}`);
  await expect(page.getByTestId("button-export")).toBeVisible();
  const welcomeDialog = page.getByTestId("dialog-help-onboarding");
  if (await welcomeDialog.isVisible().catch(() => false)) {
    await welcomeDialog.getByRole("button", { name: "Not now", exact: true }).click();
  }
  await expect(welcomeDialog).toBeHidden();
  const modeToggle = page.getByTestId("button-toggle-mobile");
  const mobileFlowHeader = page.getByTestId("header-mobile-flow");
  if (await mobileFlowHeader.isVisible().catch(() => false)) await modeToggle.click();
  await expect(mobileFlowHeader).toBeHidden();
  await page.getByTestId("tab-photo-mode").click();
  if (single) await page.getByTestId("button-quick-entry-toggle").click();
  return page.getByTestId(single ? "input-single-file" : "input-photo-file");
}

async function createPhotosAtLocations(
  request: Parameters<typeof createSessionViaApi>[0],
  sessionId: number,
  locations: Array<{ aisle: string; section: string }>,
) {
  const photos: Array<{ id: number }> = [];
  for (const location of locations) {
    const photo = await uploadTestPhoto(request, sessionId);
    const response = await request.patch(`/api/photos/${photo.id}`, { data: location });
    expect(response.ok(), await response.text()).toBe(true);
    photos.push(photo);
  }
  return photos;
}

async function queuedSectionValues(page: Page, sessionId: number): Promise<string[]> {
  return page.evaluate((currentSessionId) => new Promise<string[]>((resolve, reject) => {
    const request = indexedDB.open("reel-counter-offline", 3);
    request.onsuccess = () => {
      const transaction = request.result.transaction("photo-queue", "readonly");
      const getAll = transaction.objectStore("photo-queue").getAll();
      getAll.onsuccess = () => resolve(getAll.result
        .filter(item => item.sessionId === currentSessionId)
        .map(item => item.section)
        .sort((left, right) => Number(left) - Number(right)));
      getAll.onerror = () => reject(getAll.error);
    };
    request.onerror = () => reject(request.error);
  }), sessionId);
}

for (const single of [false, true]) {
  const mode = single ? "Single Entry" : "Photos Reel";

  test(`${mode}: desktop busy upload recovery retains file and registration identity`, async ({
    page, context, request, cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `${mode} busy recovery`);
    cleanupIds.push(session.id);
    const attempts: number[] = [];
    const registrationKeys: string[] = [];
    let acceptedUploads = 0;
    await context.route("**/api/uploads/direct", async route => {
      attempts.push(Date.now());
      expect(route.request().postDataBuffer()?.includes(photoFile.buffer)).toBe(true);
      if (attempts.length <= 2) {
        await route.fulfill({
          status: attempts.length === 1 ? 503 : 429,
          headers: { "Retry-After": "1" },
          contentType: "application/json",
          body: JSON.stringify({ error: "Upload busy" }),
        });
      } else {
        acceptedUploads++;
        await route.continue();
      }
    });
    await context.route(`**/api/sessions/${session.id}/photos`, async route => {
      if (route.request().method() !== "POST") return route.continue();
      registrationKeys.push(route.request().postDataJSON().registrationKey);
      if (registrationKeys.length === 1) {
        // Commit but lose the confirmation: reselecting must retain the identity
        // established before the busy waits, and reuse the already-uploaded bytes.
        const cookies = await context.cookies(route.request().url());
        const committed = await fetch(route.request().url(), {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: cookies.map(cookie => `${cookie.name}=${cookie.value}`).join("; "),
          },
          body: route.request().postData(),
        });
        expect(committed.ok, await committed.text()).toBe(true);
        await route.abort("connectionreset");
      } else {
        await route.continue();
      }
    });

    const input = await openUpload(page, session.id, single);
    await input.setInputFiles(photoFile);
    await expect(page.getByRole("status").filter({ hasText: "Upload busy. Waiting to retry" })).toBeVisible();
    await expect(input).toHaveValue(/desktop-busy\.png$/);
    await expect(page.getByText("Upload failed", { exact: true })).toHaveCount(0);
    await expect(page.getByTestId(single ? "button-single-upload" : "button-upload-photos")).toBeDisabled();
    await expect.poll(() => attempts.length).toBe(2);
    await expect(input).toHaveValue(/desktop-busy\.png$/);
    await expect(page.getByText("Upload failed", { exact: true })).toHaveCount(0);
    await expect.poll(() => registrationKeys.length, { timeout: 20_000 }).toBe(1);
    await expect(input).toHaveValue("");
    await input.setInputFiles(photoFile);
    await expect.poll(() => registrationKeys.length).toBe(2);
    await expect(input).toHaveValue("");

    expect(attempts).toHaveLength(3);
    expect(attempts[1] - attempts[0]).toBeGreaterThanOrEqual(1_000);
    expect(attempts[2] - attempts[1]).toBeGreaterThanOrEqual(1_000);
    expect(acceptedUploads).toBe(1);
    expect(registrationKeys[0]).toEqual(expect.any(String));
    expect(registrationKeys[0].length).toBeGreaterThan(0);
    expect(registrationKeys[1]).toBe(registrationKeys[0]);
    const photos = await request.get(`/api/sessions/${session.id}/photos`);
    expect(await photos.json()).toHaveLength(1);
  });

  test(`${mode}: cancelling a busy upload stops retries and the selected batch`, async ({
    page, context, request, cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `${mode} cancel busy upload`);
    cleanupIds.push(session.id);
    let attempts = 0;
    await context.route("**/api/uploads/direct", async route => {
      attempts++;
      await route.fulfill({
        status: 503, headers: { "Retry-After": "2" },
        contentType: "application/json", body: '{"error":"Upload busy"}',
      });
    });
    const input = await openUpload(page, session.id, single);
    await input.setInputFiles(single ? photoFile : [
      photoFile, { ...photoFile, name: "second-photo.png" },
    ]);
    await expect(page.getByRole("status").filter({ hasText: "Upload busy. Waiting to retry" })).toBeVisible();
    await page.getByTestId("button-cancel-photo-upload").click();
    await expect(page.getByTestId("button-cancel-photo-upload")).toHaveCount(0);
    await expect(input).toHaveValue("");
    // Beyond the advertised wait plus the shared policy's maximum jitter.
    await page.waitForTimeout(3_200);
    expect(attempts).toBe(1);
    await expect(page.getByText("Upload failed", { exact: true })).toHaveCount(0);
    const photos = await request.get(`/api/sessions/${session.id}/photos`);
    expect(await photos.json()).toHaveLength(0);
  });

  test(`${mode}: ordinary upload errors still fail without retry`, async ({
    page, context, request, cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `${mode} upload error`);
    cleanupIds.push(session.id);
    let attempts = 0;
    await context.route("**/api/uploads/direct", async route => {
      attempts++;
      await route.fulfill({ status: 400, contentType: "application/json", body: '{"error":"Invalid image"}' });
    });
    const input = await openUpload(page, session.id, single);
    await input.setInputFiles(photoFile);
    await expect(page.getByText("Upload failed", { exact: true })).toBeVisible();
    await expect(input).toHaveValue("");
    await expect(page.getByTestId("button-cancel-photo-upload")).toHaveCount(0);
    expect(attempts).toBe(1);
    const photos = await request.get(`/api/sessions/${session.id}/photos`);
    expect(await photos.json()).toHaveLength(0);
  });
}

test("Reel IDs: Enter jumps to the first exact photo from either location field", async ({
  page, request, cleanupIds,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const session = await createSessionViaApi(request, `Reel location exact ${Date.now()}`);
  cleanupIds.push(session.id);
  const [editedPhoto, firstMatch, secondMatch, firstAisleMatch, secondAisleMatch] = await createPhotosAtLocations(request, session.id, [
    { aisle: "A", section: "1" },
    { aisle: "A", section: "2" },
    { aisle: "A", section: "2" },
    { aisle: "B", section: "1" },
    { aisle: "C", section: "2" },
    { aisle: "C", section: "2" },
  ]);

  await openUpload(page, session.id, false);
  const section = page.getByTestId("input-photo-section");
  await expect(section).toBeVisible();
  await section.fill("2");
  await section.press("Enter");
  await expect(page.getByTestId("input-photo-number-top")).toHaveValue("02");

  const savedPhotos = await request.get(`/api/sessions/${session.id}/photos`);
  expect(savedPhotos.ok()).toBe(true);
  const saved = await savedPhotos.json() as Array<{ id: number; section: string }>;
  expect(saved.find(photo => photo.id === editedPhoto.id)?.section).toBe("2");

  const aisle = page.getByTestId("input-photo-aisle");
  await aisle.fill("C");
  await aisle.press("Enter");
  await expect(page.getByTestId("input-photo-number-top")).toHaveValue("05");
  const savedAfterAisleJump = await request.get(`/api/sessions/${session.id}/photos`);
  expect(savedAfterAisleJump.ok()).toBe(true);
  const finalPhotos = await savedAfterAisleJump.json() as Array<{ id: number; aisle: string }>;
  expect(finalPhotos.find(photo => photo.id === firstMatch.id)?.aisle).toBe("C");
  expect(firstMatch.id).toBeLessThan(secondMatch.id);
  expect(firstAisleMatch.id).toBeLessThan(secondAisleMatch.id);
});

test("Reel IDs: Damages uploads number after existing photos and entries online and offline", async ({
  page, context, request, cleanupIds,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const session = await createSessionViaApi(request, `Reel Damages numbering ${Date.now()}`);
  cleanupIds.push(session.id);
  const existingPhoto = await uploadTestPhoto(request, session.id);
  const photoUpdate = await request.patch(`/api/photos/${existingPhoto.id}`, {
    data: { aisle: "Damages", section: "007" },
  });
  expect(photoUpdate.ok(), await photoUpdate.text()).toBe(true);
  await createEntryViaApi(request, session.id, { aisle: " dAmAgEs ", section: "010" });

  const photosLoaded = page.waitForResponse(response =>
    response.url().includes(`/api/sessions/${session.id}/photos`) && response.ok(),
  );
  const entriesLoaded = page.waitForResponse(response =>
    response.url().includes(`/api/sessions/${session.id}/entries`) && response.ok(),
  );
  const input = await openUpload(page, session.id, false);
  await Promise.all([photosLoaded, entriesLoaded]);
  await expect(page.getByTestId("input-photo-aisle")).toHaveValue("Damages");

  const registeredSections: string[] = [];
  await context.route(`**/api/sessions/${session.id}/photos`, async route => {
    if (route.request().method() === "POST") {
      registeredSections.push(route.request().postDataJSON().section);
    }
    await route.continue();
  });
  await input.setInputFiles([
    photoFile,
    { ...photoFile, name: "damages-online-2.png" },
  ]);
  await expect.poll(() => registeredSections.length).toBe(2);
  expect(registeredSections).toEqual(["011", "012"]);

  await context.setOffline(true);
  await input.setInputFiles([
    { ...photoFile, name: "damages-offline-1.png" },
    { ...photoFile, name: "damages-offline-2.png" },
  ]);
  await expect.poll(() => queuedSectionValues(page, session.id)).toEqual(["013", "014"]);
});

test("Reel IDs: Enter falls forward by location and wraps when no later location exists", async ({
  page, request, cleanupIds,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const session = await createSessionViaApi(request, `Reel location fallback ${Date.now()}`);
  cleanupIds.push(session.id);
  const [editedPhoto, nextLocation] = await createPhotosAtLocations(request, session.id, [
    { aisle: "A", section: "1" },
    { aisle: "B", section: "3" },
    { aisle: "C", section: "1" },
  ]);

  await openUpload(page, session.id, false);
  const section = page.getByTestId("input-photo-section-top");
  await expect(section).toBeVisible();
  await expect(section).toHaveAttribute("enterkeyhint", "done");
  await section.fill("2");
  await section.press("Enter");
  await expect(page.getByTestId("input-photo-number")).toHaveValue("02");

  const savedPhotos = await request.get(`/api/sessions/${session.id}/photos`);
  expect(savedPhotos.ok()).toBe(true);
  const saved = await savedPhotos.json() as Array<{ id: number; section: string }>;
  expect(saved.find(photo => photo.id === editedPhoto.id)?.section).toBe("2");

  const aisle = page.getByTestId("input-photo-aisle");
  await aisle.fill("Z");
  await aisle.press("Enter");
  await expect(page.getByTestId("input-photo-number")).toHaveValue("01");

  const savedAfterWrap = await request.get(`/api/sessions/${session.id}/photos`);
  expect(savedAfterWrap.ok()).toBe(true);
  const finalPhotos = await savedAfterWrap.json() as Array<{ id: number; aisle: string }>;
  expect(finalPhotos.find(photo => photo.id === nextLocation.id)?.aisle).toBe("Z");
});
