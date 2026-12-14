/**
 * @feature mobile-photo-upload
 * Guards Mobile Flow's browser image preparation and durable queue lifecycle.
 */
import sharp from "sharp";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { observeUploadAttempts } from "./helpers/upload-attempts";
import { traceMobileUploads } from "./mobile-upload-trace";
import { mountIdentityQueue } from "./helpers/queue-identity-harness";
import { initializeOfflineQueueSchema } from "./helpers/offline-queue-database";
import {
  test,
  expect,
  createOrientedJpegFixture,
  createSessionViaApi,
  orientedJpegFixtureCases,
  uploadTestPhoto,
} from "./fixtures";

for (const fixtureCase of orientedJpegFixtureCases) {
  test(`prepares ${fixtureCase.name} with oriented pixels and dimensions @mobile-image-orientation`, async ({
    page,
  }, testInfo) => {
    const fixture = await createOrientedJpegFixture(fixtureCase);
    await test.step(`${testInfo.project.name}: ${fixture.name}`, async () => {
      await page.goto("/");
      const prepared = await page.evaluate(async ({ bytes, name }) => {
        const moduleUrl = "/src/lib/prepareMobileImage.ts";
        const { prepareMobileImage } = await import(/* @vite-ignore */ moduleUrl);
        const source = new File([new Uint8Array(bytes)], name, { type: "image/jpeg" });
        const result = await prepareMobileImage(source, 95);
        return {
          width: result.width,
          height: result.height,
          bytes: Array.from(new Uint8Array(await result.file.arrayBuffer())),
        };
      }, { bytes: Array.from(fixture.buffer), name: fixture.name });

      expect(prepared.width, `${testInfo.project.name} ${fixture.name} prepared width`)
        .toBe(fixture.preparedWidth);
      expect(prepared.height, `${testInfo.project.name} ${fixture.name} prepared height`)
        .toBe(fixture.preparedHeight);

      const sourceMetadata = await sharp(fixture.buffer).metadata();
      expect(sourceMetadata.width, `${testInfo.project.name} ${fixture.name} source pixel width`)
        .toBe(fixture.sourceWidth);
      expect(sourceMetadata.height, `${testInfo.project.name} ${fixture.name} source pixel height`)
        .toBe(fixture.sourceHeight);

      const preparedImage = sharp(Buffer.from(prepared.bytes));
      const preparedMetadata = await preparedImage.metadata();
      expect(preparedMetadata.width, `${testInfo.project.name} ${fixture.name} encoded width`)
        .toBe(fixture.preparedWidth);
      expect(preparedMetadata.height, `${testInfo.project.name} ${fixture.name} encoded height`)
        .toBe(fixture.preparedHeight);

      const { data, info } = await preparedImage.raw().toBuffer({ resolveWithObject: true });
      const corner = (x: number, y: number): [number, number, number] => {
        const offset = (y * info.width + x) * info.channels;
        return [
          data[offset] ?? 0,
          data[offset + 1] ?? 0,
          data[offset + 2] ?? 0,
        ];
      };
      const inset = 4;
      const corners = [
        corner(inset, inset),
        corner(info.width - inset - 1, inset),
        corner(inset, info.height - inset - 1),
        corner(info.width - inset - 1, info.height - inset - 1),
      ];
      const dominantChannels = corners.map(([red, green, blue]) => {
        if (red > 180 && green > 180 && blue < 100) return "yellow";
        if (red > green && red > blue) return "red";
        if (green > red && green > blue) return "green";
        return "blue";
      });
      expect(
        dominantChannels,
        `${testInfo.project.name} ${fixture.name} final pixel orientation`,
      ).toEqual(fixture.expectedCorners);
    });
  });
}

async function queuedPhotoCount(page: import("@playwright/test").Page): Promise<number> {
  await initializeOfflineQueueSchema(page);
  return page.evaluate(() => new Promise<number>((resolve, reject) => {
    const request = indexedDB.open("reel-counter-offline");
    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("photo-queue")) {
        resolve(0);
        return;
      }
      const transaction = db.transaction("photo-queue", "readonly");
      const count = transaction.objectStore("photo-queue").count();
      count.onsuccess = () => resolve(count.result);
      count.onerror = () => reject(count.error);
    };
    request.onerror = () => reject(request.error);
  }));
}

function queuedPhotoUpgradeSnapshotMatches(
  actual: Record<string, unknown> | null,
  expected: Record<string, unknown>,
): boolean {
  return actual !== null
    && Object.keys(actual).length === Object.keys(expected).length
    && Object.entries(expected).every(([key, value]) => actual[key] === value);
}

async function queuedPhotoSnapshot(page: import("@playwright/test").Page) {
  return page.evaluate(async () => {
    const modulePath = "/src/lib/offlineQueue.ts";
    const queue = await import(/* @vite-ignore */ modulePath) as typeof import("../client/src/lib/offlineQueue");
    const items = await queue.getQueuedPhotos();
    return Promise.all(items.map(async ({ blob, inFlight, claimedAt, ...record }) => ({
      ...record,
      blobSize: blob.size,
      blobType: blob.type,
      blobSha256: Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())))
        .map(byte => byte.toString(16).padStart(2, "0")).join(""),
    })));
  });
}

async function queuedPhotoNotes(page: import("@playwright/test").Page): Promise<string[]> {
  await initializeOfflineQueueSchema(page);
  return page.evaluate(() => new Promise<string[]>((resolve, reject) => {
    const request = indexedDB.open("reel-counter-offline");
    request.onsuccess = () => {
      const transaction = request.result.transaction("photo-queue", "readonly");
      const getAll = transaction.objectStore("photo-queue").getAll();
      getAll.onsuccess = () => resolve(getAll.result
        .sort((a, b) => a.originalFilename.localeCompare(b.originalFilename))
        .map(item => item.notes));
      getAll.onerror = () => reject(getAll.error);
    };
    request.onerror = () => reject(request.error);
  }));
}

async function queuedPhotoSections(page: import("@playwright/test").Page): Promise<string[]> {
  const items = await queuedPhotoSnapshot(page);
  return items.map(item => item.section).sort((left, right) => Number(left) - Number(right));
}

async function queuedUploadFilenames(page: import("@playwright/test").Page): Promise<string[]> {
  await initializeOfflineQueueSchema(page);
  return page.evaluate(() => new Promise<string[]>((resolve, reject) => {
    const request = indexedDB.open("reel-counter-offline");
    request.onsuccess = () => {
      const transaction = request.result.transaction("photo-queue", "readonly");
      const getAll = transaction.objectStore("photo-queue").getAll();
      getAll.onsuccess = () => resolve(getAll.result.map(item => item.uploadFilename).sort());
      getAll.onerror = () => reject(getAll.error);
    };
    request.onerror = () => reject(request.error);
  }));
}

async function queuedRegistrationKeys(page: import("@playwright/test").Page): Promise<string[]> {
  await initializeOfflineQueueSchema(page);
  return page.evaluate(() => new Promise<string[]>((resolve, reject) => {
    const request = indexedDB.open("reel-counter-offline");
    request.onsuccess = () => {
      const transaction = request.result.transaction("photo-queue", "readonly");
      const getAll = transaction.objectStore("photo-queue").getAll();
      getAll.onsuccess = () => resolve(getAll.result.map(item => item.registrationKey).sort());
      getAll.onerror = () => reject(getAll.error);
    };
    request.onerror = () => reject(request.error);
  }));
}

async function queuedUploadedObjectPaths(page: import("@playwright/test").Page): Promise<string[]> {
  await initializeOfflineQueueSchema(page);
  return page.evaluate(() => new Promise<string[]>((resolve, reject) => {
    const request = indexedDB.open("reel-counter-offline");
    request.onsuccess = () => {
      const transaction = request.result.transaction("photo-queue", "readonly");
      const getAll = transaction.objectStore("photo-queue").getAll();
      getAll.onsuccess = () => resolve(getAll.result
        .map(item => item.uploadedObjectPath)
        .filter((path): path is string => typeof path === "string"));
      getAll.onerror = () => reject(getAll.error);
    };
    request.onerror = () => reject(request.error);
  }));
}

async function ageQueuedPhotoClaims(
  page: import("@playwright/test").Page,
  ageMs: number,
): Promise<void> {
  await initializeOfflineQueueSchema(page);
  await page.evaluate((claimAge) => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open("reel-counter-offline");
    request.onsuccess = () => {
      const transaction = request.result.transaction("photo-queue", "readwrite");
      const store = transaction.objectStore("photo-queue");
      const getAll = store.getAll();
      getAll.onsuccess = () => {
        for (const item of getAll.result) {
          store.put({
            ...item,
            inFlight: true,
            claimedAt: Date.now() - claimAge,
          });
        }
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    };
    request.onerror = () => reject(request.error);
  }), ageMs);
}

type SeededQueueOwner = string | null;

async function seedQueuedPhoto(
  page: import("@playwright/test").Page,
  input: {
    id: string;
    sessionId: number;
    owner: SeededQueueOwner;
    registrationKey: string;
    uploadedObjectPath?: string;
    inFlight?: boolean;
    claimedAt?: unknown;
  },
): Promise<void> {
  await initializeOfflineQueueSchema(page);
  await page.evaluate((item) => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open("reel-counter-offline");
    request.onsuccess = () => {
      const transaction = request.result.transaction("photo-queue", "readwrite");
      transaction.objectStore("photo-queue").put({
        id: item.id,
        registrationKey: item.registrationKey,
        sessionId: item.sessionId,
        ...(item.owner === null ? {} : { userId: item.owner }),
        blob: new Blob(["queued-photo"], { type: "image/jpeg" }),
        originalFilename: "restored.jpg",
        uploadFilename: "restored.jpg",
        aisle: "A",
        section: "1",
        notes: "",
        isReceiving: false,
        isOnFloor: false,
        createdAt: Date.now(),
        inFlight: item.inFlight,
        claimedAt: item.claimedAt,
        uploadedObjectPath: item.uploadedObjectPath,
      });
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    };
    request.onerror = () => reject(request.error);
  }), input);
}

async function queuedPhotoOwners(
  page: import("@playwright/test").Page,
): Promise<Array<{ id: string; userId: string | null }>> {
  await initializeOfflineQueueSchema(page);
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open("reel-counter-offline");
    request.onsuccess = () => {
      const transaction = request.result.transaction("photo-queue", "readonly");
      const getAll = transaction.objectStore("photo-queue").getAll();
      getAll.onsuccess = () => resolve(getAll.result
        .map(item => ({ id: item.id, userId: item.userId ?? null }))
        .sort((a, b) => a.id.localeCompare(b.id)));
      getAll.onerror = () => reject(getAll.error);
    };
    request.onerror = () => reject(request.error);
  }));
}

async function enterMobileFlow(page: import("@playwright/test").Page): Promise<void> {
  const header = page.locator('[data-testid="header-mobile-flow"]');
  const toggle = page.locator('[data-testid="button-toggle-mobile"]');
  // The session is still loading when neither mode's controls exist. Wait for
  // its rendered interface before inspecting the mode (including on reload).
  await expect(toggle).toBeVisible();
  await expect(toggle).toBeEnabled();
  // The text exists even on phones where the label is visually hidden.
  // "Mobile Flow" explicitly means full mode; "Reel IDs" means capture mode.
  await expect(toggle).toHaveText(/^(Mobile Flow|Reel IDs)$/);
  if ((await toggle.textContent())?.trim() === "Mobile Flow") {
    await toggle.click();
  }
  await expect(header).toBeVisible();
  await expect(toggle).toHaveText("Reel IDs");
}

test.describe("Mobile Flow photo queue @mobile-photo-upload", () => {
  test("account-wide pending entries and other-session photos have no current-session trash control", async ({ page }) => {
    await mountIdentityQueue(page, { mobile: true, photoSession: 99 });
    await expect(page.getByTestId("text-pending-count")).toHaveText("2");
    await expect(page.getByTestId("input-mobile-aisle")).toBeVisible();
    await expect(page.getByTestId("button-discard-all-queued")).toHaveCount(0);
    const original = await page.evaluate(() => window.queueIdentity.snapshot("owner-A"));
    await page.evaluate(async () => {
      const path = "/src/lib/offlineQueue.ts";
      const queue = await import(path);
      const [other] = await queue.getQueuedPhotos(99, "owner-A");
      await queue.saveToQueue({ ...other, id: "current-photo", registrationKey: "current-photo", sessionId: 41,
        inFlight: true, claimedAt: Date.now() });
      window.queueIdentity.remountCapture();
    });
    await expect(page.getByTestId("text-pending-count")).toHaveText("3");
    const discard = page.getByRole("button", { name: "Discard queued photos for this session", exact: true });
    await expect(discard).toBeVisible();
    const box = await discard.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    expect(box!.y + box!.height).toBeLessThanOrEqual(844);
    await discard.click();
    await page.getByTestId("button-discard-confirm").click();
    await expect(discard).toHaveCount(0);
    await expect(page.getByTestId("text-pending-count")).toHaveText("2");
    expect(await page.evaluate(() => window.queueIdentity.snapshot("owner-A"))).toEqual(original);
    // An entry alone still contributes to the total, but never photo trash.
    await page.evaluate(async () => {
      const path = "/src/lib/offlineQueue.ts";
      const queue = await import(path);
      await queue.removeFromQueue("A-photo", "owner-A");
    });
    await expect(page.getByTestId("text-pending-count")).toHaveText("1");
    await expect(discard).toHaveCount(0);
    expect(await page.evaluate(() => window.queueIdentity.submitted)).toEqual([]);
  });

  test("keeps edited floor notes through aisle changes and saves them with the photo", async ({
    page,
    request,
    context,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Edited floor note ${Date.now()}`);
    cleanupIds.push(session.id);
    await page.goto(`/session/${session.id}`);
    await enterMobileFlow(page);

    const aisle = page.getByTestId("input-mobile-aisle");
    const section = page.getByTestId("input-mobile-section");
    const notes = page.getByTestId("input-mobile-capture-notes");
    await aisle.fill("12");
    await section.fill("7");
    await page.getByTestId("checkbox-on-floor").click();
    const editedNote = "Manual floor note: confirm this location at the dock.";
    await notes.fill(editedNote);
    await aisle.fill("13");
    await section.fill("8");
    await expect(notes).toHaveValue(editedNote);
    await page.getByTestId("checkbox-on-floor").click();
    await expect(notes).toHaveValue(editedNote);

    await context.setOffline(true);
    const image = await sharp({
      create: {
        width: 37,
        height: 23,
        channels: 3,
        background: { r: 32, g: 128, b: 224 },
      },
    }).png().toBuffer();
    await page.getByTestId("input-mobile-file").setInputFiles({
      name: "edited-floor-note.png",
      mimeType: "image/png",
      buffer: image,
    });
    await expect.poll(() => queuedPhotoCount(page)).toBe(1);
    expect(await queuedPhotoNotes(page)).toEqual([editedNote]);
  });

  test("uses typed notes once for a single capture while Damages Area stays persistent offline", async ({
    page,
    request,
    context,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `One-shot capture notes ${Date.now()}`);
    cleanupIds.push(session.id);
    await page.goto(`/session/${session.id}`);
    await enterMobileFlow(page);
    await context.setOffline(true);

    const notes = page.getByTestId("input-mobile-capture-notes");
    const damagesArea = page.getByTestId("checkbox-damages-area");
    const image = await sharp({
      create: { width: 23, height: 17, channels: 3, background: "#5b82c8" },
    }).png().toBuffer();
    await damagesArea.click();
    await notes.fill("Single capture detail");
    await page.getByTestId("input-mobile-file").setInputFiles({
      name: "photo-1.png",
      mimeType: "image/png",
      buffer: image,
    });
    await expect(notes).toHaveValue("");
    // A note entered while the selected image is still being prepared belongs
    // to the next action and must not be cleared when this one finishes.
    await notes.fill("Next capture detail");
    await expect(notes).toHaveValue("Next capture detail");
    await expect.poll(() => queuedPhotoCount(page)).toBe(1);
    expect(await queuedPhotoNotes(page)).toEqual(["Single capture detail\nDamages Area"]);

    await notes.fill("");
    await page.getByTestId("input-mobile-file").setInputFiles({
      name: "photo-2.png",
      mimeType: "image/png",
      buffer: image,
    });
    await expect.poll(() => queuedPhotoCount(page)).toBe(2);
    expect(await queuedPhotoNotes(page)).toEqual([
      "Single capture detail\nDamages Area",
      "Damages Area",
    ]);

    await damagesArea.click();
    await page.getByTestId("input-mobile-file").setInputFiles({
      name: "photo-3.png",
      mimeType: "image/png",
      buffer: image,
    });
    await expect.poll(() => queuedPhotoCount(page)).toBe(3);
    expect(await queuedPhotoNotes(page)).toEqual([
      "Single capture detail\nDamages Area",
      "Damages Area",
      "",
    ]);
  });

  test("applies typed notes only to the first queued photo in a multi-photo selection", async ({
    page,
    request,
    context,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Multi-photo capture notes ${Date.now()}`);
    cleanupIds.push(session.id);
    await page.goto(`/session/${session.id}`);
    await enterMobileFlow(page);
    await context.setOffline(true);

    const notes = page.getByTestId("input-mobile-capture-notes");
    const damagesArea = page.getByTestId("checkbox-damages-area");
    const image = await sharp({
      create: { width: 23, height: 17, channels: 3, background: "#c8754b" },
    }).png().toBuffer();
    await damagesArea.click();
    await notes.fill("Only the first photo gets this note");
    await page.getByTestId("input-mobile-file").setInputFiles([
      { name: "photo-1.png", mimeType: "image/png", buffer: image },
      { name: "photo-2.png", mimeType: "image/png", buffer: image },
    ]);

    await expect(notes).toHaveValue("");
    await expect.poll(() => queuedPhotoCount(page)).toBe(2);
    expect(await queuedPhotoNotes(page)).toEqual([
      "Only the first photo gets this note\nDamages Area",
      "Damages Area",
    ]);

    await damagesArea.click();
    await page.getByTestId("input-mobile-file").setInputFiles({
      name: "photo-3.png",
      mimeType: "image/png",
      buffer: image,
    });
    await expect.poll(() => queuedPhotoCount(page)).toBe(3);
    expect(await queuedPhotoNotes(page)).toEqual([
      "Only the first photo gets this note\nDamages Area",
      "Damages Area",
      "",
    ]);
  });

  test("auto-numbers Damages captures across existing photos and queued batches", async ({
    page,
    request,
    context,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Damages mobile numbering ${Date.now()}`);
    cleanupIds.push(session.id);
    const existingPhoto = await uploadTestPhoto(request, session.id);
    const savedExistingPhoto = await request.patch(`/api/photos/${existingPhoto.id}`, {
      data: { aisle: "Damages", section: "004" },
    });
    expect(savedExistingPhoto.ok(), await savedExistingPhoto.text()).toBe(true);

    const settingsResponse = await request.get("/api/settings");
    expect(settingsResponse.ok(), await settingsResponse.text()).toBe(true);
    const settings = await settingsResponse.json() as { sectionAdvanceStep?: number };
    const sectionAdvanceStep = settings.sectionAdvanceStep ?? 1;
    await page.goto(`/session/${session.id}`);
    await enterMobileFlow(page);
    const aisle = page.getByTestId("input-mobile-aisle");
    const section = page.getByTestId("input-mobile-section");
    await aisle.fill(" dAmAgEs ");
    await expect(section).not.toHaveClass(/border-red-500/);
    await expect(page.getByText("Section:", { exact: true })).not.toHaveClass(/text-\[hsl\(18,85%,40%\)\]/);

    const image = await sharp({
      create: { width: 23, height: 17, channels: 3, background: "#c8754b" },
    }).png().toBuffer();
    await context.setOffline(true);
    await page.getByTestId("checkbox-damages-area").click();
    await page.getByTestId("input-mobile-file").setInputFiles([
      { name: "damages-1.png", mimeType: "image/png", buffer: image },
      { name: "damages-2.png", mimeType: "image/png", buffer: image },
    ]);
    await expect.poll(() => queuedPhotoCount(page)).toBe(2);
    const firstAutoSection = 4 + sectionAdvanceStep;
    expect(await queuedPhotoSections(page)).toEqual([
      String(firstAutoSection).padStart(3, "0"),
      String(firstAutoSection + 1).padStart(3, "0"),
    ]);
    expect(await queuedPhotoNotes(page)).toEqual(["Damages Area", "Damages Area"]);

    await section.fill("050");
    await page.getByTestId("input-mobile-file").setInputFiles({
      name: "damages-manual.png",
      mimeType: "image/png",
      buffer: image,
    });
    await expect.poll(() => queuedPhotoCount(page)).toBe(3);
    expect(await queuedPhotoSections(page)).toEqual([
      String(firstAutoSection).padStart(3, "0"),
      String(firstAutoSection + 1).padStart(3, "0"),
      "050",
    ]);

    await section.fill("");
    await page.getByTestId("input-mobile-file").setInputFiles({
      name: "damages-next.png",
      mimeType: "image/png",
      buffer: image,
    });
    await expect.poll(() => queuedPhotoCount(page)).toBe(4);
    expect(await queuedPhotoSections(page)).toEqual([
      String(firstAutoSection).padStart(3, "0"),
      String(firstAutoSection + 1).padStart(3, "0"),
      "050",
      String(50 + sectionAdvanceStep).padStart(3, "0"),
    ]);
    expect(await queuedPhotoNotes(page)).toEqual([
      "Damages Area",
      "Damages Area",
      "Damages Area",
      "Damages Area",
    ]);
  });

  test("shares a durable 429 cooldown across both photo consumers and reload @mobile-image-orientation", async ({
    page, context, request, cleanupIds,
  }, testInfo) => {
    const session = await createSessionViaApi(request, `Upload cooldown guard ${Date.now()}`);
    cleanupIds.push(session.id);
    let allowRecovery = false;
    const retryAfterSeconds = 120;
    const attempts: number[] = [];
    const uploadStatuses: number[] = [];
    const registrations: string[] = [];
    await page.clock.install();
    await context.route("**/api/uploads/direct", async route => {
      // Use the browser clock so advancing the persisted cooldown is observable.
      attempts.push(await page.evaluate(() => Date.now()));
      if (allowRecovery) return route.continue();
      await route.fulfill({
        status: 429,
        contentType: "application/json",
        headers: {
          "Retry-After": String(retryAfterSeconds),
          "RateLimit-Limit": "30",
          "RateLimit-Remaining": "0",
          "RateLimit-Reset": String(retryAfterSeconds),
          "RateLimit-Policy": "30;w=900",
        },
        body: JSON.stringify({ message: "Too many requests, please try again later." }),
      });
    });
    context.on("request", outgoing => {
      if (outgoing.method() === "POST"
        && new URL(outgoing.url()).pathname === `/api/sessions/${session.id}/photos`) {
        registrations.push(outgoing.postDataJSON().registrationKey);
      }
    });
    context.on("response", response => {
      if (response.request().method() === "POST"
        && new URL(response.url()).pathname === "/api/uploads/direct") {
        uploadStatuses.push(response.status());
      }
    });
    const snapshot = () => page.evaluate(async () => {
      const moduleUrl = "/src/lib/offlineQueue.ts";
      const { getQueuedPhotos, getPhotoUploadCooldown } = await import(/* @vite-ignore */ moduleUrl);
      const items = await getQueuedPhotos();
      const ownerId = items[0]?.userId;
      const cooldown = ownerId ? await getPhotoUploadCooldown(ownerId) : undefined;
      return {
        cooldown,
        items: await Promise.all(items.map(async (item: { id: string; userId?: string; registrationKey: string; blob: Blob; uploadedObjectPath?: string }) => ({
        id: item.id,
        userId: item.userId,
        registrationKey: item.registrationKey,
        bytes: Array.from(new Uint8Array(await item.blob.arrayBuffer())),
        uploadedObjectPath: item.uploadedObjectPath ?? null,
        }))),
      };
    });
    const waitState = () => page.evaluate(async () => {
      const moduleUrl = "/src/lib/offlineQueue.ts";
      const { getQueuedPhotos } = await import(/* @vite-ignore */ moduleUrl);
      const [item] = await getQueuedPhotos();
      return item ? {
        id: item.id,
        inFlight: item.inFlight ?? false,
        retryNotBefore: item.retryNotBefore,
        uploadWaitCount: item.uploadWaitCount,
      } : null;
    });
    await page.goto(`/session/${session.id}`);
    await enterMobileFlow(page);
    await context.setOffline(true);
    const jpeg = await sharp({
      create: { width: 17, height: 13, channels: 3, background: "#5078c8" },
    }).jpeg().toBuffer();
    await page.getByTestId("input-mobile-file").setInputFiles({
      name: "throttle-diagnostic.jpg", mimeType: "image/jpeg", buffer: jpeg,
    });
    await expect.poll(() => queuedPhotoCount(page)).toBe(1);
    const before = (await snapshot()).items;
    await context.setOffline(false);
    await expect.poll(async () => (await waitState())?.uploadWaitCount, { timeout: 20_000 }).toBe(1);
    const waiting = await waitState();
    expect(waiting).toMatchObject({ id: before[0].id, inFlight: false });
    const deadline = waiting!.retryNotBefore as number;
    expect(deadline).toBeGreaterThanOrEqual(attempts[0] + retryAfterSeconds * 1_000);
    expect(uploadStatuses).toEqual([429]);
    await expect.poll(() => attempts.length, { timeout: 20_000 }).toBe(1);
    await expect(page.getByTestId("upload-waiting-status")).toBeVisible();
    await expect(page.getByTestId("button-discard-all-queued")).toBeVisible();
    await expect(page.getByTestId("upload-waiting-status")).toContainText("saved photo");
    const retained = await snapshot();
    expect(retained.items).toHaveLength(1);
    expect(retained.items[0].bytes.length).toBeGreaterThan(0);
    expect(retained.cooldown).toBeGreaterThan(Date.now());
    expect(registrations).toEqual([]);
    const claimIsolation = await page.evaluate(async sessionId => {
      const moduleUrl = "/src/lib/offlineQueue.ts";
      const queue = await import(/* @vite-ignore */ moduleUrl);
      const ownerId = (await queue.getQueuedPhotos(sessionId))[0]?.userId;
      if (!ownerId) throw new Error("The retained photo has no verified queue owner");
      const saveProbe = async (id: string, userId: string) => queue.saveToQueue({
        id,
        registrationKey: id,
        sessionId,
        userId,
        blob: new Blob(["probe"], { type: "image/jpeg" }),
        originalFilename: "probe.jpg",
        uploadFilename: "probe.jpg",
        aisle: "A",
        section: "1",
        notes: "",
        isReceiving: false,
        isOnFloor: false,
        createdAt: Date.now(),
      });
      const sameOwnerId = "same-owner-cooldown-claim-probe";
      await saveProbe(sameOwnerId, ownerId);
      const sameOwnerClaimed = await queue.claimPhotoInFlight(sameOwnerId, ownerId);
      await queue.removeFromQueue(sameOwnerId, ownerId);

      const otherOwnerId = "other-owner-cooldown-claim-probe";
      await saveProbe(otherOwnerId, "different-account");
      const otherOwnerClaimed = await queue.claimPhotoInFlight(otherOwnerId, "different-account");
      if (otherOwnerClaimed) await queue.clearPhotoInFlight(otherOwnerId, "different-account");
      await queue.removeFromQueue(otherOwnerId, "different-account");
      return { sameOwnerClaimed, otherOwnerClaimed };
    }, session.id);
    expect(claimIsolation).toEqual({
      sameOwnerClaimed: false,
      otherOwnerClaimed: true,
    });
    await page.reload();
    await enterMobileFlow(page);
    await expect(page.getByTestId("upload-waiting-status")).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    const stateAtReload = await snapshot();
    expect(stateAtReload).toEqual(retained);

    const clock = await page.evaluate(async () => {
      const moduleUrl = "/src/lib/offlineQueue.ts";
      const { getQueuedPhotos, getPhotoUploadCooldown } = await import(/* @vite-ignore */ moduleUrl);
      const queued = await getQueuedPhotos();
      const ownerId = queued[0]?.userId;
      return {
        now: Date.now(),
        deadline: ownerId ? await getPhotoUploadCooldown(ownerId) : undefined,
      };
    });
    expect(clock.deadline).toBeGreaterThan(clock.now);
    expect(clock.deadline).toBe(deadline);
    await page.clock.runFor(clock.deadline! - clock.now - 1);
    expect(attempts, "neither the foreground flow nor the background sweep retries early").toHaveLength(1);
    expect(registrations).toEqual([]);
    expect((await snapshot()).items).toEqual(retained.items);
    allowRecovery = true;
    await page.clock.runFor(1);
    await page.clock.resume();
    await expect.poll(() => queuedPhotoCount(page), { timeout: 20_000 }).toBe(0);
    expect(attempts.length).toBeGreaterThanOrEqual(2);
    expect(attempts.slice(1).every(at => at >= deadline)).toBe(true);
    expect(uploadStatuses.filter(status => status === 200)).toHaveLength(1);
    expect(uploadStatuses.every(status => [200, 429, 503].includes(status))).toBe(true);
    expect(registrations).toEqual([retained.items[0].registrationKey]);
    const photos = await request.get(`/api/sessions/${session.id}/photos`);
    expect(photos.ok()).toBe(true);
    const photoRows = await photos.json();
    expect(photoRows).toHaveLength(1);
    expect(photoRows[0].registrationKey).toBe(before[0].registrationKey);
    const observationPath = testInfo.outputPath("controlled-429-observation.json");
    await mkdir(dirname(observationPath), { recursive: true });
    await writeFile(observationPath, JSON.stringify({
      injectedRetryAfterSeconds: retryAfterSeconds,
      retryNotBefore: deadline,
      attempts,
      uploadStatuses,
      elapsedBetweenFirstAttemptsMs: attempts[1] - attempts[0],
      queueRegistrationKey: before[0].registrationKey,
      queueBytesAndIdentityRetained: true,
      registrationBeforeUpload: false,
      registrationCount: registrations.length,
      queueCleared: true,
    }, null, 2));
    await testInfo.attach("controlled-429-observation", {
      contentType: "application/json", path: observationPath,
    });
  });
  test("rejects failed session readiness without toggling and recovers through Retry @mobile-image-orientation", async ({
    page,
    request,
  }, testInfo) => {
    expect(testInfo.project.use.isMobile).toBe(true);
    expect(testInfo.project.use.hasTouch).toBe(true);
    const session = await createSessionViaApi(request, `Failed readiness ${Date.now()}`);
    await page.addInitScript(() => {
      const clicks: string[] = [];
      Object.assign(window, { mobileFlowToggleClicks: clicks });
      document.addEventListener("click", event => {
        const toggle = (event.target as Element | null)?.closest('[data-testid="button-toggle-mobile"]');
        if (toggle) clicks.push(toggle.textContent?.trim() ?? "");
      }, true);
    });

    const sessionPath = `/api/sessions/${session.id}`;
    const matchesSession = (url: URL) => url.pathname === sessionPath;
    const isSessionGet = (response: import("@playwright/test").Response) =>
      new URL(response.url()).pathname === sessionPath && response.request().method() === "GET";
    const sessionReadStatuses: number[] = [];
    page.on("response", response => {
      if (isSessionGet(response)) sessionReadStatuses.push(response.status());
    });
    let failNextSessionRead = true;
    await page.route(matchesSession, async route => {
      if (route.request().method() !== "GET") return route.continue();
      if (!failNextSessionRead) return route.continue();
      failNextSessionRead = false;
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ message: "Controlled session readiness failure" }),
      });
    });
    try {
      const initialReadPromise = page.waitForResponse(response =>
        isSessionGet(response) && response.status() === 503);
      await page.goto(`/session/${session.id}`);
      const initialRead = await initialReadPromise;
      expect(initialRead.status()).toBe(503);
      expect(sessionReadStatuses).toEqual([503]);

      const retry = page.getByTestId("button-retry-session");
      const toggle = page.getByTestId("button-toggle-mobile");
      const header = page.getByTestId("header-mobile-flow");
      const aisle = page.getByTestId("input-mobile-aisle");
      const fileInput = page.getByTestId("input-mobile-file");
      const uploadButton = page.getByTestId("button-mobile-upload");
      await expect(page.getByText("Failed to load session", { exact: true })).toBeVisible();
      await expect(retry).toBeVisible();
      await expect(retry).toBeEnabled();
      await expect(toggle).toHaveCount(0);
      await expect(header).toHaveCount(0);
      await expect(aisle).toHaveCount(0);
      await expect(fileInput).toHaveCount(0);
      await expect(uploadButton).toHaveCount(0);

      // Invoke once and let the unchanged helper's normal assertion bound
      // expire. Failure is not evidence of full mode or permission to click.
      await expect(enterMobileFlow(page)).rejects.toThrow(/toBeVisible/);
      await expect(page.getByText("Failed to load session", { exact: true })).toBeVisible();
      await expect(retry).toBeVisible();
      await expect(retry).toBeEnabled();
      await expect(toggle).toHaveCount(0);
      expect(await page.evaluate(() =>
        (window as typeof window & { mobileFlowToggleClicks: string[] }).mobileFlowToggleClicks)).toEqual([]);

      // Dismiss the welcome dialog if it is still shown for this account.
      await page.addLocatorHandler(page.getByTestId("dialog-help-onboarding"), async (dialog) => {
        await dialog.getByRole("button", { name: "Not now", exact: true }).click();
      });
      const welcome = page.getByTestId("dialog-help-onboarding");
      if (await welcome.isVisible()) {
        await welcome.getByRole("button", { name: "Not now", exact: true }).click();
        await expect(welcome).toBeHidden();
      }

      // Fail only the next session read, triggered by this explicit Retry.
      failNextSessionRead = true;
      const failedRetryReadPromise = page.waitForResponse(response =>
        isSessionGet(response) && response.status() === 503);
      await retry.click();
      const failedRetryRead = await failedRetryReadPromise;
      expect(failedRetryRead.status()).toBe(503);
      expect(sessionReadStatuses).toEqual([503, 503]);
      await expect(page.getByText("Failed to load session", { exact: true })).toBeVisible();
      await expect(retry).toBeVisible();
      await expect(retry).toBeEnabled();
      await expect(toggle).toHaveCount(0);
      await expect(header).toHaveCount(0);
      await expect(aisle).toHaveCount(0);
      await expect(fileInput).toHaveCount(0);
      await expect(uploadButton).toHaveCount(0);
      expect(await page.evaluate(() =>
        (window as typeof window & { mobileFlowToggleClicks: string[] }).mobileFlowToggleClicks)).toEqual([]);

      // Remove only this GET override; the second explicit Retry must fetch the real session.
      await page.unroute(matchesSession);
      const [recovered] = await Promise.all([
        page.waitForResponse(response =>
          isSessionGet(response) && response.ok()),
        retry.click(),
      ]);
      expect(recovered.status()).toBe(200);
      expect((await recovered.json()).id).toBe(session.id);
      expect(sessionReadStatuses).toEqual([503, 503, 200]);
      await enterMobileFlow(page);
      await expect(header).toBeVisible();
      await expect(page.getByTestId("text-session-name")).toHaveText(session.name);
      await expect(page.getByTestId("input-mobile-aisle")).toBeVisible();
      await expect(toggle).toHaveText("Reel IDs");
      await expect(retry).toHaveCount(0);
      expect(await page.evaluate(() =>
        (window as typeof window & { mobileFlowToggleClicks: string[] }).mobileFlowToggleClicks)).toEqual([]);
    } finally {
      await page.unroute(matchesSession);
    }
  });

  test("returns to the dashboard after a real missing-session 404 @mobile-image-orientation", async ({
    page,
    request,
  }, testInfo) => {
    expect(testInfo.project.use.isMobile).toBe(true);
    expect(testInfo.project.use.hasTouch).toBe(true);
    const session = await createSessionViaApi(request, `Missing session ${Date.now()}`);
    const deleted = await request.delete(`/api/sessions/${session.id}`);
    expect(deleted.status()).toBe(200);
    expect(await deleted.json()).toEqual({ success: true });

    await page.addInitScript(() => {
      const clicks: string[] = [];
      Object.assign(window, { mobileFlowToggleClicks: clicks });
      document.addEventListener("click", event => {
        const toggle = (event.target as Element | null)?.closest('[data-testid="button-toggle-mobile"]');
        if (toggle) clicks.push(toggle.textContent?.trim() ?? "");
      }, true);
    });

    const sessionPath = `/api/sessions/${session.id}`;
    const missingSessionResponse = page.waitForResponse(response =>
      new URL(response.url()).pathname === sessionPath &&
      response.request().method() === "GET");
    await page.goto(`/session/${session.id}`);
    const response = await missingSessionResponse;
    expect(response.status()).toBe(404);

    await page.addLocatorHandler(page.getByTestId("dialog-help-onboarding"), async (dialog) => {
      await dialog.getByRole("button", { name: "Not now", exact: true }).click();
    });
    const welcome = page.getByTestId("dialog-help-onboarding");
    if (await welcome.isVisible()) {
      await welcome.getByRole("button", { name: "Not now", exact: true }).click();
      await expect(welcome).toBeHidden();
    }

    const toggle = page.getByTestId("button-toggle-mobile");
    const header = page.getByTestId("header-mobile-flow");
    const backToDashboard = page.getByTestId("button-error-back");
    await expect(page.getByText("Failed to load session", { exact: true })).toBeVisible();
    await expect(backToDashboard).toBeVisible();
    await expect(page.getByTestId("button-retry-session")).toBeVisible();
    await expect(toggle).toHaveCount(0);
    await expect(header).toHaveCount(0);

    await expect(enterMobileFlow(page)).rejects.toThrow(/toBeVisible/);
    expect(await page.evaluate(() =>
      (window as typeof window & { mobileFlowToggleClicks: string[] }).mobileFlowToggleClicks)).toEqual([]);

    await Promise.all([
      page.waitForURL(url => url.pathname === "/"),
      backToDashboard.click(),
    ]);
    await expect(page.getByTestId("button-new-session")).toBeVisible();
    await expect(page.getByTestId("input-search-sessions")).toBeVisible();
    await expect(page.getByTestId(`card-session-${session.id}`)).toHaveCount(0);

    const stillMissing = await request.get(sessionPath);
    expect(stillMissing.status()).toBe(404);
    expect(testInfo.project.use.isMobile).toBe(true);
  });

  for (const initialMode of ["phone capture", "full mode"] as const) {
    test(`waits for delayed session readiness from ${initialMode} @mobile-image-orientation`, async ({
      page,
      request,
    }, testInfo) => {
      expect(testInfo.project.use.isMobile).toBe(true);
      expect(testInfo.project.use.hasTouch).toBe(true);
      if (initialMode === "full mode") {
        // A fresh mount uses the unchanged production desktop-width default.
        await page.setViewportSize({ width: 1024, height: 900 });
      }
      const session = await createSessionViaApi(request, `Readiness ${initialMode} ${Date.now()}`);
      await page.addInitScript(() => {
        const clicks: string[] = [];
        Object.assign(window, { mobileFlowToggleClicks: clicks });
        document.addEventListener("click", event => {
          const toggle = (event.target as Element | null)?.closest('[data-testid="button-toggle-mobile"]');
          if (toggle) clicks.push(toggle.textContent?.trim() ?? "");
        }, true);
      });

      let releaseSession!: () => void;
      const released = new Promise<void>(resolve => { releaseSession = resolve; });
      let observeRequest!: () => void;
      const requested = new Promise<void>(resolve => { observeRequest = resolve; });
      const sessionPath = `/api/sessions/${session.id}`;
      await page.route(url => url.pathname === sessionPath, async route => {
        if (route.request().method() !== "GET") return route.continue();
        observeRequest();
        await released;
        // Delay only readiness: preserve the real authenticated server response.
        await route.continue();
      });
      let entering: Promise<void> | undefined;
      try {
        await page.goto(`/session/${session.id}`);
        await requested;
        await expect(page.locator('[data-testid="header-mobile-flow"]')).toHaveCount(0);
        await expect(page.locator('[data-testid="button-toggle-mobile"]')).toHaveCount(0);
        entering = enterMobileFlow(page);
        // Browser round-trip while readiness is held: the old immediate
        // isVisible probe sees no header and queues its disabling click here.
        await expect(page.locator('[data-testid="button-toggle-mobile"]')).toHaveCount(0);
        releaseSession();
        await entering;
        await expect(page.locator('[data-testid="text-session-name"]')).toHaveText(session.name);
        await expect(page.locator('[data-testid="input-mobile-aisle"]')).toBeVisible();
        const clicks = await page.evaluate(() =>
          (window as typeof window & { mobileFlowToggleClicks: string[] }).mobileFlowToggleClicks);
        expect(clicks).toEqual(initialMode === "phone capture" ? [] : ["Mobile Flow"]);
        // Re-entering an active view is idempotent, not a second toggle attempt.
        await enterMobileFlow(page);
        expect(await page.evaluate(() =>
          (window as typeof window & { mobileFlowToggleClicks: string[] }).mobileFlowToggleClicks)).toEqual(clicks);
        await testInfo.attach("reconnect-observation", {
          body: JSON.stringify({
            reconnectingVisible: await page.locator('[data-testid="text-ws-reconnecting"]').isVisible(),
          }),
          contentType: "application/json",
        });
      } finally {
        releaseSession();
        await entering?.catch(() => {});
      }
    });
  }

  test("keeps phone capture active through delayed reload readiness @mobile-image-orientation", async ({
    page,
    request,
    cleanupIds,
  }, testInfo) => {
    expect(testInfo.project.use.isMobile).toBe(true);
    expect(testInfo.project.use.hasTouch).toBe(true);
    const session = await createSessionViaApi(request, `Reload Readiness ${Date.now()}`);
    cleanupIds.push(session.id);
    await page.addInitScript(() => {
      const clicks: string[] = [];
      Object.assign(window, {
        mobileFlowDocumentId: crypto.randomUUID(),
        mobileFlowToggleClicks: clicks,
      });
      document.addEventListener("click", event => {
        const toggle = (event.target as Element | null)?.closest('[data-testid="button-toggle-mobile"]');
        if (toggle) clicks.push(toggle.textContent?.trim() ?? "");
      }, true);
    });
    const documentState = () => page.evaluate(() => {
      const state = window as typeof window & {
        mobileFlowDocumentId: string;
        mobileFlowToggleClicks: string[];
      };
      return { id: state.mobileFlowDocumentId, clicks: state.mobileFlowToggleClicks };
    });

    await page.goto(`/session/${session.id}`);
    await enterMobileFlow(page);
    await expect(page.locator('[data-testid="text-session-name"]')).toHaveText(session.name);
    await expect(page.locator('[data-testid="input-mobile-aisle"]')).toBeVisible();
    const initialDocument = await documentState();
    expect(initialDocument.clicks).toEqual([]);

    let releaseSession!: () => void;
    const released = new Promise<void>(resolve => { releaseSession = resolve; });
    let observeRequest!: () => void;
    const requested = new Promise<void>(resolve => { observeRequest = resolve; });
    let heldRequests = 0;
    const sessionPath = `/api/sessions/${session.id}`;
    await page.route(url => url.pathname === sessionPath, async route => {
      if (route.request().method() !== "GET" || heldRequests !== 0) return route.continue();
      heldRequests++;
      observeRequest();
      await released;
      // Only the reload's session readiness is delayed; use the real response.
      await route.continue();
    });
    let entering: Promise<void> | undefined;
    try {
      await page.reload();
      await requested;
      const reloadedDocument = await documentState();
      expect(reloadedDocument.id).not.toBe(initialDocument.id);
      expect(reloadedDocument.clicks).toEqual([]);
      await expect(page.locator('[data-testid="header-mobile-flow"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="button-toggle-mobile"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="input-mobile-aisle"]')).toHaveCount(0);
      entering = enterMobileFlow(page);
      // Complete a browser round-trip while the helper is waiting on readiness.
      await expect(page.locator('[data-testid="button-toggle-mobile"]')).toHaveCount(0);
      releaseSession();
      await entering;
      expect(heldRequests).toBe(1);
      await expect(page.locator('[data-testid="header-mobile-flow"]')).toBeVisible();
      await expect(page.locator('[data-testid="text-session-name"]')).toHaveText(session.name);
      await expect(page.locator('[data-testid="input-mobile-aisle"]')).toBeVisible();
      expect(await documentState()).toEqual({ id: reloadedDocument.id, clicks: [] });
      await enterMobileFlow(page);
      await expect(page.locator('[data-testid="header-mobile-flow"]')).toBeVisible();
      await expect(page.locator('[data-testid="input-mobile-aisle"]')).toBeVisible();
      expect(await documentState()).toEqual({ id: reloadedDocument.id, clicks: [] });
    } finally {
      releaseSession();
      await entering?.catch(() => {});
    }
  });

  test("hands a captured photo to Photos Reel and reloads its protected image @mobile-image-orientation", async ({
    page,
    context,
    request,
  }, testInfo) => {
    expect(testInfo.project.use.isMobile, "this handoff must run in a phone project").toBe(true);
    expect(testInfo.project.use.hasTouch, "the phone project must support touch").toBe(true);
    const session = await createSessionViaApi(request, `Mobile Reel Handoff ${Date.now()}`);
    const uploadResponses: import("@playwright/test").Response[] = [];
    const registrationResponses: import("@playwright/test").Response[] = [];
    const imageResponses: import("@playwright/test").Response[] = [];
    const photoApiPath = `/api/sessions/${session.id}/photos`;
    page.on("response", response => {
      if (response.request().method() === "POST" && response.url().endsWith("/api/uploads/direct")) {
        uploadResponses.push(response);
      }
      if (response.request().method() === "POST" && response.url().endsWith(photoApiPath)) {
        registrationResponses.push(response);
      }
      if (response.request().method() === "GET" && new URL(response.url()).pathname.startsWith("/uploads/")) {
        imageResponses.push(response);
      }
    });

    await page.goto(`/session/${session.id}`);
    await enterMobileFlow(page);
    await page.locator('[data-testid="input-mobile-aisle"]').fill("B");
    await page.locator('[data-testid="input-mobile-section"]').fill("007");
    const image = await sharp({
      create: { width: 37, height: 23, channels: 3, background: { r: 42, g: 116, b: 204 } },
    }).jpeg({ quality: 90 }).toBuffer();
    await context.setOffline(true);
    const chooserPromise = page.waitForEvent("filechooser");
    await page.locator('[data-testid="button-mobile-upload"]').click();
    const chooser = await chooserPromise;
    await chooser.setFiles({ name: "handoff.jpg", mimeType: "image/jpeg", buffer: image });

    await expect.poll(() => queuedPhotoCount(page)).toBe(1);
    await expect(page.locator('[data-testid="upload-queue-status"]')).toBeVisible();
    expect(uploadResponses).toHaveLength(0);
    expect(registrationResponses).toHaveLength(0);
    await context.setOffline(false);
    await expect.poll(() => registrationResponses.length, { timeout: 30_000 }).toBe(1);
    await expect.poll(() => queuedPhotoCount(page), { timeout: 20_000 }).toBe(0);
    await expect(page.locator('[data-testid="upload-queue-status"]')).toBeHidden();
    expect(uploadResponses, "direct upload response").toHaveLength(1);
    expect(uploadResponses[0].ok(), `direct upload returned ${uploadResponses[0].status()}`).toBe(true);
    const upload = await uploadResponses[0].json() as { objectPath: string };
    expect(upload.objectPath).toMatch(/^\/uploads\/[A-Za-z0-9._-]+$/);
    expect(registrationResponses, "photo registration response").toHaveLength(1);
    expect(registrationResponses[0].ok(), `photo registration returned ${registrationResponses[0].status()}`).toBe(true);
    const registered = await registrationResponses[0].json() as { id: number; objectStorageKey: string };
    expect(registered.id).toEqual(expect.any(Number));
    expect(registered.objectStorageKey).toBe(upload.objectPath);
    const expectedFilename = `S${session.id}_P${String(registered.id).padStart(4, "0")}.jpg`;

    const readPhotos = async () => {
      const response = await request.get(photoApiPath);
      expect(response.ok(), `session photos returned ${response.status()}: ${await response.text()}`).toBe(true);
      return response.json() as Promise<Array<{
        id: number; objectStorageKey: string; width: number; height: number;
        aisle: string; section: string; originalFilename: string;
      }>>;
    };
    const photos = await readPhotos();
    expect(photos).toHaveLength(1);
    expect(photos[0]).toMatchObject({
      id: registered.id,
      objectStorageKey: upload.objectPath,
      width: 37,
      height: 23,
      aisle: "B",
      section: "007",
      originalFilename: expectedFilename,
    });

    const successfulImageReads = () => imageResponses.filter(response =>
      new URL(response.url()).pathname === upload.objectPath && response.ok()
    ).length;
    const assertReelImage = async (previousReads: number) => {
      await expect(page.locator('[data-testid="tab-strip-mode"]')).toHaveAttribute("data-state", "active");
      const card = page.locator(`[data-testid="strip-card-${registered.id}"]`);
      await expect(card).toBeVisible();
      const thumb = card.locator(`[data-testid="img-strip-thumb-${registered.id}"]`);
      await thumb.scrollIntoViewIfNeeded();
      await expect(thumb).toHaveAttribute("src", upload.objectPath);
      await expect.poll(() => thumb.evaluate((element: HTMLImageElement) => ({
        loaded: element.complete && element.naturalWidth > 0 && element.naturalHeight > 0,
        width: element.naturalWidth,
        height: element.naturalHeight,
      })), { timeout: 20_000 }).toEqual({ loaded: true, width: 37, height: 23 });
      await expect.poll(successfulImageReads, { timeout: 20_000 }).toBeGreaterThan(previousReads);
      await expect(page.locator('[data-testid^="strip-card-"]')).toHaveCount(1);
    };

    await page.locator('[data-testid="button-toggle-mobile"]').click();
    await page.locator('[data-testid="tab-strip-mode"]').click();
    await assertReelImage(0);
    const readsBeforeReload = successfulImageReads();
    await page.reload();
    // Phone layouts open Mobile Flow on a fresh document.
    await enterMobileFlow(page);
    await page.locator('[data-testid="button-toggle-mobile"]').click();
    await page.locator('[data-testid="tab-strip-mode"]').click();
    await assertReelImage(readsBeforeReload);
    expect(await readPhotos()).toEqual(photos);
    expect(await queuedPhotoCount(page)).toBe(0);
    expect(uploadResponses).toHaveLength(1);
    expect(registrationResponses).toHaveLength(1);
  });

  test("queued photo survives a real offline database schema upgrade", async ({ page }) => {
    const ownerId = "offline-upgrade-owner";
    const createdAt = 1_765_556_789_000;
    const photoBytes = "queued-photo-bytes-before-schema-upgrade";
    const expected = {
      id: "version-three-photo",
      registrationKey: "version-three-registration",
      sessionId: 7321,
      userId: ownerId,
      originalFilename: "original-capture.jpg",
      uploadFilename: "capture-upload.jpg",
      width: 4032,
      height: 3024,
      photoQuality: 91,
      aisle: "Receiving",
      section: "014",
      notes: "captured before the schema upgrade",
      isReceiving: true,
      isOnFloor: false,
      createdAt,
      uploadedObjectPath: "/uploads/already-uploaded-capture.jpg",
      isDetailShot: true,
      parentPhotoId: 811,
      linkedPinLabel: "Receiving detail",
      blobType: "image/jpeg",
      blobSize: Buffer.byteLength(photoBytes),
      blobSha256: createHash("sha256").update(photoBytes).digest("hex"),
    };
    await page.route("**/__offline-queue-v3-upgrade-fixture", route => route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Offline queue version-3 fixture</title>",
    }));
    await page.goto("/__offline-queue-v3-upgrade-fixture");
    const apiRequests: string[] = [];
    page.on("request", request => {
      const pathname = new URL(request.url()).pathname;
      if (pathname.startsWith("/api/")) apiRequests.push(`${request.method()} ${pathname}`);
    });

    const upgraded = await page.evaluate(async ({ expectedPhoto, bytes }) => {
      const databaseName = "reel-counter-offline";
      await new Promise<void>((resolve, reject) => {
        const deletion = indexedDB.deleteDatabase(databaseName);
        deletion.onsuccess = () => resolve();
        deletion.onerror = () => reject(deletion.error);
        deletion.onblocked = () => reject(new Error("Version-3 queue fixture reset was blocked"));
      });

      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open(databaseName, 3);
        request.onupgradeneeded = () => {
          const db = request.result;
          db.createObjectStore("photo-queue", { keyPath: "id" });
          db.createObjectStore("entry-queue", { keyPath: "id" });
          db.createObjectStore("photo-upload-cooldowns", { keyPath: "ownerId" });
          request.transaction!.objectStore("photo-queue").put({
            id: expectedPhoto.id,
            registrationKey: expectedPhoto.registrationKey,
            sessionId: expectedPhoto.sessionId,
            userId: expectedPhoto.userId,
            blob: new Blob([bytes], { type: expectedPhoto.blobType }),
            originalFilename: expectedPhoto.originalFilename,
            uploadFilename: expectedPhoto.uploadFilename,
            width: expectedPhoto.width,
            height: expectedPhoto.height,
            photoQuality: expectedPhoto.photoQuality,
            aisle: expectedPhoto.aisle,
            section: expectedPhoto.section,
            notes: expectedPhoto.notes,
            isReceiving: expectedPhoto.isReceiving,
            isOnFloor: expectedPhoto.isOnFloor,
            createdAt: expectedPhoto.createdAt,
            uploadedObjectPath: expectedPhoto.uploadedObjectPath,
            isDetailShot: expectedPhoto.isDetailShot,
            parentPhotoId: expectedPhoto.parentPhotoId,
            linkedPinLabel: expectedPhoto.linkedPinLabel,
          });
        };
        request.onsuccess = () => {
          request.result.close();
          resolve();
        };
        request.onerror = () => reject(request.error);
      });

      // Importing the production module alone does not initialize IndexedDB;
      // this owner-scoped read exercises its actual version-4 openDB upgrade.
      const queueModuleUrl = "/src/lib/offlineQueue.ts";
      const queue = await import(/* @vite-ignore */ queueModuleUrl);
      const ownedPhotos = await queue.getQueuedPhotos(undefined, expectedPhoto.userId);
      const otherOwnerPhotos = await queue.getQueuedPhotos(undefined, "offline-upgrade-other-owner");
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(databaseName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const version = database.version;
      const stores = Array.from(database.objectStoreNames).sort();
      database.close();

      const photo = ownedPhotos[0];
      if (!photo) {
        return { photo: null, otherOwnerCount: otherOwnerPhotos.length, version, stores };
      }
      const blobSha256 = Array.from(new Uint8Array(await crypto.subtle.digest(
        "SHA-256",
        await photo.blob.arrayBuffer(),
      ))).map(byte => byte.toString(16).padStart(2, "0")).join("");
      return {
        photo: {
          id: photo.id,
          registrationKey: photo.registrationKey,
          sessionId: photo.sessionId,
          userId: photo.userId,
          originalFilename: photo.originalFilename,
          uploadFilename: photo.uploadFilename,
          width: photo.width,
          height: photo.height,
          photoQuality: photo.photoQuality,
          aisle: photo.aisle,
          section: photo.section,
          notes: photo.notes,
          isReceiving: photo.isReceiving,
          isOnFloor: photo.isOnFloor,
          createdAt: photo.createdAt,
          uploadedObjectPath: photo.uploadedObjectPath,
          isDetailShot: photo.isDetailShot,
          parentPhotoId: photo.parentPhotoId,
          linkedPinLabel: photo.linkedPinLabel,
          blobType: photo.blob.type,
          blobSize: photo.blob.size,
          blobSha256,
        },
        otherOwnerCount: otherOwnerPhotos.length,
        version,
        stores,
      };
    }, {
      expectedPhoto: expected,
      bytes: photoBytes,
    });

    expect(upgraded.version, "production queue initialization upgrades v3 to the current schema").toBe(4);
    expect(upgraded.stores).toEqual([
      "auto-section-counters",
      "entry-queue",
      "photo-queue",
      "photo-upload-cooldowns",
    ]);
    expect(queuedPhotoUpgradeSnapshotMatches(upgraded.photo, expected)).toBe(true);
    expect(upgraded.photo).toEqual(expected);
    expect(upgraded.otherOwnerCount, "the original owner remains attached to the queued photo").toBe(0);

    // Negative controls prove the same complete-snapshot comparison rejects
    // both lost photo bytes and lost registration metadata.
    expect(queuedPhotoUpgradeSnapshotMatches(null, expected)).toBe(false);
    expect(queuedPhotoUpgradeSnapshotMatches(
      { ...upgraded.photo!, blobSha256: "lost-blob-content" },
      expected,
    )).toBe(false);
    expect(queuedPhotoUpgradeSnapshotMatches(
      { ...upgraded.photo!, registrationKey: "" },
      expected,
    )).toBe(false);
    expect(apiRequests, "schema initialization does not upload or re-register the queued photo").toEqual([]);
  });

  test("reconciles both queue stores atomically and only recovers current-owner claims", async ({
    page,
  }) => {
    // This is a queue-module fixture, not an app-startup test. No incidental
    // React/auth queue consumer may create its schema or race its synthetic owner.
    await page.route("**/__offline-queue-fixture", route => route.fulfill({
      contentType: "text/html",
      body: "<!doctype html><title>Offline queue fixture</title>",
    }));
    await page.goto("/__offline-queue-fixture");
    const state = await page.evaluate(async () => {
      await new Promise<void>((resolve, reject) => {
        const deletion = indexedDB.deleteDatabase("reel-counter-offline");
        deletion.onsuccess = () => resolve();
        deletion.onerror = () => reject(deletion.error);
        deletion.onblocked = () => reject(new Error("Queue fixture database reset was blocked"));
      });
      const canonical = "canonical-account";
      const alias = "verified-previous-account";
      const foreign = "different-account";
      const moduleUrl = "/src/lib/offlineQueue.ts";
      const queue = await import(/* @vite-ignore */ moduleUrl);
      // Use the production schema initializer before opening the database.
      // This runs before seeding and cannot remove any fixture records.
      await queue.clearLegacyQueueItems();
      const request = indexedDB.open("reel-counter-offline");
      await new Promise<void>((resolve, reject) => {
        const seed = () => {
          const db = request.result;
          const tx = db.transaction(["photo-queue", "entry-queue"], "readwrite");
          tx.objectStore("photo-queue").put({
            id: "alias-photo",
            registrationKey: "alias-photo-key",
            sessionId: 1,
            userId: alias,
            blob: new Blob(["photo"]),
            aisle: "A",
            section: "1",
            notes: "",
            isReceiving: false,
            isOnFloor: false,
            createdAt: Date.now(),
            inFlight: true,
            claimedAt: "invalid",
          });
          tx.objectStore("photo-queue").put({
            id: "foreign-photo",
            registrationKey: "foreign-photo-key",
            sessionId: 1,
            userId: foreign,
            blob: new Blob(["foreign"]),
            aisle: "A",
            section: "1",
            notes: "",
            isReceiving: false,
            isOnFloor: false,
            createdAt: Date.now(),
            inFlight: true,
            claimedAt: "invalid",
          });
          tx.objectStore("photo-queue").put({
            id: "ownerless-photo",
            registrationKey: "ownerless-photo-key",
            sessionId: 1,
            blob: new Blob(["ownerless"]),
            aisle: "A",
            section: "1",
            notes: "",
            isReceiving: false,
            isOnFloor: false,
            createdAt: Date.now(),
          });
          tx.objectStore("entry-queue").put({
            id: "alias-entry",
            sessionId: 1,
            userId: alias,
            data: {},
            createdAt: Date.now(),
            inFlight: true,
            claimedAt: Date.now() + 10_000,
          });
          tx.objectStore("entry-queue").put({
            id: "foreign-entry",
            sessionId: 1,
            userId: foreign,
            data: {},
            createdAt: Date.now(),
            inFlight: true,
            claimedAt: Number.NaN,
          });
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error ?? new Error("Queue fixture seed transaction aborted"));
        };
        request.onsuccess = () => {
          try { seed(); }
          catch (error) {
            request.result.close();
            reject(error);
          }
        };
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error("Queue fixture database open was blocked"));
      });

      const reconciliation = await queue.initializeOfflineQueueIdentity(canonical, [alias]);
      await queue.clearStaleInFlight(canonical);

      const db = request.result;
      const readStore = (name: string) => new Promise<any[]>((resolve, reject) => {
        const tx = db.transaction(name, "readonly");
        const getAll = tx.objectStore(name).getAll();
        getAll.onsuccess = () => resolve(getAll.result);
        getAll.onerror = () => reject(getAll.error);
      });
      const [photos, entries] = await Promise.all([
        readStore("photo-queue"),
        readStore("entry-queue"),
      ]);
      db.close();
      return {
        reconciliation,
        photos: photos.map(({ id, userId, inFlight, claimedAt }) => ({
          id, userId: userId ?? null, inFlight: inFlight ?? false, claimedAt,
        })).sort((a, b) => a.id.localeCompare(b.id)),
        entries: entries.map(({ id, userId, inFlight, claimedAt }) => ({
          id, userId: userId ?? null, inFlight: inFlight ?? false, claimedAt,
        })).sort((a, b) => a.id.localeCompare(b.id)),
      };
    });

    expect(state.reconciliation).toEqual({
      reassignedPhotos: 1,
      reassignedEntries: 1,
      ownerlessPhotos: 1,
      ownerlessEntries: 0,
    });
    expect(state.photos).toEqual([
      expect.objectContaining({
        id: "alias-photo",
        userId: "canonical-account",
        inFlight: false,
      }),
      expect.objectContaining({
        id: "foreign-photo",
        userId: "different-account",
        inFlight: true,
        claimedAt: "invalid",
      }),
      expect.objectContaining({
        id: "ownerless-photo",
        userId: null,
        inFlight: false,
      }),
    ]);
    expect(state.entries).toEqual([
      expect.objectContaining({
        id: "alias-entry",
        userId: "canonical-account",
        inFlight: true,
      }),
      expect.objectContaining({
        id: "foreign-entry",
        userId: "different-account",
        inFlight: true,
      }),
    ]);
  });

  test("reconciles a verified previous owner before recovery without adopting unrelated photos", async ({
    page,
    context,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Production Backlog ${Date.now()}`);
    cleanupIds.push(session.id);
    const authResponse = await request.get("/api/auth/user");
    expect(authResponse.ok()).toBe(true);
    const authenticatedUser = await authResponse.json() as {
      id: string;
      identityAliases?: string[];
    };
    const previousOwner = authenticatedUser.identityAliases?.[0];
    expect(previousOwner, "authenticated response must provide a server-verified prior identity")
      .toEqual(expect.any(String));

    const queuedImage = await sharp({
      create: {
        width: 2,
        height: 2,
        channels: 3,
        background: { r: 90, g: 120, b: 180 },
      },
    }).png().toBuffer();
    const restoredUploadResponse = await request.post("/api/uploads/direct", {
      multipart: {
        file: { name: "restored-queue.png", mimeType: "image/png", buffer: queuedImage },
      },
    });
    expect(restoredUploadResponse.ok(), await restoredUploadResponse.text()).toBe(true);
    const restoredUpload = await restoredUploadResponse.json() as { objectPath: string };
    const futureUploadResponse = await request.post("/api/uploads/direct", {
      multipart: {
        file: { name: "future-queue.png", mimeType: "image/png", buffer: queuedImage },
      },
    });
    expect(futureUploadResponse.ok(), await futureUploadResponse.text()).toBe(true);
    const futureUpload = await futureUploadResponse.json() as { objectPath: string };

    await page.goto("/");
    await context.setOffline(true);
    const restoredId = `restored-${Date.now()}`;
    const futureClaimId = `future-claim-${Date.now()}`;
    const ownerlessId = `ownerless-${Date.now()}`;
    const foreignId = `foreign-${Date.now()}`;
    const registrationKey = `registration-${Date.now()}`;
    const uploadedObjectPath = restoredUpload.objectPath;
    const futureUploadedObjectPath = futureUpload.objectPath;
    await seedQueuedPhoto(page, {
      id: restoredId,
      sessionId: session.id,
      owner: previousOwner!,
      registrationKey,
      uploadedObjectPath,
      inFlight: true,
      claimedAt: "malformed-production-claim",
    });
    await seedQueuedPhoto(page, {
      id: futureClaimId,
      sessionId: session.id,
      owner: previousOwner!,
      registrationKey: `${registrationKey}-future`,
      uploadedObjectPath: futureUploadedObjectPath,
      inFlight: true,
      claimedAt: Date.now() + 10 * 60 * 1000,
    });
    await seedQueuedPhoto(page, {
      id: ownerlessId,
      sessionId: session.id,
      owner: null,
      registrationKey: `ownerless-registration-${Date.now()}`,
    });
    await seedQueuedPhoto(page, {
      id: foreignId,
      sessionId: session.id,
      owner: "different-account",
      registrationKey: `foreign-registration-${Date.now()}`,
    });

    let uploadAttempts = 0;
    let registrationAttempts = 0;
    const registrationPayloads: Array<Record<string, unknown>> = [];
    context.on("request", outgoing => {
      if (outgoing.method() === "POST" && outgoing.url().endsWith("/api/uploads/direct")) {
        uploadAttempts++;
      }
      if (
        outgoing.method() === "POST"
        && outgoing.url().endsWith(`/api/sessions/${session.id}/photos`)
      ) {
        registrationAttempts++;
        registrationPayloads.push(outgoing.postDataJSON());
      }
    });

    await context.setOffline(false);
    await page.reload();
    await page.goto(`/session/${session.id}`);
    await enterMobileFlow(page);

    await expect.poll(() => queuedPhotoOwners(page), { timeout: 20_000 }).toEqual([
      { id: foreignId, userId: "different-account" },
      { id: ownerlessId, userId: null },
    ]);
    expect(registrationAttempts).toBeGreaterThanOrEqual(2);
    expect(uploadAttempts).toBe(0);
    expect(registrationPayloads).toEqual(expect.arrayContaining([
      expect.objectContaining({
        registrationKey,
        objectStorageKey: uploadedObjectPath,
      }),
      expect.objectContaining({
        registrationKey: `${registrationKey}-future`,
        objectStorageKey: futureUploadedObjectPath,
      }),
    ]));
    expect(new Set(registrationPayloads.map(payload => payload.registrationKey))).toEqual(
      new Set([registrationKey, `${registrationKey}-future`]),
    );

    const photosResponse = await request.get(`/api/sessions/${session.id}/photos`);
    expect(photosResponse.ok()).toBe(true);
    expect(await photosResponse.json()).toHaveLength(2);
  });

  test("converts, uploads, registers once, and clears the durable queue", async ({
    page,
    context,
    request,
    cleanupIds,
  }, testInfo) => {
    const session = await createSessionViaApi(request, `Mobile Photo ${Date.now()}`);
    cleanupIds.push(session.id);
    const originalSettingsResponse = await request.get("/api/settings");
    expect(
      originalSettingsResponse.ok(),
      `settings snapshot failed: ${originalSettingsResponse.status()} ${await originalSettingsResponse.text()}`,
    ).toBe(true);
    const originalSettings = await originalSettingsResponse.json() as {
      photoQuality: number;
      useReceivingQuality: boolean;
      receivingPhotoQuality: number;
      useOnFloorQuality: boolean;
      onFloorPhotoQuality: number;
    };
    const uploadEvidence = observeUploadAttempts(context, "restored-queue", testInfo);
    const trace = await traceMobileUploads(context, session.id, "restored-owner");

    try {
      const settingsResponse = await request.patch("/api/settings", {
        data: {
          photoQuality: 65,
          useReceivingQuality: true,
          receivingPhotoQuality: 30,
          useOnFloorQuality: true,
          onFloorPhotoQuality: 30,
        },
      });
      expect(
        settingsResponse.ok(),
        `settings update failed: ${settingsResponse.status()} ${await settingsResponse.text()}`,
      ).toBe(true);

    await page.addInitScript(() => {
      (window as any).__mobileJpegQualities = [];
      const original = OffscreenCanvas.prototype.convertToBlob;
      OffscreenCanvas.prototype.convertToBlob = function(options?: ImageEncodeOptions) {
        (window as any).__mobileJpegQualities.push(options?.quality);
        return original.call(this, options);
      };
    });

    let uploadAttempts = 0;
    const uploadStatuses: number[] = [];
    let registrationAttempts = 0;
    let successfulUploads = 0;
    let successfulRegistrations = 0;
    const registrationPayloads: any[] = [];
    context.on("request", (outgoing) => {
      if (outgoing.method() === "POST" && outgoing.url().endsWith("/api/uploads/direct")) {
        uploadAttempts++;
      }
      if (
        outgoing.method() === "POST"
        && outgoing.url().endsWith(`/api/sessions/${session.id}/photos`)
      ) {
        registrationAttempts++;
        registrationPayloads.push(outgoing.postDataJSON());
      }
    });
    // The foreground and background consumers can claim different restored
    // photos concurrently. A busy response may therefore precede a valid retry.
    // The per-capture trace below rejects repeats without that actual outcome.
    context.on("response", response => {
      if (response.request().method() !== "POST") return;
      if (response.url().endsWith("/api/uploads/direct")) {
        uploadStatuses.push(response.status());
        if (response.ok()) successfulUploads++;
      }
      if (response.url().endsWith(`/api/sessions/${session.id}/photos`) && response.ok()) {
        successfulRegistrations++;
      }
    });

    await page.goto(`/session/${session.id}`);
    await enterMobileFlow(page);
    await page.locator('[data-testid="checkbox-receiving"]').click();
    await page.locator('[data-testid="checkbox-on-floor"]').click();

    const png = await sharp({
      create: {
        width: 37,
        height: 23,
        channels: 3,
        background: { r: 32, g: 128, b: 224 },
      },
    }).png().toBuffer();
    const jpeg = await sharp({
      create: {
        width: 19,
        height: 31,
        channels: 3,
        background: { r: 224, g: 96, b: 48 },
      },
    }).jpeg({ quality: 90 }).toBuffer();
    await context.setOffline(true);
    await page.locator('[data-testid="input-mobile-file"]').setInputFiles([
      {
        name: "mobile-source.png",
        mimeType: "image/png",
        buffer: png,
      },
      {
        name: "mobile-source.jpg",
        mimeType: "image/jpeg",
        buffer: jpeg,
      },
    ]);
    await expect.poll(() => queuedPhotoCount(page)).toBe(2);
    expect(await queuedUploadFilenames(page)).toEqual(["mobile-source.jpg", "mobile-source.jpg"]);
    expect(uploadAttempts).toBe(0);
    expect(registrationAttempts).toBe(0);
    const encodedQualities = await page.evaluate(() => (window as any).__mobileJpegQualities);
    const queuedBeforeReplacement = await queuedPhotoSnapshot(page);
    expect(queuedBeforeReplacement).toHaveLength(2);
    expect(await queuedPhotoSections(page)).toEqual(["001", "002"]);
    expect(queuedBeforeReplacement.map(item => item.notes)).toEqual([
      "This reel is on the floor in front of aisle Receiving, section ##.",
      "This reel is on the floor in front of aisle Receiving, section ##.",
    ]);
    expect(queuedBeforeReplacement.every(item => item.isOnFloor)).toBe(true);
    expect(queuedBeforeReplacement.map(item => item.blobType)).toEqual(["image/jpeg", "image/jpeg"]);
    expect(queuedBeforeReplacement.every(item => item.blobSize > 0 && item.blobSha256.length === 64)).toBe(true);
    const originalRegistrationKeys = queuedBeforeReplacement.map(item => item.registrationKey).sort();
    // Simulate an upload-owning page disappearing while its claims are still
    // fresh. The replacement page must retry after expiry without another reload.
    await ageQueuedPhotoClaims(page, 0);
    const restoredCaptures = await trace.snapshot(page);
    expect(restoredCaptures).toHaveLength(2);
    expect(restoredCaptures.every(item => item.inFlight && item.claimedAt)).toBe(true);
    await page.close();
    await context.setOffline(false);
    const restoredPage = await context.newPage();
    await restoredPage.goto(`/session/${session.id}`);
    await enterMobileFlow(restoredPage);

    expect(await queuedPhotoSnapshot(restoredPage)).toEqual(queuedBeforeReplacement);
    const freshClaims = await restoredPage.evaluate(async () => {
      const modulePath = "/src/lib/offlineQueue.ts";
      const queue = await import(/* @vite-ignore */ modulePath) as typeof import("../client/src/lib/offlineQueue");
      const before = await queue.getQueuedPhotos();
      await queue.clearStaleInFlight(before[0].userId!);
      const after = await queue.getQueuedPhotos();
      return {
        before: before.map(item => ({ id: item.id, inFlight: item.inFlight, claimedAt: item.claimedAt })),
        after: after.map(item => ({ id: item.id, inFlight: item.inFlight, claimedAt: item.claimedAt })),
      };
    });
    expect(freshClaims.before).toHaveLength(2);
    expect(freshClaims.before.every(item => item.inFlight === true)).toBe(true);
    expect(freshClaims.after).toEqual(freshClaims.before);
    expect(uploadAttempts).toBe(0);
    // Expire only these synthetic claims; the real periodic recovery and both
    // consumers must converge without sleeping or another page replacement.
    await ageQueuedPhotoClaims(restoredPage, 121_000);
    await expect.poll(() => successfulUploads, { timeout: 30_000 }).toBe(2);
    await expect.poll(() => successfulRegistrations, { timeout: 30_000 }).toBe(2);
    await expect.poll(() => queuedPhotoCount(restoredPage), { timeout: 20_000 }).toBe(0);
    await expect(restoredPage.locator('[data-testid="upload-queue-status"]')).toBeHidden();
    await restoredPage.locator('[data-testid="button-toggle-mobile"]').click();
    await expect(restoredPage.locator('[data-testid="photo-strip"]')).toBeVisible();
    await expect(restoredPage.locator('[data-testid^="strip-card-"]')).toHaveCount(2);

    const photosResponse = await request.get(`/api/sessions/${session.id}/photos`);
    expect(photosResponse.ok()).toBe(true);
    const photos = await photosResponse.json();
    expect(photos).toHaveLength(2);
    expect(new Set(photos.map((photo: any) => photo.id)).size).toBe(2);
    expect(new Set(photos.map((photo: any) => photo.objectStorageKey)).size).toBe(2);
    expect(photos).toEqual(expect.arrayContaining([
      expect.objectContaining({
        mimeType: "image/jpeg",
        width: 37,
        height: 23,
        aisle: "Receiving",
        isDetailShot: false,
      }),
      expect.objectContaining({
        mimeType: "image/jpeg",
        width: 19,
        height: 31,
        aisle: "Receiving",
        isDetailShot: false,
      }),
    ]));
    expect(encodedQualities).toEqual([0.65, 0.65]);
    expect(uploadStatuses.length).toBe(uploadAttempts);
    expect(
      uploadStatuses.filter(status => status !== 200),
      "every extra upload attempt was a busy reply that was waited out",
    ).toEqual(uploadStatuses.filter(status => status === 503 || status === 429));
    expect(registrationAttempts).toBe(2);
    expect(successfulUploads, JSON.stringify({ uploadAttempts, uploadStatuses })).toBe(2);
    expect(successfulRegistrations).toBe(2);
    expect(new Set(registrationPayloads.map(payload => payload.registrationKey)).size).toBe(2);
    expect(registrationPayloads.map(payload => payload.registrationKey).sort()).toEqual(originalRegistrationKeys);
    expect(uploadEvidence.records).toHaveLength(uploadAttempts);
    expect(uploadEvidence.registrations).toHaveLength(2);
    expect(uploadEvidence.registrations.every(record => record.status === 200 && record.outcome === "successful")).toBe(true);
    expect(uploadEvidence.records.every(record =>
      record.outcome === "successful" && record.status === 200
      || record.outcome === "rejected" && (record.status === 503 || record.status === 429),
    )).toBe(true);
    expect(uploadEvidence.records.filter(record => record.outcome === "successful")
      .map(record => record.fileSha256).sort())
      .toEqual(queuedBeforeReplacement.map(item => item.blobSha256).sort());
    for (const queued of queuedBeforeReplacement) {
      const attempts = uploadEvidence.records.filter(record => record.fileSha256 === queued.blobSha256);
      expect(attempts.length).toBeGreaterThanOrEqual(1);
      expect(attempts.every(record => record.fileBytes === queued.blobSize)).toBe(true);
      for (let index = 1; index < attempts.length; index++) {
        expect(attempts[index - 1].outcome).toBe("rejected");
        expect(attempts[index].startedMs - attempts[index - 1].respondedMs!).toBeGreaterThanOrEqual(500);
      }
    }
    expect(registrationPayloads).toEqual(expect.arrayContaining([
      expect.objectContaining({ originalFilename: "mobile-source.png", width: 37, height: 23, registrationKey: expect.any(String) }),
      expect.objectContaining({ originalFilename: "mobile-source.jpg", width: 19, height: 31, registrationKey: expect.any(String) }),
    ]));
    await trace.assertComplete(restoredCaptures, [restoredPage]);
    expect(new Set(photos.map((photo: any) => photo.registrationKey)))
      .toEqual(new Set(restoredCaptures.map(item => item.registrationKey)));
    } finally {
      uploadEvidence.finish();
      await trace.attach(testInfo);
      trace.dispose();
      const restoreResponse = await request.patch("/api/settings", {
        data: {
          photoQuality: originalSettings.photoQuality,
          useReceivingQuality: originalSettings.useReceivingQuality,
          receivingPhotoQuality: originalSettings.receivingPhotoQuality,
          useOnFloorQuality: originalSettings.useOnFloorQuality,
          onFloorPhotoQuality: originalSettings.onFloorPhotoQuality,
        },
      });
      expect(
        restoreResponse.ok(),
        `settings restore failed: ${restoreResponse.status()} ${await restoreResponse.text()}`,
      ).toBe(true);
    }
  });

  test("two live same-account tabs respect an active photo claim", async ({
    page,
    context,
    request,
    cleanupIds,
  }, testInfo) => {
    const session = await createSessionViaApi(request, `Shared photo claim ${Date.now()}`);
    cleanupIds.push(session.id);
    const trace = await traceMobileUploads(context, session.id, "same-account-tabs");
    let releaseUpload!: () => void;
    const uploadBarrier = new Promise<void>(resolve => { releaseUpload = resolve; });
    const uploadPages: import("@playwright/test").Page[] = [];
    const registrationPages: import("@playwright/test").Page[] = [];
    const onRequest = (outgoing: import("@playwright/test").Request) => {
      if (outgoing.method() !== "POST") return;
      const path = new URL(outgoing.url()).pathname;
      if (path === `/api/sessions/${session.id}/photos`) {
        registrationPages.push(outgoing.frame().page());
      }
    };
    context.on("request", onRequest);
    await context.route("**/api/uploads/direct", async route => {
      uploadPages.push(route.request().frame().page());
      // Hold only the owner's request. A competing request must remain visible
      // to the assertions, not be serialized away by the test harness.
      if (uploadPages.length === 1) await uploadBarrier;
      await route.continue();
    });

    try {
      await page.goto(`/session/${session.id}`);
      await enterMobileFlow(page);
      await page.getByTestId("input-mobile-aisle").fill("A");
      const jpeg = await sharp({
        create: {
          width: 19,
          height: 17,
          channels: 3,
          background: { r: 120, g: 80, b: 200 },
        },
      }).jpeg().toBuffer();
      await context.setOffline(true);
      await page.getByTestId("input-mobile-file").setInputFiles({
        name: "shared-tab-capture.jpg",
        mimeType: "image/jpeg",
        buffer: jpeg,
      });
      await expect.poll(() => queuedPhotoCount(page)).toBe(1);
      const queued = await queuedPhotoSnapshot(page);
      expect(queued).toHaveLength(1);
      expect(queued[0].registrationKey).toEqual(expect.any(String));

      await context.setOffline(false);
      await expect.poll(() => uploadPages.length).toBe(1);
      expect(uploadPages[0]).toBe(page);
      const captures = await trace.snapshot(page);
      expect(captures).toHaveLength(1);
      expect(captures[0]).toMatchObject({
        id: queued[0].id,
        registrationKey: queued[0].registrationKey,
        inFlight: true,
        claimedAt: expect.any(Number),
      });

      // Keep the claim-owning page alive. Both pages share the authenticated
      // context and IndexedDB, unlike the closed-page recovery fixture.
      const otherPage = await context.newPage();
      await otherPage.goto(`/session/${session.id}`);
      await enterMobileFlow(otherPage);
      expect(await queuedPhotoSnapshot(otherPage)).toEqual(queued);
      const recovery = await otherPage.evaluate(async ({ id, owner }) => {
        const modulePath = "/src/lib/offlineQueue.ts";
        const queue = await import(/* @vite-ignore */ modulePath) as typeof import("../client/src/lib/offlineQueue");
        const before = (await queue.getQueuedPhotos()).find(item => item.id === id)!;
        // Await real recovery and the atomic competing claim transaction.
        // These completed operations, not a quiet interval, establish ordering.
        await queue.clearStaleInFlight(owner);
        const claimed = await queue.claimPhotoInFlight(id, owner);
        const after = (await queue.getQueuedPhotos()).find(item => item.id === id)!;
        return {
          claimed,
          before: { id: before.id, userId: before.userId, inFlight: before.inFlight, claimedAt: before.claimedAt },
          after: { id: after.id, userId: after.userId, inFlight: after.inFlight, claimedAt: after.claimedAt },
          fresh: typeof after.claimedAt === "number"
            && Date.now() - after.claimedAt < queue.CLAIM_STALENESS_MS,
        };
      }, { id: queued[0].id, owner: queued[0].userId! });
      expect(recovery.claimed).toBe(false);
      expect(recovery.fresh).toBe(true);
      expect(recovery.after).toEqual(recovery.before);
      expect(recovery.after).toMatchObject({
        id: captures[0].id,
        userId: queued[0].userId,
        inFlight: true,
        claimedAt: captures[0].claimedAt,
      });
      expect(page.isClosed()).toBe(false);
      expect(uploadPages).toEqual([page]);
      expect(registrationPages).toHaveLength(0);
      expect(trace.registrations).toHaveLength(0);

      releaseUpload();
      await trace.assertComplete(captures, [page, otherPage]);
      expect(uploadPages).toEqual([page]);
      expect(registrationPages).toEqual([page]);
      expect(trace.uploads).toHaveLength(1);
      expect(trace.uploads[0].status).toBe(200);
      expect(trace.registrations).toHaveLength(1);
      expect(trace.registrations[0].registrationKey).toBe(queued[0].registrationKey);
      const photosResponse = await request.get(`/api/sessions/${session.id}/photos`);
      expect(photosResponse.ok()).toBe(true);
      const photos = await photosResponse.json() as Array<{ id: number; objectStorageKey: string }>;
      expect(photos).toHaveLength(1);
      expect(photos[0]).toMatchObject({
        id: trace.registrations[0].photoId,
        objectStorageKey: trace.uploads[0].objectPath,
      });
      expect(await queuedPhotoCount(page)).toBe(0);
      expect(await queuedPhotoCount(otherPage)).toBe(0);
    } finally {
      releaseUpload();
      await context.setOffline(false);
      context.off("request", onRequest);
      await trace.attach(testInfo);
      trace.dispose();
    }
  });

  test("keeps two captures from live same-account tabs distinct through registration", async ({
    page,
    context,
    request,
    cleanupIds,
  }, testInfo) => {
    test.setTimeout(120_000);
    const session = await createSessionViaApi(request, `Shared capture tabs ${Date.now()}`);
    cleanupIds.push(session.id);
    const trace = await traceMobileUploads(context, session.id, "shared-owner-captures");
    // Both real image preparations must reach this barrier before either can
    // enqueue. No queue records, claims or upload outcomes are manufactured.
    await context.addInitScript(() => {
      let release!: () => void;
      const barrier = new Promise<void>(resolve => { release = resolve; });
      const state = { ready: 0, release };
      Object.assign(window, { __sharedCaptureBarrier: state });
      const convert = OffscreenCanvas.prototype.convertToBlob;
      OffscreenCanvas.prototype.convertToBlob = async function(options?: ImageEncodeOptions) {
        const blob = await convert.call(this, options);
        state.ready++;
        await barrier;
        return blob;
      };
    });
    let releaseDrain!: () => void;
    const drainBarrier = new Promise<void>(resolve => { releaseDrain = resolve; });
    const uploadPages: import("@playwright/test").Page[] = [];
    const registrationPayloads: Array<Record<string, unknown>> = [];
    const onRequest = (outgoing: import("@playwright/test").Request) => {
      if (outgoing.method() === "POST"
        && new URL(outgoing.url()).pathname === `/api/sessions/${session.id}/photos`) {
        registrationPayloads.push(outgoing.postDataJSON());
      }
    };
    const holdUploads = async (route: import("@playwright/test").Route) => {
      uploadPages.push(route.request().frame().page());
      // One shared release, not per-request serialization: duplicate or
      // competing attempts remain visible to the trace assertions.
      await drainBarrier;
      await route.continue();
    };
    context.on("request", onRequest);
    await context.route("**/api/uploads/direct", holdUploads);
    const otherPage = await context.newPage();
    const pages = [page, otherPage];
    const locations = [
      { aisle: "B", section: "007", notes: "First tab: north rack" },
      { aisle: "C", section: "019", notes: "Second tab: south rack" },
    ];
    const files = await Promise.all([
      { width: 37, height: 23, background: { r: 32, g: 128, b: 224 } },
      { width: 19, height: 31, background: { r: 224, g: 96, b: 48 } },
    ].map(async (image, index) => ({
      name: `shared-tab-${index + 1}.png`,
      mimeType: "image/png",
      buffer: await sharp({ create: { ...image, channels: 3 } }).png().toBuffer(),
    })));
    try {
      await Promise.all(pages.map(async (tab, index) => {
        await tab.goto(`/session/${session.id}`);
        await enterMobileFlow(tab);
        await tab.getByTestId("input-mobile-aisle").fill(locations[index].aisle);
        await tab.getByTestId("input-mobile-section").fill(locations[index].section);
        await tab.getByTestId("input-mobile-capture-notes").fill(locations[index].notes);
      }));
      expect(await trace.snapshot(page)).toEqual([]);
      expect(await trace.snapshot(otherPage)).toEqual([]);
      await context.setOffline(true);
      await Promise.all(pages.map((tab, index) =>
        tab.getByTestId("input-mobile-file").setInputFiles(files[index])));
      await Promise.all(pages.map(tab => tab.waitForFunction(() =>
        (window as typeof window & { __sharedCaptureBarrier: { ready: number } })
          .__sharedCaptureBarrier.ready === 1)));
      expect(await queuedPhotoCount(page)).toBe(0);
      await Promise.all(pages.map(tab => tab.evaluate(() =>
        (window as typeof window & { __sharedCaptureBarrier: { release: () => void } })
          .__sharedCaptureBarrier.release())));
      // This is the committed-enqueue barrier. Both tabs read the same owner
      // store and must see both captures before the network can drain anything.
      await Promise.all(pages.map(tab => expect.poll(() => queuedPhotoCount(tab)).toBe(2)));
      const captures = await trace.snapshot(page);
      expect(await trace.snapshot(otherPage)).toEqual(captures);
      expect(new Set(captures.map(item => item.id)).size).toBe(2);
      expect(new Set(captures.map(item => item.registrationKey)).size).toBe(2);
      expect(new Set(captures.map(item => item.digest)).size).toBe(2);
      const queued = await queuedPhotoSnapshot(page);
      for (const [index, file] of files.entries()) {
        expect(queued.filter(item => item.originalFilename === file.name)).toEqual([
          expect.objectContaining(locations[index]),
        ]);
      }
      expect(trace.uploads).toHaveLength(0);
      expect(trace.registrations).toHaveLength(0);

      await context.setOffline(false);
      await expect.poll(() => uploadPages.length).toBeGreaterThan(0);
      expect(pages.every(tab => !tab.isClosed())).toBe(true);
      expect(uploadPages.every(tab => pages.includes(tab))).toBe(true);
      await Promise.all(pages.map(tab => expect.poll(() => queuedPhotoCount(tab)).toBe(2)));
      expect(registrationPayloads).toHaveLength(0);
      releaseDrain();
      await Promise.all(pages.map(tab =>
        expect.poll(() => queuedPhotoCount(tab), { timeout: 90_000 }).toBe(0)));
      await trace.assertComplete(captures, pages);
      const response = await request.get(`/api/sessions/${session.id}/photos`);
      expect(response.ok()).toBe(true);
      const photos = await response.json() as Array<{
        id: number; registrationKey: string; objectStorageKey: string;
      }>;
      expect(photos).toHaveLength(2);
      expect(new Set(photos.map(photo => photo.id)).size).toBe(2);
      expect(new Set(photos.map(photo => photo.registrationKey)))
        .toEqual(new Set(captures.map(capture => capture.registrationKey)));
      expect(registrationPayloads).toHaveLength(2);
      for (const [index, file] of files.entries()) {
        const capture = captures.find(item => item.originalFilename === file.name)!;
        expect(capture).toBeDefined();
        const registration = trace.registrations.find(item =>
          item.registrationKey === capture.registrationKey)!;
        expect(registrationPayloads.filter(item => item.registrationKey === capture.registrationKey))
          .toEqual([expect.objectContaining({
            ...locations[index], originalFilename: file.name,
            objectStorageKey: registration.objectStorageKey,
          })]);
        expect(photos.filter(photo => photo.registrationKey === capture.registrationKey))
          .toEqual([expect.objectContaining({
            ...locations[index], id: registration.photoId,
            objectStorageKey: registration.objectStorageKey,
            width: index === 0 ? 37 : 19, height: index === 0 ? 23 : 31,
          })]);
        const image = await request.get(registration.objectStorageKey);
        expect(image.ok()).toBe(true);
        expect(createHash("sha256").update(await image.body()).digest("hex")).toBe(capture.digest);
      }
      for (const tab of pages) {
        expect(await queuedPhotoCount(tab)).toBe(0);
        await expect(tab.getByTestId("upload-queue-status")).toBeHidden();
      }
    } finally {
      releaseDrain();
      await context.setOffline(false);
      context.off("request", onRequest);
      await context.unroute("**/api/uploads/direct", holdUploads);
      await trace.attach(testInfo);
      trace.dispose();
    }
  });

  test("two live same-account tabs respect a persisted-upload registration claim", async ({
    page,
    context,
    request,
    cleanupIds,
  }, testInfo) => {
    const session = await createSessionViaApi(request, `Shared registration claim ${Date.now()}`);
    cleanupIds.push(session.id);
    const trace = await traceMobileUploads(context, session.id, "same-account-registration-tabs");
    let releaseRegistration!: () => void;
    const registrationBarrier = new Promise<void>(resolve => { releaseRegistration = resolve; });
    const uploadPages: import("@playwright/test").Page[] = [];
    const registrationPages: import("@playwright/test").Page[] = [];
    const onRequest = (outgoing: import("@playwright/test").Request) => {
      if (outgoing.method() !== "POST") return;
      if (new URL(outgoing.url()).pathname === "/api/uploads/direct") {
        uploadPages.push(outgoing.frame().page());
      }
    };
    context.on("request", onRequest);
    await context.route(`**/api/sessions/${session.id}/photos`, async route => {
      if (route.request().method() === "POST") {
        registrationPages.push(route.request().frame().page());
        // Block only the first registration, never a competing submission.
        // Continue to the real endpoint after release; no fake success response.
        if (registrationPages.length === 1) await registrationBarrier;
      }
      await route.continue();
    });

    try {
      await page.goto(`/session/${session.id}`);
      await enterMobileFlow(page);
      await page.getByTestId("input-mobile-aisle").fill("A");
      const jpeg = await sharp({
        create: {
          width: 19, height: 17, channels: 3,
          background: { r: 120, g: 80, b: 200 },
        },
      }).jpeg().toBuffer();
      await context.setOffline(true);
      await page.getByTestId("input-mobile-file").setInputFiles({
        name: "shared-registration-capture.jpg",
        mimeType: "image/jpeg",
        buffer: jpeg,
      });
      await expect.poll(() => queuedPhotoCount(page)).toBe(1);
      const queued = await queuedPhotoSnapshot(page);
      expect(queued).toHaveLength(1);
      expect(queued[0].registrationKey).toEqual(expect.any(String));

      await context.setOffline(false);
      await expect.poll(() => registrationPages.length).toBe(1);
      const captures = await trace.snapshot(page);
      expect(captures).toHaveLength(1);
      expect(captures[0]).toMatchObject({
        id: queued[0].id,
        registrationKey: queued[0].registrationKey,
        inFlight: true,
        claimedAt: expect.any(Number),
      });
      await expect.poll(() => trace.uploads[0]?.objectPath).toEqual(expect.any(String));
      const objectPath = trace.uploads[0].objectPath!;
      expect(await queuedUploadedObjectPaths(page)).toEqual([objectPath]);
      const beforeRelease = await request.get(`/api/sessions/${session.id}/photos`);
      expect(beforeRelease.ok()).toBe(true);
      expect(await beforeRelease.json()).toEqual([]);

      // The owner stays live while a second authenticated consumer completes
      // actual recovery and an atomic competing claim in the shared IndexedDB.
      const otherPage = await context.newPage();
      await otherPage.goto(`/session/${session.id}`);
      await enterMobileFlow(otherPage);
      const recovery = await otherPage.evaluate(async ({ id, owner }) => {
        const modulePath = "/src/lib/offlineQueue.ts";
        const queue = await import(/* @vite-ignore */ modulePath) as typeof import("../client/src/lib/offlineQueue");
        const snapshot = async () => {
          const item = (await queue.getQueuedPhotos()).find(item => item.id === id)!;
          return {
            id: item.id, userId: item.userId, registrationKey: item.registrationKey,
            uploadedObjectPath: item.uploadedObjectPath,
            inFlight: item.inFlight, claimedAt: item.claimedAt,
          };
        };
        const before = await snapshot();
        await queue.clearStaleInFlight(owner);
        const claimed = await queue.claimPhotoInFlight(id, owner);
        const after = await snapshot();
        return {
          before, after, claimed,
          fresh: typeof after.claimedAt === "number"
            && Date.now() - after.claimedAt < queue.CLAIM_STALENESS_MS,
        };
      }, { id: queued[0].id, owner: queued[0].userId! });
      expect(recovery.claimed).toBe(false);
      expect(recovery.fresh).toBe(true);
      expect(recovery.after).toEqual(recovery.before);
      expect(recovery.after).toEqual({
        id: queued[0].id, userId: queued[0].userId,
        registrationKey: queued[0].registrationKey,
        uploadedObjectPath: objectPath,
        inFlight: true, claimedAt: captures[0].claimedAt,
      });
      expect(page.isClosed()).toBe(false);
      expect(uploadPages).toEqual([page]);
      expect(registrationPages).toEqual([page]);
      expect(trace.uploads).toHaveLength(1);
      expect(trace.registrations).toHaveLength(1);
      expect(trace.registrations[0].status).toBeUndefined();

      releaseRegistration();
      await trace.assertComplete(captures, [page, otherPage]);
      expect(uploadPages).toEqual([page]);
      expect(registrationPages).toEqual([page]);
      expect(trace.uploads).toHaveLength(1);
      expect(trace.registrations).toHaveLength(1);
      const photosResponse = await request.get(`/api/sessions/${session.id}/photos`);
      expect(photosResponse.ok()).toBe(true);
      const photos = await photosResponse.json();
      expect(photos).toHaveLength(1);
      expect(photos[0]).toMatchObject({
        id: trace.registrations[0].photoId,
        registrationKey: queued[0].registrationKey,
        objectStorageKey: objectPath,
      });
      expect(await queuedPhotoCount(page)).toBe(0);
      expect(await queuedPhotoCount(otherPage)).toBe(0);
    } finally {
      releaseRegistration();
      await context.setOffline(false);
      context.off("request", onRequest);
      await trace.attach(testInfo);
      trace.dispose();
    }
  });

  test("keeps two deliberate identical offline captures separate through registration", async ({
    page,
    context,
    request,
    cleanupIds,
  }, testInfo) => {
    test.setTimeout(120_000);
    const session = await createSessionViaApi(request, `Identical Captures ${Date.now()}`);
    cleanupIds.push(session.id);
    const trace = await traceMobileUploads(context, session.id, "identical-captures");
    try {
      await page.goto(`/session/${session.id}`);
      await enterMobileFlow(page);
      await page.getByTestId("input-mobile-aisle").fill("A");
      expect(await trace.snapshot(page)).toEqual([]);
      const buffer = await sharp({
        create: {
          width: 37, height: 23, channels: 3,
          background: { r: 32, g: 128, b: 224 },
        },
      }).png().toBuffer();
      const file = { name: "identical-capture.png", mimeType: "image/png", buffer };

      await context.setOffline(true);
      const input = page.locator('[data-testid="input-mobile-file"]');
      await input.setInputFiles(file);
      await expect.poll(() => queuedPhotoCount(page)).toBe(1);
      const [first] = await trace.snapshot(page);
      // Two separate user captures, not a multi-file selection or retry.
      await input.setInputFiles(file);
      await expect.poll(() => queuedPhotoCount(page)).toBe(2);
      const captures = await trace.snapshot(page);
      expect(captures).toContainEqual(first);
      expect(new Set(captures.map(capture => capture.id)).size).toBe(2);
      expect(new Set(captures.map(capture => capture.registrationKey)).size).toBe(2);
      expect(captures.every(capture => capture.id && capture.registrationKey)).toBe(true);
      expect(captures.map(capture => capture.digest)).toEqual([first.digest, first.digest]);
      expect(first.digest).toMatch(/^[a-f0-9]{64}$/);
      expect(captures.map(capture => capture.originalFilename))
        .toEqual([file.name, file.name]);
      expect(captures.map(capture => capture.uploadFilename))
        .toEqual(["identical-capture.jpg", "identical-capture.jpg"]);
      expect(trace.uploads).toHaveLength(0);
      expect(trace.registrations).toHaveLength(0);

      await context.setOffline(false);
      await expect.poll(() => queuedPhotoCount(page), { timeout: 90_000 }).toBe(0);
      await expect(page.locator('[data-testid="upload-queue-status"]')).toBeHidden();
      // Snapshot committed queue transitions, then finish parsing real responses.
      expect(await trace.snapshot(page)).toEqual([]);
      await trace.attach(testInfo);
      const events = await page.evaluate(() =>
        (window as typeof window & {
          __mobileUploadQueueTrace: Array<{
            operation: "put" | "delete";
            item: { id: string; registrationKey?: string; uploadedObjectPath?: string };
          }>;
        }).__mobileUploadQueueTrace);
      const acceptedUploads = trace.uploads.filter(upload => upload.status === 200);
      expect(acceptedUploads).toHaveLength(2);
      expect(trace.uploads.every(upload => [200, 429, 503].includes(upload.status!))).toBe(true);
      expect(trace.uploads.every(upload =>
        upload.digest === first.digest && upload.filename === "identical-capture.jpg")).toBe(true);
      expect(new Set(acceptedUploads.map(upload => upload.objectPath)).size).toBe(2);
      expect(trace.registrations).toHaveLength(2);

      // Bytes and filenames are deliberately ambiguous. The committed queue ID
      // links each capture to its uploaded path and original registration key.
      for (const capture of captures) {
        const writes = events.filter(event => event.operation === "put" && event.item.id === capture.id);
        expect(writes.length).toBeGreaterThan(0);
        expect(writes.every(event => event.item.registrationKey === capture.registrationKey)).toBe(true);
        const paths = [...new Set(writes.map(event => event.item.uploadedObjectPath).filter(Boolean))];
        expect(paths).toHaveLength(1);
        const accepted = acceptedUploads.filter(upload => upload.objectPath === paths[0]);
        expect(accepted).toHaveLength(1);
        const registrations = trace.registrations.filter(item =>
          item.registrationKey === capture.registrationKey);
        expect(registrations).toHaveLength(1);
        expect(registrations[0]).toMatchObject({
          objectStorageKey: paths[0],
          originalFilename: file.name,
          photoId: expect.any(Number),
        });
        expect([200, 201]).toContain(registrations[0].status);
        expect(events.some(event => event.operation === "delete" && event.item.id === capture.id)).toBe(true);
      }
      const response = await request.get(`/api/sessions/${session.id}/photos`);
      expect(response.ok()).toBe(true);
      const photos = await response.json() as Array<{
        id: number; registrationKey: string; objectStorageKey: string; originalFilename: string;
      }>;
      expect(photos).toHaveLength(2);
      expect(new Set(photos.map(photo => photo.id)).size).toBe(2);
      expect(new Set(photos.map(photo => photo.registrationKey)))
        .toEqual(new Set(captures.map(capture => capture.registrationKey)));
      for (const registration of trace.registrations) {
        // Saved rows use generated session/photo names, not the source filename.
        // The source filename is checked on both queued captures and requests.
        expect(photos).toContainEqual(expect.objectContaining({
          id: registration.photoId,
          registrationKey: registration.registrationKey,
          objectStorageKey: registration.objectStorageKey,
        }));
      }
      expect(await queuedPhotoCount(page)).toBe(0);
    } finally {
      await context.setOffline(false);
      await trace.attach(testInfo);
      trace.dispose();
    }
  });

  test("reuses the durable registration key after the first response is lost", async ({
    page,
    context,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Interrupted Registration ${Date.now()}`);
    cleanupIds.push(session.id);
    let uploadAttempts = 0;
    let registrationAttempts = 0;
    const registrationKeys: string[] = [];
    let releaseRestoredUpload!: () => void;
    const restoredUploadGate = new Promise<void>(resolve => {
      releaseRestoredUpload = resolve;
    });
    let holdNextUpload = false;

    await context.route("**/api/uploads/direct", async route => {
      uploadAttempts++;
      if (holdNextUpload) {
        holdNextUpload = false;
        await restoredUploadGate;
      }
      await route.continue();
    });

    await page.goto(`/session/${session.id}`);
    await enterMobileFlow(page);
    await page.locator('[data-testid="input-mobile-aisle"]').fill("A");
    const jpeg = await sharp({
      create: {
        width: 17,
        height: 13,
        channels: 3,
        background: { r: 80, g: 120, b: 200 },
      },
    }).jpeg().toBuffer();
    await context.setOffline(true);
    await page.locator('[data-testid="input-mobile-file"]').setInputFiles({
      name: "interrupted.jpg",
      mimeType: "image/jpeg",
      buffer: jpeg,
    });

    await expect.poll(() => queuedPhotoCount(page)).toBe(1);
    const persistedKeys = await queuedRegistrationKeys(page);
    expect(persistedKeys).toHaveLength(1);
    expect(persistedKeys[0]).toEqual(expect.any(String));

    await page.close();
    await context.setOffline(false);
    holdNextUpload = true;
    const restoredPage = await context.newPage();
    await restoredPage.goto(`/session/${session.id}`);
    await enterMobileFlow(restoredPage);
    await expect.poll(() => queuedRegistrationKeys(restoredPage)).toEqual(persistedKeys);
    await context.route(`**/api/sessions/${session.id}/photos`, async route => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      registrationAttempts++;
      const payload = route.request().postDataJSON();
      registrationKeys.push(payload.registrationKey);
      if (registrationAttempts === 1) {
        const cookies = await context.cookies(route.request().url());
        const committedResponse = await fetch(route.request().url(), {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: cookies.map(cookie => `${cookie.name}=${cookie.value}`).join("; "),
          },
          body: JSON.stringify(payload),
        });
        expect(committedResponse.ok).toBe(true);
        await expect.poll(() => queuedUploadedObjectPaths(restoredPage)).toHaveLength(1);
        await route.abort("connectionreset");
        return;
      }
      await route.continue();
    });
    releaseRestoredUpload();

    await expect.poll(() => registrationAttempts, { timeout: 20_000 }).toBe(2);
    await expect.poll(() => queuedPhotoCount(restoredPage), { timeout: 20_000 }).toBe(0);
    expect(registrationKeys).toEqual([persistedKeys[0], persistedKeys[0]]);
    expect(uploadAttempts).toBe(1);
    const photosResponse = await request.get(`/api/sessions/${session.id}/photos`);
    expect(photosResponse.ok()).toBe(true);
    expect(await photosResponse.json()).toHaveLength(1);
  });

  test("waits out busy and rate-limited upload replies without failing or duplicating the photo", async ({
    page,
    context,
    request,
    cleanupIds,
  }) => {
    test.setTimeout(120_000);
    const session = await createSessionViaApi(request, `Busy Upload Wait ${Date.now()}`);
    cleanupIds.push(session.id);
    const advertisedWaitMs = 3_000;
    const busyReplies = 4;
    const uploadAttemptTimes: number[] = [];
    const registrationKeys: string[] = [];

    await context.route("**/api/uploads/direct", async route => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      uploadAttemptTimes.push(Date.now());
      const attempt = uploadAttemptTimes.length;
      if (attempt <= busyReplies) {
        // First reply advertises Retry-After; later ones mix a 429 and plain busy 503s.
        await route.fulfill({
          status: attempt === 3 ? 429 : 503,
          contentType: "application/json",
          headers: attempt === 1 ? { "Retry-After": String(advertisedWaitMs / 1000) } : {},
          body: JSON.stringify({ message: "Image uploads are busy. Please retry shortly." }),
        });
        return;
      }
      await route.continue();
    });
    await context.route(`**/api/sessions/${session.id}/photos`, async route => {
      if (route.request().method() === "POST") {
        registrationKeys.push(route.request().postDataJSON().registrationKey);
      }
      await route.continue();
    });

    await page.goto(`/session/${session.id}`);
    await enterMobileFlow(page);
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as any).__uploadFailureSignals = seen;
      const inspect = () => {
        const text = document.body.innerText;
        if (/Upload failed|after 3 attempts/i.test(text)) seen.push(text.match(/.*(Upload failed|after 3 attempts).*/i)?.[0] ?? "toast");
        if (document.querySelector('[data-testid^="upload-retrying-"], [data-testid^="upload-failed-"], [data-testid^="button-retry-"]')) {
          seen.push("failed-retry UI");
        }
      };
      new MutationObserver(inspect).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    await page.locator('[data-testid="input-mobile-aisle"]').fill("B");
    const jpeg = await sharp({
      create: { width: 19, height: 11, channels: 3, background: { r: 150, g: 90, b: 40 } },
    }).jpeg().toBuffer();
    await page.locator('[data-testid="input-mobile-file"]').setInputFiles({
      name: "busy.jpg",
      mimeType: "image/jpeg",
      buffer: jpeg,
    });

    await expect.poll(() => uploadAttemptTimes.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
    await expect(page.locator('[data-testid="upload-waiting-status"]')).toBeVisible();
    const persistedKeys = await queuedRegistrationKeys(page);
    expect(persistedKeys).toHaveLength(1);

    await expect.poll(() => queuedPhotoCount(page), { timeout: 90_000 }).toBe(0);
    expect(uploadAttemptTimes.length).toBe(busyReplies + 1);
    expect(
      uploadAttemptTimes[1] - uploadAttemptTimes[0],
      "the retry waits for the advertised Retry-After",
    ).toBeGreaterThanOrEqual(advertisedWaitMs - 100);
    for (let i = 2; i < uploadAttemptTimes.length; i++) {
      expect(uploadAttemptTimes[i] - uploadAttemptTimes[i - 1], `wait before attempt ${i + 1}`).toBeGreaterThanOrEqual(400);
    }
    expect(registrationKeys).toEqual([persistedKeys[0]]);
    expect(await page.evaluate(() => (window as any).__uploadFailureSignals)).toEqual([]);
    const photosResponse = await request.get(`/api/sessions/${session.id}/photos`);
    expect(photosResponse.ok()).toBe(true);
    expect(await photosResponse.json()).toHaveLength(1);
  });

  test("icon-only discard button still requires confirmation before deleting queued photos", async ({
    page,
    context,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Discard Icon ${Date.now()}`);
    cleanupIds.push(session.id);
    await page.goto(`/session/${session.id}`);
    await enterMobileFlow(page);
    await page.locator('[data-testid="input-mobile-aisle"]').fill("C");
    const jpeg = await sharp({
      create: { width: 15, height: 9, channels: 3, background: { r: 20, g: 160, b: 90 } },
    }).jpeg().toBuffer();
    await context.setOffline(true);
    try {
      await page.locator('[data-testid="input-mobile-file"]').setInputFiles({
        name: "discard.jpg",
        mimeType: "image/jpeg",
        buffer: jpeg,
      });
      await expect.poll(() => queuedPhotoCount(page)).toBe(1);

      const discard = page.getByRole("button", { name: "Discard queued photos for this session", exact: true });
      await expect(discard).toBeVisible();
      await expect(discard).toHaveAttribute("data-testid", "button-discard-all-queued");
      expect((await discard.innerText()).trim()).toBe("");
      await expect(discard.locator("svg")).toHaveCount(1);
      const box = await discard.boundingBox();
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);

      await discard.click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog.getByText("Discard queued photos from this session?", { exact: true })).toBeVisible();
      await page.locator('[data-testid="button-discard-cancel"]').click();
      await expect(dialog).toBeHidden();
      expect(await queuedPhotoCount(page)).toBe(1);
      await expect(discard).toBeVisible();
    } finally {
      await context.setOffline(false);
    }
  });

  test("discards only the confirmed session and owner photos and preserves them after reload", async ({
    page,
    context,
    request,
    cleanupIds,
  }) => {
    const sessionA = await createSessionViaApi(request, `Discard scope A ${Date.now()}`);
    const sessionB = await createSessionViaApi(request, `Discard scope B ${Date.now()}`);
    cleanupIds.push(sessionA.id, sessionB.id);
    await page.goto(`/session/${sessionA.id}`);
    await enterMobileFlow(page);
    await context.setOffline(true);
    const jpeg = await sharp({
      create: { width: 17, height: 11, channels: 3, background: { r: 32, g: 128, b: 224 } },
    }).jpeg().toBuffer();

    try {
      await page.getByTestId("input-mobile-file").setInputFiles({
        name: "discard-session-a.jpg",
        mimeType: "image/jpeg",
        buffer: jpeg,
      });
      await expect.poll(() => queuedPhotoCount(page)).toBe(1);
      const sessionAItem = (await queuedPhotoSnapshot(page))
        .find(item => item.sessionId === sessionA.id);
      expect(sessionAItem?.userId).toBeTruthy();
      if (!sessionAItem?.userId) throw new Error("The current queue owner was not persisted");

      await seedQueuedPhoto(page, {
        id: "discard-session-b-sentinel",
        sessionId: sessionB.id,
        owner: sessionAItem.userId,
        registrationKey: "discard-session-b-registration",
      });
      await seedQueuedPhoto(page, {
        id: "discard-foreign-owner-sentinel",
        sessionId: sessionA.id,
        owner: "another-account-sentinel",
        registrationKey: "discard-foreign-registration",
      });
      const before = await queuedPhotoSnapshot(page);
      expect(before).toHaveLength(3);

      await page.getByTestId("button-discard-all-queued").click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog.getByText("Discard queued photos from this session?", { exact: true })).toBeVisible();
      await expect(dialog.getByText(/permanently delete 1 queued photo from this session/)).toBeVisible();
      await page.getByTestId("button-discard-confirm").click();
      await expect(dialog).toBeHidden();

      const retainedBefore = before.filter(item => item.id !== sessionAItem.id)
        .sort((a, b) => a.id.localeCompare(b.id));
      const afterDiscard = (await queuedPhotoSnapshot(page))
        .sort((a, b) => a.id.localeCompare(b.id));
      expect(afterDiscard).toEqual(retainedBefore);

      await context.route("**/api/uploads/direct", route => route.abort());
      await context.setOffline(false);
      await page.reload();
      await enterMobileFlow(page);
      await expect(page.getByTestId("button-discard-all-queued")).toHaveCount(0);
      expect((await queuedPhotoSnapshot(page)).sort((a, b) => a.id.localeCompare(b.id)))
        .toEqual(retainedBefore);
    } finally {
      await context.setOffline(false);
    }
  });

  test("keeps failed discard visible and retryable until IndexedDB deletion succeeds", async ({
    page,
    context,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Discard cleanup retry ${Date.now()}`);
    cleanupIds.push(session.id);
    await page.goto(`/session/${session.id}`);
    await enterMobileFlow(page);
    await context.setOffline(true);
    const jpeg = await sharp({
      create: { width: 19, height: 13, channels: 3, background: { r: 220, g: 96, b: 44 } },
    }).jpeg().toBuffer();

    try {
      await page.getByTestId("input-mobile-file").setInputFiles({
        name: "discard-retry.jpg",
        mimeType: "image/jpeg",
        buffer: jpeg,
      });
      await expect.poll(() => queuedPhotoCount(page)).toBe(1);
      const before = await queuedPhotoSnapshot(page);

      await page.evaluate(() => {
        const target = window as any;
        if (!target.__photoQueueAbortHookInstalled) {
          const prototype = IDBDatabase.prototype as any;
          const originalTransaction = prototype.transaction;
          prototype.transaction = function(
            storeNames: string | string[],
            mode?: IDBTransactionMode,
            options?: IDBTransactionOptions,
          ) {
            const transaction = originalTransaction.call(this, storeNames, mode, options) as IDBTransaction;
            const names = typeof storeNames === "string" ? [storeNames] : Array.from(storeNames);
            if (
              target.__abortNextPhotoQueueWrite
              && mode === "readwrite"
              && names.includes("photo-queue")
            ) {
              target.__abortNextPhotoQueueWrite = false;
              queueMicrotask(() => {
                try { transaction.abort(); } catch {}
              });
            }
            return transaction;
          };
          target.__photoQueueAbortHookInstalled = true;
        }
        target.__abortNextPhotoQueueWrite = true;
      });

      await page.getByTestId("button-discard-all-queued").click();
      const dialog = page.getByRole("alertdialog");
      await page.getByTestId("button-discard-confirm").click();
      await expect(dialog.getByTestId("text-discard-error")).toBeVisible();
      await expect(dialog.getByTestId("button-discard-confirm")).toBeEnabled();
      await expect.poll(() => queuedPhotoCount(page)).toBe(1);
      expect(await queuedPhotoSnapshot(page)).toEqual(before);
      await expect(page.getByTestId("button-discard-all-queued")).toBeVisible();

      await dialog.getByTestId("button-discard-confirm").click();
      await expect(dialog).toBeHidden();
      await expect.poll(() => queuedPhotoCount(page)).toBe(0);
      await context.setOffline(false);
      await page.reload();
      await enterMobileFlow(page);
      expect(await queuedPhotoSnapshot(page)).toEqual([]);
      await expect(page.getByTestId("button-discard-all-queued")).toHaveCount(0);
    } finally {
      await context.setOffline(false);
    }
  });

  test("does not discard a capture still preparing across the confirmation snapshot", async ({
    page,
    context,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Discard snapshot race ${Date.now()}`);
    cleanupIds.push(session.id);
    await page.addInitScript(() => {
      const target = window as any;
      const originalCreateImageBitmap = target.createImageBitmap.bind(window);
      target.__holdNextMobilePreparation = false;
      target.createImageBitmap = async (...args: unknown[]) => {
        if (target.__holdNextMobilePreparation) {
          target.__holdNextMobilePreparation = false;
          target.__mobilePreparationStarted = true;
          await new Promise<void>(resolve => {
            target.__releaseMobilePreparation = resolve;
          });
        }
        return originalCreateImageBitmap(...args);
      };
    });
    await page.goto(`/session/${session.id}`);
    await enterMobileFlow(page);
    await context.setOffline(true);
    const firstJpeg = await sharp({
      create: { width: 15, height: 9, channels: 3, background: { r: 20, g: 160, b: 90 } },
    }).jpeg().toBuffer();
    const secondJpeg = await sharp({
      create: { width: 21, height: 15, channels: 3, background: { r: 88, g: 48, b: 200 } },
    }).jpeg().toBuffer();

    try {
      await page.getByTestId("input-mobile-file").setInputFiles({
        name: "snapshot-original.jpg",
        mimeType: "image/jpeg",
        buffer: firstJpeg,
      });
      await expect.poll(() => queuedPhotoCount(page)).toBe(1);
      const original = (await queuedPhotoSnapshot(page))[0];

      await page.getByTestId("button-discard-all-queued").click();
      const dialog = page.getByRole("alertdialog");
      await expect(dialog.getByText(/permanently delete 1 queued photo from this session/)).toBeVisible();
      await page.evaluate(() => { (window as any).__holdNextMobilePreparation = true; });
      await page.getByTestId("input-mobile-file").setInputFiles({
        name: "snapshot-later.jpg",
        mimeType: "image/jpeg",
        buffer: secondJpeg,
      });
      await expect.poll(() => page.evaluate(() =>
        Boolean((window as any).__mobilePreparationStarted))).toBe(true);
      await expect(dialog.getByText(/permanently delete 1 queued photo from this session/)).toBeVisible();

      await dialog.getByTestId("button-discard-confirm").click();
      await expect(dialog).toBeHidden();
      await expect.poll(() => queuedPhotoCount(page)).toBe(0);
      expect(await queuedPhotoSnapshot(page)).toEqual([]);

      await page.evaluate(() => (window as any).__releaseMobilePreparation?.());
      await expect.poll(() => queuedPhotoCount(page)).toBe(1);
      const retained = await queuedPhotoSnapshot(page);
      expect(retained).toHaveLength(1);
      expect(retained[0].id).not.toBe(original.id);
      expect(retained[0].sessionId).toBe(session.id);

      await context.route("**/api/uploads/direct", route => route.abort());
      await context.setOffline(false);
      await page.reload();
      await enterMobileFlow(page);
      expect(await queuedPhotoSnapshot(page)).toEqual(retained);
    } finally {
      await page.evaluate(() => (window as any).__releaseMobilePreparation?.()).catch(() => {});
      await context.setOffline(false);
    }
  });

  test("stops an active local upload before it can register a discarded photo", async ({
    page,
    context,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Discard active upload ${Date.now()}`);
    cleanupIds.push(session.id);
    let releaseUpload!: () => void;
    let signalUploadStarted!: () => void;
    const uploadGate = new Promise<void>(resolve => { releaseUpload = resolve; });
    const uploadStarted = new Promise<void>(resolve => { signalUploadStarted = resolve; });
    let registrations = 0;
    await context.route("**/api/uploads/direct", async route => {
      signalUploadStarted();
      await uploadGate;
      try {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ objectPath: "discarded-upload-test-object" }),
        });
      } catch {
        // The browser should cancel this local upload when discard is confirmed.
      }
    });
    context.on("request", outgoing => {
      if (
        outgoing.method() === "POST"
        && new URL(outgoing.url()).pathname === `/api/sessions/${session.id}/photos`
      ) {
        registrations++;
      }
    });

    await page.goto(`/session/${session.id}`);
    await enterMobileFlow(page);
    const jpeg = await sharp({
      create: { width: 17, height: 13, channels: 3, background: { r: 32, g: 112, b: 196 } },
    }).jpeg().toBuffer();
    try {
      await page.getByTestId("input-mobile-file").setInputFiles({
        name: "active-discard.jpg",
        mimeType: "image/jpeg",
        buffer: jpeg,
      });
      await expect.poll(() => queuedPhotoCount(page)).toBe(1);
      await uploadStarted;
      await page.getByTestId("button-discard-all-queued").click();
      const dialog = page.getByRole("alertdialog");
      await dialog.getByTestId("button-discard-confirm").click();
      await expect(dialog).toBeHidden();
      await expect.poll(() => queuedPhotoCount(page)).toBe(0);

      releaseUpload();
      await expect.poll(() => registrations).toBe(0);
      const photos = await request.get(`/api/sessions/${session.id}/photos`);
      expect(photos.ok()).toBe(true);
      expect(await photos.json()).toHaveLength(0);
    } finally {
      releaseUpload();
      await context.setOffline(false);
    }
  });

  for (const consumer of ["mobile", "background"] as const) {
    test(`cross-tab discard during held upload stops the ${consumer} consumer`, async ({
      page, context, request, cleanupIds,
    }) => {
      const session = await createSessionViaApi(request, `Cross-tab discard ${consumer} ${Date.now()}`);
      const otherSession = await createSessionViaApi(request, `Retained queue ${Date.now()}`);
      cleanupIds.push(session.id, otherSession.id);
      const committed = await uploadTestPhoto(request, session.id);
      // Keep the discarding tab from competing for the upload claim. Network
      // requests remain available, but its queue consumers see an offline tab.
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
      });
      await page.goto(`/session/${session.id}`);
      await enterMobileFlow(page);
      const uploader = await context.newPage();
      let releaseUpload!: () => void;
      let uploadStarted!: () => void;
      const held = new Promise<void>(resolve => { releaseUpload = resolve; });
      const started = new Promise<void>(resolve => { uploadStarted = resolve; });
      const registrations: string[] = [];
      context.on("request", outgoing => {
        if (outgoing.method() === "POST"
          && new URL(outgoing.url()).pathname === `/api/sessions/${session.id}/photos`) {
          registrations.push(outgoing.postData() ?? "");
        }
      });
      await uploader.addInitScript(() => {
        const locks = navigator.locks;
        const original = locks.request.bind(locks);
        (window as any).__finishedPhotoRegistrations = 0;
        // Observe completion, not merely a request counter sampled too early.
        locks.request = (async (...args: any[]) => {
          try {
            return await (original as any)(...args);
          } finally {
            if (String(args[0]).includes("reel-counter-photo-registration")) {
              (window as any).__finishedPhotoRegistrations++;
            }
          }
        }) as typeof locks.request;
      });
      await uploader.route("**/api/uploads/direct", async route => {
        uploadStarted();
        await held;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ objectPath: "cross-tab-discarded-upload-object" }),
        });
      });
      const jpeg = await sharp({
        create: { width: 19, height: 11, channels: 3, background: "#2480bc" },
      }).jpeg().toBuffer();
      try {
        if (consumer === "mobile") {
          await uploader.goto(`/session/${session.id}`);
          await enterMobileFlow(uploader);
          await uploader.getByTestId("input-mobile-file").setInputFiles({
            name: "cross-tab.jpg", mimeType: "image/jpeg", buffer: jpeg,
          });
        } else {
          await page.getByTestId("input-mobile-file").setInputFiles({
            name: "cross-tab.jpg", mimeType: "image/jpeg", buffer: jpeg,
          });
          await expect.poll(() => queuedPhotoCount(page)).toBe(1);
          await uploader.goto("/");
        }
        await started;
        const target = (await queuedPhotoSnapshot(page)).find(item => item.sessionId === session.id);
        if (!target?.userId) throw new Error("Missing shared queue target identity");
        await seedQueuedPhoto(page, {
          id: `cross-tab-other-session-${consumer}`, sessionId: otherSession.id,
          owner: target.userId, registrationKey: `retained-session-${consumer}`,
          inFlight: true, claimedAt: Date.now(),
        });
        await seedQueuedPhoto(page, {
          id: `cross-tab-other-owner-${consumer}`, sessionId: session.id,
          owner: "cross-tab-foreign-owner", registrationKey: `retained-owner-${consumer}`,
          inFlight: true, claimedAt: Date.now(),
        });
        const survivors = (await queuedPhotoSnapshot(page)).filter(item => item.id !== target.id);
        // Reload proves the first tab discovers the other tab's shared IDB
        // record without receiving any local discard/queue events.
        await page.reload();
        await enterMobileFlow(page);
        await page.getByTestId("button-discard-all-queued").click();
        const dialog = page.getByRole("alertdialog");
        await dialog.getByTestId("button-discard-confirm").click();
        await expect(dialog).toBeHidden();
        expect(await queuedPhotoSnapshot(page)).toEqual(survivors);
        releaseUpload();
        await expect.poll(() => uploader.evaluate(
          () => (window as any).__finishedPhotoRegistrations,
        )).toBeGreaterThan(0);
        if (consumer === "mobile") {
          await expect(uploader.getByTestId("upload-queue-status")).toBeHidden();
        }
        expect(registrations).toEqual([]);
        expect(await queuedPhotoSnapshot(page)).toEqual(survivors);
        const response = await request.get(`/api/sessions/${session.id}/photos`);
        expect(response.ok()).toBe(true);
        expect((await response.json()).map((photo: { id: number }) => photo.id)).toEqual([committed.id]);
        await page.reload();
        expect(await queuedPhotoSnapshot(page)).toEqual(survivors);
      } finally {
        releaseUpload();
        await uploader.close();
      }
    });
  }

  test("does not retain stale items while an online multi-file selection is still preparing", async ({
    page,
    context,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Online Mobile Batch ${Date.now()}`);
    cleanupIds.push(session.id);
    await page.addInitScript(() => {
      let conversionCount = 0;
      const original = OffscreenCanvas.prototype.convertToBlob;
      OffscreenCanvas.prototype.convertToBlob = async function(options?: ImageEncodeOptions) {
        conversionCount++;
        if (conversionCount === 2) {
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
        return original.call(this, options);
      };
    });

    let uploadAttempts = 0;
    let registrationAttempts = 0;
    context.on("request", (outgoing) => {
      if (outgoing.method() === "POST" && outgoing.url().endsWith("/api/uploads/direct")) {
        uploadAttempts++;
      }
      if (
        outgoing.method() === "POST"
        && outgoing.url().endsWith(`/api/sessions/${session.id}/photos`)
      ) {
        registrationAttempts++;
      }
    });

    await page.goto(`/session/${session.id}`);
    await enterMobileFlow(page);
    await page.locator('[data-testid="input-mobile-aisle"]').fill("A");
    const png = await sharp({
      create: {
        width: 7,
        height: 9,
        channels: 3,
        background: { r: 72, g: 96, b: 224 },
      },
    }).png().toBuffer();
    await page.locator('[data-testid="input-mobile-file"]').setInputFiles([
      { name: "online-first.png", mimeType: "image/png", buffer: png },
      { name: "online-delayed.png", mimeType: "image/png", buffer: png },
    ]);

    await expect.poll(() => uploadAttempts).toBe(2);
    await expect.poll(() => registrationAttempts).toBe(2);
    await expect.poll(() => queuedPhotoCount(page)).toBe(0);
    await expect(page.locator('[data-testid="upload-queue-status"]')).toBeHidden();
    expect(uploadAttempts).toBe(2);
    expect(registrationAttempts).toBe(2);
  });

  test("keeps the detail review image loaded after durable queue cleanup", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Mobile Detail Review ${Date.now()}`);
    cleanupIds.push(session.id);
    const parentImage = await sharp({
      create: {
        width: 20,
        height: 20,
        channels: 3,
        background: { r: 80, g: 140, b: 200 },
      },
    }).jpeg().toBuffer();
    const parentUploadResponse = await request.post("/api/uploads/direct", {
      multipart: {
        file: { name: "detail-parent.jpg", mimeType: "image/jpeg", buffer: parentImage },
      },
    });
    expect(parentUploadResponse.ok(), await parentUploadResponse.text()).toBe(true);
    const parentUpload = await parentUploadResponse.json() as { objectPath: string };
    const parentResponse = await request.post(`/api/sessions/${session.id}/photos`, {
      data: {
        objectStorageKey: parentUpload.objectPath,
        originalFilename: "detail-parent.jpg",
        mimeType: "image/jpeg",
        width: 20,
        height: 20,
        aisle: "A",
        section: "1",
      },
    });
    expect(parentResponse.ok()).toBe(true);
    const parent = await parentResponse.json();
    const pinResponse = await request.post(`/api/photos/${parent.id}/pins`, {
      data: {
        xPercent: 50,
        yPercent: 50,
        label: "DETAIL-1",
        reelCount: 1,
        flagged: true,
        flagReason: "Needs close-up",
      },
    });
    expect(pinResponse.ok()).toBe(true);
    const pin = await pinResponse.json();
    const flaggedResponse = await request.get(`/api/sessions/${session.id}/flagged-pins`);
    expect(flaggedResponse.ok()).toBe(true);
    const flaggedPins = await flaggedResponse.json();
    expect(flaggedPins).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: pin.id, entryId: null, flagged: true }),
    ]));

    await page.goto(`/session/${session.id}?tab=flagged`);
    await expect(page.getByRole("heading", { name: /Flagged Reels/ })).toBeVisible();
    await page.locator(`[data-testid="button-edit-${pin.id}"]`).click();
    await page.locator(`[data-testid="button-detail-photo-desktop-${pin.id}"]`).click();
    await expect(page.locator('[data-testid="text-detail-shot-banner"]')).toBeVisible();

    const jpeg = await sharp({
      create: {
        width: 13,
        height: 21,
        channels: 3,
        background: { r: 208, g: 64, b: 96 },
      },
    }).jpeg({ quality: 90 }).toBuffer();
    await page.locator('[data-testid="input-mobile-file"]').setInputFiles({
      name: "detail-review.jpg",
      mimeType: "image/jpeg",
      buffer: jpeg,
    });

    await expect.poll(() => queuedPhotoCount(page)).toBe(0);
    const reviewImage = page.locator('[data-testid="img-detail-review"]');
    await expect(reviewImage).toBeVisible();
    await expect.poll(() => reviewImage.evaluate((image: HTMLImageElement) =>
      image.complete && image.naturalWidth > 0,
    )).toBe(true);
  });

  test("shows an undecodable file as terminal without upload retries", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Invalid Mobile Photo ${Date.now()}`);
    cleanupIds.push(session.id);
    let uploadAttempts = 0;
    page.on("request", (outgoing) => {
      if (outgoing.method() === "POST" && outgoing.url().endsWith("/api/uploads/direct")) {
        uploadAttempts++;
      }
    });

    await page.goto(`/session/${session.id}`);
    await enterMobileFlow(page);
    await page.locator('[data-testid="input-mobile-aisle"]').fill("A");
    await page.locator('[data-testid="input-mobile-file"]').setInputFiles({
      name: "broken.heic",
      mimeType: "image/heic",
      buffer: Buffer.from("not an image"),
    });

    const failure = page.locator('[data-testid^="upload-failed-"]');
    await expect(failure).toContainText("This photo format could not be read");
    await expect(failure.locator('[data-testid^="button-retry-"]')).toHaveCount(0);
    await page.waitForTimeout(2_500);
    expect(uploadAttempts).toBe(0);
    expect(await queuedPhotoCount(page)).toBe(0);
  });

  test("uses 95 percent when no saved photo quality is returned", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const session = await createSessionViaApi(request, `Default Mobile Quality ${Date.now()}`);
    cleanupIds.push(session.id);

    await page.route("**/api/settings", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({ json: {} });
        return;
      }
      await route.continue();
    });
    await page.addInitScript(() => {
      (window as any).__mobileJpegQualities = [];
      const original = OffscreenCanvas.prototype.convertToBlob;
      OffscreenCanvas.prototype.convertToBlob = function(options?: ImageEncodeOptions) {
        (window as any).__mobileJpegQualities.push(options?.quality);
        return original.call(this, options);
      };
    });

    await page.goto(`/session/${session.id}`);
    await enterMobileFlow(page);
    await page.locator('[data-testid="input-mobile-aisle"]').fill("A");

    const png = await sharp({
      create: {
        width: 11,
        height: 17,
        channels: 3,
        background: { r: 48, g: 192, b: 96 },
      },
    }).png().toBuffer();
    await page.locator('[data-testid="input-mobile-file"]').setInputFiles({
      name: "default-quality.png",
      mimeType: "image/png",
      buffer: png,
    });

    await expect.poll(() => queuedPhotoCount(page)).toBe(0);
    await expect(page.locator('[data-testid="upload-queue-status"]')).toBeHidden();
    expect(await page.evaluate(() => (window as any).__mobileJpegQualities)).toEqual([0.95]);
  });
});
