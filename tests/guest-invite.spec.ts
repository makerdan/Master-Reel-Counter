import { test, expect, createSessionViaApi } from "./fixtures";
import sharp from "sharp";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { mkdir, writeFile } from "node:fs/promises";
import { initializeOfflineQueueSchema } from "./helpers/offline-queue-database";

test("malformed successful identity replies never mount an unverified guest", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();
    await page.route("**/api/guest/identity", route => route.fulfill({ json: [] }));
    await page.goto("/j/" + "a".repeat(32));
    await expect(page.getByText("Could not verify guest identity. Retry to check access again.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Return to invited session" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Leave guest mode" })).toBeVisible();
  } finally { await context.close(); }
});

for (const mobile of [false, true]) {
  test(`account-free guest joins, edits, uploads and reloads on ${mobile ? "mobile @mobile-image-orientation" : "desktop"}`, async ({ browser, request, baseURL }) => {
    test.setTimeout(90_000);
    const session = await createSessionViaApi(request, "Guest warehouse");
    const other = await createSessionViaApi(request, "Private warehouse");
    const invitation = await request.post(`/api/sessions/${session.id}/invite-links`);
    expect(invitation.ok(), await invitation.text()).toBe(true);
    const link = await invitation.json();
    expect(link.token).toMatch(/^[A-Za-z0-9_-]{32}$/);
    const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] },
      viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 } });
    const page = await context.newPage();
    const accountRequests: string[] = [];
    const failures: { path: string; status: number }[] = [];
    page.on("response", response => {
      if (!response.ok()) failures.push({
        path: new URL(response.url()).pathname.replace(/(\/(?:j|join|guest\/invites)\/)[^/]+/g, "$1[redacted]"),
        status: response.status(),
      });
    });
    page.on("request", req => {
      if (/\/api\/(?:settings|auth\/user|admin|(?:shared-|user-)?wire-catalogs)/.test(req.url())) accountRequests.push(req.url());
    });
    try {
      await page.goto(`/j/${link.token}`);
      await expect(page.getByLabel("Display name")).toBeVisible();
      await expect(page.getByText("No account is needed.", { exact: false })).toBeVisible();
      await expect(page.getByRole("button", { name: "Retry invitation" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Join as guest" })).toBeDisabled();
      await page.getByLabel("Display name").fill("   ");
      await expect(page.getByRole("button", { name: "Join as guest" })).toBeDisabled();
      await page.getByLabel("Display name").fill("Guest Casey");
      await page.getByRole("button", { name: "Join as guest" }).click();
      await expect(page).toHaveURL(new RegExp(`/session/${session.id}$`));
      await expect(page.getByTestId("text-session-name")).toHaveText(session.name);
      await expect(page.getByText("Guest: Guest Casey", { exact: true })).toBeVisible();
      const identity = await (await context.request.get("/api/guest/identity")).json();
      const headers = { "X-Guest-Identity": identity.id, Origin: new URL(baseURL!).origin };
      expect(identity.id).toMatch(/^guest_/);
      // Negative control: no client header or a foreign session cannot be
      // authorized by merely possessing a valid guest cookie.
      expect((await context.request.get(`/api/sessions/${session.id}`)).status()).toBe(409);
      expect((await context.request.get(`/api/sessions/${other.id}`, { headers })).status()).toBe(403);
      if (!mobile) {
        await page.getByTestId("tab-photo-mode").click();
        await page.getByTestId("button-quick-entry-toggle").click();
      } else await page.getByTestId("button-mobile-quick-entry-toggle").click();
      await page.getByTestId("input-aisle").fill("G");
      await page.getByTestId("input-section").fill("1");
      await page.getByTestId("input-footage").fill("123");
      const saved = page.waitForResponse(res => res.request().method() === "POST" && res.url().endsWith(`/api/sessions/${session.id}/entries`));
      await page.getByTestId("button-save-entry").click();
      expect((await saved).ok()).toBe(true);
      const entriesResponse = await context.request.get(`/api/sessions/${session.id}/entries`, { headers });
      const entries = await entriesResponse.json();
      expect(entries).toHaveLength(1); expect(entries[0].userId).toBe(identity.id);
      // Use the same editor endpoint as the visible form for durable edit
      // coverage, then confirm the rendered persisted value after reload.
      expect((await context.request.patch(`/api/entries/${entries[0].id}`, { headers, data: { footage: 456 } })).ok()).toBe(true);
      const image = await sharp({ create: { width: 48, height: 32, channels: 3, background: "#bd6a32" } }).jpeg().toBuffer();
      let lostReply = false;
      if (mobile) await page.route(`**/api/sessions/${session.id}/photos`, async route => {
        if (route.request().method() === "POST" && !lostReply) {
          const response = await route.fetch();
          if (response.ok()) { lostReply = true; await route.abort("failed"); return; }
          await route.fulfill({ response }); return;
        }
        await route.continue();
      });
      if (mobile) {
        await page.getByTestId("button-mobile-quick-entry-close").click();
        await page.getByTestId("input-mobile-aisle").fill("G");
        await page.getByTestId("input-mobile-section").fill("2");
        await page.getByTestId("input-mobile-file").setInputFiles({ name: "guest.jpg", mimeType: "image/jpeg", buffer: image });
      } else {
        await page.getByTestId("button-quick-entry-close").click();
        await page.getByTestId("input-photo-aisle").fill("G");
        await page.getByTestId("input-photo-file").setInputFiles({ name: "guest.jpg", mimeType: "image/jpeg", buffer: image });
      }
      await expect.poll(async () => {
        const res = await context.request.get(`/api/sessions/${session.id}/photos`, { headers });
        return res.ok() ? (await res.json()).length : -1;
      }, { timeout: 30_000 }).toBe(1);
      if (mobile) {
        expect(lostReply).toBe(true);
        await page.reload();
        await expect(page.getByTestId("text-session-name")).toHaveText(session.name);
        await initializeOfflineQueueSchema(page);
        await expect.poll(() => page.evaluate(() => new Promise<number>((resolve, reject) => {
          const open = indexedDB.open("reel-counter-offline");
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const database = open.result;
            const count = database.transaction("photo-queue", "readonly").objectStore("photo-queue").count();
            count.onerror = () => { database.close(); reject(count.error); };
            count.onsuccess = () => { database.close(); resolve(count.result); };
          };
        })), { timeout: 30_000 }).toBe(0);
      }
      const photos = await (await context.request.get(`/api/sessions/${session.id}/photos`, { headers })).json();
      expect(photos[0].userId).toBe(identity.id);
      expect(photos[0].uploadedBy).toBe("Guest Casey");
      expect((await context.request.get(photos[0].objectStorageKey)).ok()).toBe(true);
      const pin = await context.request.post(`/api/photos/${photos[0].id}/pins`, { headers, data: { xPercent: 25, yPercent: 40, label: "1" } });
      expect(pin.ok(), await pin.text()).toBe(true);
      expect((await context.request.patch(`/api/pins/${(await pin.json()).id}`, { headers, data: { xPercent: 30 } })).ok()).toBe(true);
      await page.reload();
      await expect(page.getByTestId("text-session-name")).toHaveText(session.name);
      await expect(page.getByText("Guest: Guest Casey", { exact: true })).toBeVisible();
      expect((await (await context.request.get("/api/guest/identity")).json()).id).toBe(identity.id);
      expect((await (await context.request.get(`/api/sessions/${session.id}/entries`, { headers })).json())[0].footage).toBe(456);
      expect(accountRequests).toEqual([]);
      if (!mobile) {
        const tooLarge = await context.request.post(`/api/uploads/direct?sessionId=${session.id}`, {
          headers, multipart: { file: { name: "oversize.jpg", mimeType: "image/jpeg", buffer: Buffer.alloc(50 * 1024 * 1024 + 1) } },
        });
        expect(tooLarge.status()).toBe(413);
      }
      // Revocation is a server boundary, not a hidden-control assertion.
      expect((await request.delete(`/api/invite-links/${link.id}`)).ok()).toBe(true);
      expect((await context.request.get(photos[0].objectStorageKey)).status()).toBe(403);
      expect((await context.request.post(`/api/sessions/${session.id}/entries`, { headers, data: { aisle: "forbidden", section: "1" } })).status()).toBe(403);
      await expect(page.getByRole("heading", { name: "Guest access unavailable" })).toBeVisible({ timeout: 15_000 });
    } catch (error) {
      await mkdir(".local/guest-browser-evidence", { recursive: true });
      await writeFile(`.local/guest-browser-evidence/${mobile ? "mobile" : "desktop"}.json`, JSON.stringify({
        recordedAt: new Date().toISOString(), text: await page.locator("body").innerText().catch(() => "Page closed"), failures,
      }, null, 2));
      throw error;
    } finally { await context.close(); }
  });
}

for (const mobile of [false, true]) {
  test(`guest retries a lost enrollment reply once without a separate retry control on ${mobile ? "mobile @mobile-image-orientation" : "desktop"}`, async ({ browser, request, baseURL }) => {
    const session = await createSessionViaApi(request, "Recoverable guest join");
    const link = await (await request.post(`/api/sessions/${session.id}/invite-links`)).json();
    const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] },
      viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 } });
    const database = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await database.connect();
    let releaseRetry!: () => void;
    const retryHeld = new Promise<void>(resolve => { releaseRetry = resolve; });
    let attempts = 0;
    try {
      const page = await context.newPage();
      await page.route(`**/api/guest/invites/${link.token}`, async route => {
        if (route.request().method() !== "POST") return route.continue();
        attempts++;
        if (attempts === 1) {
          const committed = await route.fetch();
          expect(committed.status()).toBe(200);
          // The server committed but the caller received a recoverable failure.
          await route.fulfill({ status: 503, json: { message: "Enrollment reply interrupted. Join again to check access." } });
        } else {
          await retryHeld;
          await route.continue();
        }
      });
      await page.goto(`/j/${link.token}`);
      await page.getByLabel("Display name").fill("Retry Guest");
      const join = page.getByRole("button", { name: "Join as guest", exact: true });
      await join.click();
      await expect(page.getByTestId("text-join-error")).toContainText("Enrollment reply interrupted");
      await expect(page.getByLabel("Display name")).toHaveValue("Retry Guest");
      await expect(page.getByRole("button", { name: "Retry invitation" })).toHaveCount(0);
      await expect(join).toBeEnabled();
      await join.click();
      await expect.poll(() => attempts).toBe(2);
      await expect(join).toBeDisabled();
      // Force repeated submits even though the visible button is disabled.
      await page.locator("form").evaluate(form => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      releaseRetry();
      await expect(page).toHaveURL(new RegExp(`/session/${session.id}$`));
      await expect(page.getByTestId("text-session-name")).toHaveText(session.name);
      await expect(page.getByText("Guest: Retry Guest", { exact: true })).toBeVisible();
      await expect(page.getByTestId("text-join-error")).toHaveCount(0);
      expect(attempts).toBe(2);
      const counts = (await database.query(
        `SELECT (SELECT count(*)::int FROM session_guests WHERE session_id=$1) AS guests,
          (SELECT count(*)::int FROM session_collaborators WHERE session_id=$1) AS memberships,
          (SELECT used_count FROM session_invite_links WHERE id=$2) AS uses`, [session.id, link.id],
      )).rows[0];
      expect(counts).toEqual({ guests: 1, memberships: 1, uses: 1 });
      await page.reload();
      await expect(page.getByText("Guest: Retry Guest", { exact: true })).toBeVisible();
    } finally {
      releaseRetry();
      await context.close();
      await database.end();
    }
  });
}

test("invalid invitation errors have no invitation retry control and cannot submit", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();
    let writes = 0;
    page.on("request", req => { if (req.method() === "POST" && req.url().includes("/api/guest/")) writes++; });
    await page.goto("/j/invalid");
    await expect(page.getByTestId("text-join-error")).toContainText("Invalid invitation");
    await expect(page.getByRole("button", { name: "Retry invitation" })).toHaveCount(0);
    await page.getByLabel("Display name").fill("Cannot Join");
    await expect(page.getByRole("button", { name: "Join as guest" })).toBeDisabled();
    await page.locator("form").evaluate(form => form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(writes).toBe(0);
  } finally { await context.close(); }
});

test("signed-in invitation keeps account enrollment and cannot silently create a guest", async ({ page, request, baseURL }) => {
  const session = await createSessionViaApi(request, "Account invitation compatibility");
  const link = await (await request.post(`/api/sessions/${session.id}/invite-links`)).json();
  let guestWrites = 0;
  page.on("request", req => { if (req.method() === "POST" && req.url().includes("/api/guest/")) guestWrites++; });
  await page.goto(`/j/${link.token}`);
  await expect(page).toHaveURL(new RegExp(`/session/${session.id}$`));
  await expect(page.getByTestId("text-session-name")).toHaveText(session.name);
  await expect(page.getByRole("button", { name: "Join as guest" })).toHaveCount(0);
  expect(guestWrites).toBe(0);
  const headers = { Origin: new URL(baseURL!).origin };
  expect((await request.post("/api/guest/browser", { headers })).status()).toBe(409);
  expect((await request.post(`/api/guest/invites/${link.token}`, { headers, data: { displayName: "Not a guest" } })).status()).toBe(409);
  expect((await request.get("/api/guest/identity")).status()).toBe(409);
});

test("legacy invitation is redeemed without an account; a second invitation cannot switch the active guest", async ({ browser, request, baseURL }) => {
  const session = await createSessionViaApi(request, "Legacy guest invitation");
  const other = await createSessionViaApi(request, "Other invitation");
  const link = await (await request.post(`/api/sessions/${session.id}/invite-links`)).json();
  const otherLink = await (await request.post(`/api/sessions/${other.id}/invite-links`)).json();
  // This write is to the browser runner's disposable database only, never prod.
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  const legacy = randomBytes(24).toString("hex");
  await client.connect();
  try { await client.query("UPDATE session_invite_links SET token=$1 WHERE id=$2", [legacy, link.id]); }
  finally { await client.end(); }
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  try {
    await page.goto(`/join/${legacy}`);
    await page.getByLabel("Display name").fill("Legacy Guest");
    await page.getByRole("button", { name: "Join as guest" }).click();
    await expect(page.getByTestId("text-session-name")).toHaveText(session.name);
    const first = await (await context.request.get("/api/guest/identity")).json();
    const tab = await context.newPage();
    await tab.goto(`/j/${otherLink.token}`);
    await tab.getByLabel("Display name").fill("Other Guest");
    await tab.getByRole("button", { name: "Join as guest" }).click();
    await expect(tab.getByTestId("text-join-error")).toContainText("already enrolled");
    expect((await (await context.request.get("/api/guest/identity")).json()).id).toBe(first.id);
    await page.getByRole("button", { name: "Leave guest mode", exact: true }).click();
    await expect(page).toHaveURL(new URL("/", baseURL).href);
    expect((await context.request.get("/api/guest/identity")).status()).toBe(401);
    await tab.reload();
    await expect(tab.getByLabel("Display name")).toBeVisible();
  } finally { await context.close(); }
});

test("expired browser credentials show recovery instead of sending former guests to the landing page", async ({ browser, request, baseURL }) => {
  const session = await createSessionViaApi(request, "Expired guest browser");
  const invitation = await (await request.post(`/api/sessions/${session.id}/invite-links`)).json();
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  try {
    await page.goto(`/j/${invitation.token}`);
    await page.getByLabel("Display name").fill("Expired Guest");
    await page.getByRole("button", { name: "Join as guest" }).click();
    await expect(page.getByTestId("text-session-name")).toHaveText(session.name);
    await context.clearCookies();
    await page.reload();
    await expect(page.getByRole("heading", { name: "Guest access unavailable" })).toBeVisible();
    await expect(page.getByRole("alert")).toContainText("expired");
    await page.getByRole("button", { name: "Leave guest mode", exact: true }).click();
    await expect(page).toHaveURL(new URL("/", baseURL).href);
  } finally { await context.close(); }
});
