/**
 * @feature photo-upload-validation
 * Guards the `POST /api/sessions/:sessionId/photos` route against:
 *   - Missing body (no Content-Type header) → must return 400, not crash with 500
 *   - Empty JSON body → must return 400 (objectStorageKey is required)
 *   - Client-injected server fields (userId, id) → must be ignored; server values win
 */
import { test, expect, createSessionViaApi } from "./fixtures";

const directPhoto = {
  name: "direct-retry.png",
  mimeType: "image/png",
  buffer: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  ),
};

async function interceptLostFirstRegistration(
  context: import("@playwright/test").BrowserContext,
  sessionId: number,
  onCommitted?: () => void,
): Promise<{ attempts: () => number; uploads: () => number; keys: string[] }> {
  let attemptCount = 0;
  let uploadCount = 0;
  const keys: string[] = [];
  await context.route("**/api/uploads/direct", async (route) => {
    uploadCount++;
    await route.continue();
  });
  await context.route(`**/api/sessions/${sessionId}/photos`, async route => {
    if (route.request().method() !== "POST") {
      await route.continue();
      return;
    }
    attemptCount++;
    const payload = route.request().postDataJSON();
    keys.push(payload.registrationKey);
    if (attemptCount === 1) {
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
      onCommitted?.();
      await route.abort("connectionreset");
      return;
    }
    await route.continue();
  });
  return { attempts: () => attemptCount, uploads: () => uploadCount, keys };
}

test.describe("photo POST validation @photo-upload", () => {
  test("multipart avatar upload persists its image reference", async ({ request }) => {
    try {
      const response = await request.post("/api/user/profile/avatar", {
        multipart: { file: directPhoto },
      });
      expect(response.status(), await response.text()).toBe(200);
      const uploaded = await response.json() as { customAvatarKey: string };
      expect(uploaded.customAvatarKey).toMatch(/^\/uploads\/avatar-[^/]+\.jpg$/);

      const profileResponse = await request.get("/api/auth/user");
      expect(profileResponse.status(), await profileResponse.text()).toBe(200);
      expect((await profileResponse.json()).customAvatarKey).toBe(uploaded.customAvatarKey);
    } finally {
      const removed = await request.delete("/api/user/profile/avatar");
      expect(removed.status(), await removed.text()).toBe(200);
      expect((await removed.json()).customAvatarKey).toBeNull();
    }
  });

  test("multipart company logo upload persists its image reference", async ({ request }) => {
    try {
      const response = await request.post("/api/settings/logo", {
        multipart: { file: directPhoto },
      });
      expect(response.status(), await response.text()).toBe(200);
      const uploaded = await response.json() as { companyLogoKey: string };
      expect(uploaded.companyLogoKey).toMatch(/^\/uploads\/logo-[^/]+\.png$/);

      const settingsResponse = await request.get("/api/settings");
      expect(settingsResponse.status(), await settingsResponse.text()).toBe(200);
      expect((await settingsResponse.json()).companyLogoKey).toBe(uploaded.companyLogoKey);
    } finally {
      const removed = await request.delete("/api/settings/logo");
      expect(removed.status(), await removed.text()).toBe(200);
      expect((await removed.json()).companyLogoKey).toBeNull();
    }
  });

  test("multipart direct upload can be registered as a session photo", async ({
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(request, `Multipart Photo ${Date.now()}`);
    cleanupIds.push(sess.id);

    const uploadResponse = await request.post("/api/uploads/direct", {
      multipart: { file: directPhoto },
    });
    expect(uploadResponse.status(), await uploadResponse.text()).toBe(200);
    const upload = await uploadResponse.json() as {
      objectPath?: string;
      metadata?: { name?: string; contentType?: string };
    };
    expect(upload.objectPath).toMatch(/^\/uploads\/[^/]+\.png$/);
    expect(upload.metadata).toMatchObject({
      name: directPhoto.name,
      contentType: directPhoto.mimeType,
    });

    const registrationResponse = await request.post(`/api/sessions/${sess.id}/photos`, {
      data: {
        objectStorageKey: upload.objectPath,
        originalFilename: directPhoto.name,
        mimeType: directPhoto.mimeType,
        fileSize: directPhoto.buffer.length,
      },
    });
    expect(registrationResponse.status(), await registrationResponse.text()).toBe(200);
    const photo = await registrationResponse.json();
    expect(photo).toMatchObject({
      sessionId: sess.id,
      objectStorageKey: upload.objectPath,
    });
  });

  test("photo mode reuses its registration key after a lost confirmation", async ({
    page,
    context,
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(request, `Photo Mode Retry ${Date.now()}`);
    cleanupIds.push(sess.id);
    // This case tests real HTTP registration/idempotency, not server WS auth.
    // Explicitly model an admitted room and its normal post-commit photo sync.
    await page.addInitScript(() => {
      if (typeof (URL as unknown as Record<string, unknown>).parse !== "function") {
        (URL as unknown as Record<string, unknown>).parse = (url: string, base?: string) => {
          try { return new URL(url, base); } catch { return null; }
        };
      }
    });
    let admissionSent = false;
    let publishPhotoSync: (() => void) | undefined;
    await page.routeWebSocket(/\/ws(?:\?|$)/, (ws) => {
      ws.onMessage((message) => {
        const frame = JSON.parse(String(message));
        if (frame.type === "join") {
          expect(frame.sessionId).toBe(sess.id);
          ws.send(JSON.stringify({ type: "joined", sessionId: sess.id }));
          publishPhotoSync = () => ws.send(JSON.stringify({
            type: "sync", entity: "photos", sessionId: sess.id,
          }));
          admissionSent = true;
        } else if (frame.type === "ping") {
          ws.send(JSON.stringify({ type: "pong" }));
        }
      });
    });
    const intercepted = await interceptLostFirstRegistration(context, sess.id, () => {
      expect(publishPhotoSync).toBeDefined();
      publishPhotoSync!();
    });

    await page.goto(`/session/${sess.id}`);
    await page.locator('[data-testid="tab-photo-mode"]').click();
    await expect.poll(() => admissionSent).toBe(true);
    const input = page.locator('[data-testid="input-photo-file"]');
    await input.setInputFiles(directPhoto);
    await expect.poll(intercepted.attempts).toBe(1);
    const photoCounter = page.locator('[data-testid="text-photo-counter"]');
    await expect(photoCounter).toContainText("/ 01");
    await expect(input).toHaveValue("");
    await input.setInputFiles(directPhoto);
    await expect.poll(intercepted.attempts).toBe(2);
    await expect(photoCounter).toContainText("/ 01");
    await expect(page.locator('[data-testid="nearby-photo-1"]')).toHaveCount(0);

    expect(intercepted.keys).toHaveLength(2);
    expect(intercepted.keys[0]).toEqual(expect.any(String));
    expect(intercepted.keys[1]).toBe(intercepted.keys[0]);
    expect(intercepted.uploads()).toBe(1);
    const photos = await request.get(`/api/sessions/${sess.id}/photos`);
    expect(await photos.json()).toHaveLength(1);
  });

  test("quick entry reuses its registration key after a lost confirmation", async ({
    page,
    context,
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(request, `Quick Entry Photo Retry ${Date.now()}`);
    cleanupIds.push(sess.id);
    const intercepted = await interceptLostFirstRegistration(context, sess.id);

    await page.goto(`/session/${sess.id}`);
    await page.locator('[data-testid="tab-photo-mode"]').click();
    await page.locator('[data-testid="button-quick-entry-toggle"]').click();
    const input = page.locator('[data-testid="input-single-file"]');
    await input.setInputFiles(directPhoto);
    await expect.poll(intercepted.attempts, { timeout: 20_000 }).toBe(1);
    await expect(input).toHaveValue("");
    await input.setInputFiles(directPhoto);
    await expect.poll(intercepted.attempts, { timeout: 20_000 }).toBe(2);

    expect(intercepted.keys).toHaveLength(2);
    expect(intercepted.keys[0]).toEqual(expect.any(String));
    expect(intercepted.keys[1]).toBe(intercepted.keys[0]);
    expect(intercepted.uploads()).toBe(1);
    await expect(page.locator('[data-testid="img-captured-photo"]')).toBeVisible();
    const photos = await request.get(`/api/sessions/${sess.id}/photos`);
    expect(await photos.json()).toHaveLength(1);
  });

  test("missing body (no Content-Type) returns 400 not 500", async ({
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(request, `Photo Validation ${Date.now()}`);
    cleanupIds.push(sess.id);

    const res = await request.post(`/api/sessions/${sess.id}/photos`, {
      headers: {},
      data: undefined,
    });

    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body).toHaveProperty("message");
  });

  test("empty JSON body returns 400 (objectStorageKey required)", async ({
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(request, `Photo Validation ${Date.now()}`);
    cleanupIds.push(sess.id);

    const res = await request.post(`/api/sessions/${sess.id}/photos`, {
      data: {},
    });

    expect(res.status()).toBe(400);
    const body = await res.json();
    expect(body).toHaveProperty("message");
    expect(body.errors).toHaveProperty("objectStorageKey");
  });

  test("rejects storage-key traversal before photo registration", async ({
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(request, `Photo Traversal ${Date.now()}`);
    cleanupIds.push(sess.id);

    const res = await request.post(`/api/sessions/${sess.id}/photos`, {
      data: {
        objectStorageKey: "/uploads/../../../../etc/passwd",
        originalFilename: "passwd",
      },
    });

    expect(res.status()).toBe(400);
    const photosResponse = await request.get(`/api/sessions/${sess.id}/photos`);
    expect(photosResponse.status()).toBe(200);
    expect(await photosResponse.json()).toHaveLength(0);
  });

  test("rejects an in-namespace key with no pending upload intent", async ({
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(request, `Unclaimed Photo ${Date.now()}`);
    cleanupIds.push(sess.id);

    const res = await request.post(`/api/sessions/${sess.id}/photos`, {
      data: {
        objectStorageKey: `/uploads/unclaimed-${Date.now()}.jpg`,
        originalFilename: "unclaimed.jpg",
      },
    });

    expect(res.status()).toBe(400);
    expect(await (await request.get(`/api/sessions/${sess.id}/photos`)).json()).toHaveLength(0);
  });

  test("client-supplied userId and sessionId are overridden by server values", async ({
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(request, `Photo Override ${Date.now()}`);
    cleanupIds.push(sess.id);

    const uploadResponse = await request.post("/api/uploads/direct", {
      multipart: { file: directPhoto },
    });
    expect(uploadResponse.status(), await uploadResponse.text()).toBe(200);
    const upload = await uploadResponse.json() as { objectPath: string };

    const res = await request.post(`/api/sessions/${sess.id}/photos`, {
      data: {
        objectStorageKey: upload.objectPath,
        originalFilename: "regression.jpg",
        userId: "INJECTED-USER-ID",
        sessionId: 99999,
        uploadedBy: "INJECTED-NAME",
      },
    });

    expect(res.status()).toBe(200);
    const photo = await res.json();
    expect(photo.userId).not.toBe("INJECTED-USER-ID");
    expect(photo.sessionId).toBe(sess.id);
    expect(photo.uploadedBy).not.toBe("INJECTED-NAME");
  });
});
