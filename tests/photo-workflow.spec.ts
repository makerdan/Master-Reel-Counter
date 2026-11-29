import { test, expect, createSessionViaApi } from "./fixtures";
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
  await page.getByTestId("tab-photo-mode").click();
  if (single) await page.getByTestId("button-quick-entry-toggle").click();
  return page.getByTestId(single ? "input-single-file" : "input-photo-file");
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
