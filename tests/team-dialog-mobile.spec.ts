import type { Locator, Page } from "@playwright/test";
import { test, expect } from "./fixtures";

const longName = `Teammate${"uninterrupted".repeat(18)}`;
const members = Array.from({ length: 18 }, (_, index) => ({
  id: 9100 + index,
  userId: `team-layout-${index}`,
  username: `${longName}${index}`,
  role: "editor",
}));
const lastId = members.at(-1)!.id;
const token = "long-invite-token".repeat(24);

// Check geometry, not visibility: visible elements can still be clipped.
async function contained(dialog: Locator) {
  return dialog.evaluate(element => {
    const box = element.getBoundingClientRect();
    return box.left >= 7 && box.top >= 7 &&
      box.right <= innerWidth - 7 && box.bottom <= innerHeight - 7 &&
      element.scrollWidth <= element.clientWidth + 1;
  });
}

async function fitsUsableArea(control: Locator, page: Page) {
  await control.scrollIntoViewIfNeeded();
  await expect(control).toBeVisible();
  const area = await page.getByTestId("team-dialog-scroll").boundingBox();
  const box = await control.boundingBox();
  expect(area).not.toBeNull();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(area!.x - 1);
  expect(box!.x + box!.width).toBeLessThanOrEqual(area!.x + area!.width + 1);
  expect(box!.y).toBeGreaterThanOrEqual(area!.y - 1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(area!.y + area!.height + 1);
}

async function setupTeam(page: Page, sessionId: number, getInviteLinks = () => [
  { id: 9901, token, isActive: true, usedCount: 12, expiresAt: "2099-01-01T00:00:00Z" },
]) {
  const mutations: string[] = [];
  const identityResponse = await page.request.get("/api/auth/user");
  expect(identityResponse.ok()).toBe(true);
  const owner = await identityResponse.json() as { id: string };
  await page.addLocatorHandler(page.getByTestId("dialog-help-onboarding"), async welcome => {
    await welcome.getByRole("button", { name: "Not now", exact: true }).click();
  });
  await page.route(`**/api/sessions/${sessionId}/collaborators**`, async route => {
    const method = route.request().method();
    if (method !== "GET") mutations.push(method);
    await route.fulfill({
      json: method === "GET"
        ? { collaborators: members, owner: { userId: owner.id } }
        : { ...members.at(-1), role: "viewer" },
    });
  });
  await page.route(`**/api/sessions/${sessionId}/invite-links`, route => route.fulfill({
    json: route.request().method() === "GET"
      ? getInviteLinks()
      : { id: 9902, token },
  }));
  await page.route("**/api/invite-links/9901", route => route.fulfill({ json: {} }));
  await page.goto(`/session/${sessionId}`);
  await page.getByTestId("button-team").click();
  await expect(page.getByTestId(`collaborator-${lastId}`)).toHaveCount(1);
  await expect.poll(() => contained(page.getByTestId("dialog-team"))).toBe(true);
  return mutations;
}

async function exerciseTeam(page: Page, mutations: string[]) {
  const dialog = page.getByTestId("dialog-team");
  const body = page.getByTestId("team-dialog-scroll");
  const close = dialog.getByRole("button", { name: "Close", exact: true });
  await expect.poll(() => body.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  await expect.poll(() => body.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);

  for (const method of ["username", "link", "email"]) {
    const tab = page.getByTestId(`tab-invite-${method}`);
    await fitsUsableArea(tab, page);
    await tab.click();
    if (method === "username") {
      const input = page.getByTestId("input-collaborator-username");
      await input.fill(longName);
      await fitsUsableArea(input, page);
      const add = page.getByTestId("button-add-collaborator");
      await fitsUsableArea(add, page);
      await add.click();
      await expect.poll(() => mutations.includes("POST")).toBe(true);
    } else if (method === "link") {
      for (const id of ["button-generate-link", "button-copy-link-9901", "button-revoke-link-9901"]) {
        const button = page.getByTestId(id);
        await fitsUsableArea(button, page);
        await button.click({ trial: true });
      }
      await expect(page.getByTestId("text-invite-url-9901")).toContainText(token);
      await expect.poll(() => contained(dialog)).toBe(true);
      await expect.poll(() => body.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    } else {
      const input = page.getByTestId("input-invite-email");
      await input.fill("team-layout@example.com");
      await fitsUsableArea(input, page);
      const send = page.getByTestId("button-send-email-invite");
      await fitsUsableArea(send, page);
      // Do not launch an external mail client in a layout recurrence test.
      await send.click({ trial: true });
    }
  }

  const role = page.getByTestId(`select-role-${lastId}`);
  await fitsUsableArea(role, page);
  await role.click();
  await page.getByRole("option", { name: "Viewer", exact: true }).click();
  await expect.poll(() => mutations.includes("PATCH")).toBe(true);
  for (const id of [`button-transfer-ownership-${lastId}`, `button-remove-collaborator-${lastId}`]) {
    const action = page.getByTestId(id);
    await fitsUsableArea(action, page);
    await action.click({ trial: true });
  }
  await page.getByTestId(`button-remove-collaborator-${lastId}`).click();
  await expect.poll(() => mutations.includes("DELETE")).toBe(true);
  await expect.poll(() => body.evaluate(el => el.scrollTop > 0)).toBe(true);
  // Scrolling the body must not move the title/close out of the viewport.
  await expect(dialog.getByRole("heading", { name: "Team Management" })).toBeInViewport({ ratio: 1 });
  await expect(close).toBeInViewport({ ratio: 1 });
  await expect.poll(() => contained(dialog)).toBe(true);
  await close.click();
  await expect(dialog).toHaveCount(0);
}

for (const viewport of [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 667, height: 375 },
  { width: 1280, height: 900 },
]) {
  test(`team popup contains long content and reachable controls at ${viewport.width}x${viewport.height}`, async ({ page, sessionId }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(viewport);
    const mutations = await setupTeam(page, sessionId);
    if (viewport.width === 1280) {
      const box = (await page.getByTestId("dialog-team").boundingBox())!;
      expect(box.width).toBeCloseTo(448, 0);
      expect(box.x + box.width / 2).toBeCloseTo(viewport.width / 2, 0);
    }
    await exerciseTeam(page, mutations);
  });
}

test("team popup responds to portrait landscape desktop resizing without reopening", async ({ page, sessionId }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await setupTeam(page, sessionId);
  const dialog = page.getByTestId("dialog-team");
  await page.getByTestId("tab-invite-link").click();
  for (const viewport of [
    { width: 667, height: 375 },
    { width: 320, height: 568 },
    { width: 1280, height: 900 },
  ]) {
    await page.setViewportSize(viewport);
    await expect.poll(() => contained(dialog)).toBe(true);
    await fitsUsableArea(page.getByTestId("button-copy-link-9901"), page);
    await fitsUsableArea(page.getByTestId(`button-remove-collaborator-${lastId}`), page);
    await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeInViewport({ ratio: 1 });
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("Email tab sends invitations in-app and refreshes the active links list", async ({ page, sessionId }) => {
  const emailRequests: Array<{ method: string; body: unknown }> = [];
  const visibleLinks = [{
    id: 9901,
    token,
    isActive: true,
    usedCount: 12,
    expiresAt: "2099-01-01T00:00:00Z",
  }];
  let inviteLinkReads = 0;
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.pathname === `/api/sessions/${sessionId}/invite-links` && request.method() === "GET") {
      inviteLinkReads++;
    }
  });
  await setupTeam(page, sessionId, () => visibleLinks);
  await expect.poll(() => inviteLinkReads).toBeGreaterThan(0);
  const readsBeforeSend = inviteLinkReads;
  await page.route(`**/api/sessions/${sessionId}/invite-links/email`, async route => {
    if (route.request().method() !== "POST") return route.continue();
    emailRequests.push({
      method: route.request().method(),
      body: route.request().postDataJSON(),
    });
    visibleLinks.unshift({
      id: 9902,
      token: "email-invite-token",
      isActive: true,
      usedCount: 0,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    });
    await route.fulfill({
      status: 201,
      json: { id: 9902, token: "email-invite-token", isActive: true, usedCount: 0 },
    });
  });

  const originalUrl = page.url();
  await page.getByTestId("tab-invite-email").click();
  await page.getByTestId("input-invite-email").fill("teammate@example.com");
  await page.getByTestId("button-send-email-invite").click();
  await expect(page.getByText("Invitation email sent", { exact: true })).toBeVisible();
  await expect(page.getByTestId("input-invite-email")).toHaveValue("");
  await expect.poll(() => inviteLinkReads).toBeGreaterThan(readsBeforeSend);
  await page.getByTestId("tab-invite-link").click();
  await expect(page.getByTestId("text-invite-url-9902")).toContainText("email-invite-token");
  expect(emailRequests).toEqual([{
    method: "POST",
    body: { email: "teammate@example.com" },
  }]);
  expect(page.url()).toBe(originalUrl);
});

test("Email tab shows validation and Gmail failures without clearing the address", async ({ page, sessionId }) => {
  await setupTeam(page, sessionId);
  await page.route(`**/api/sessions/${sessionId}/invite-links/email`, async route => {
    const email = route.request().postDataJSON().email;
    if (email === "not-an-email") {
      await route.fulfill({
        status: 400,
        json: { message: "Enter a valid email address." },
      });
      return;
    }
    await route.fulfill({
      status: 502,
      json: { message: "Gmail is not connected or cannot send mail. Reconnect the Gmail integration and try again." },
    });
  });

  await page.getByTestId("tab-invite-email").click();
  const input = page.getByTestId("input-invite-email");
  const send = page.getByTestId("button-send-email-invite");
  await input.fill("not-an-email");
  await send.click();
  await expect(page.getByText("Enter a valid email address.", { exact: true })).toBeVisible();
  await expect(input).toHaveValue("not-an-email");

  await input.fill("teammate@example.com");
  await send.click();
  await expect(page.getByText(
    "Gmail is not connected or cannot send mail. Reconnect the Gmail integration and try again.",
    { exact: true },
  )).toBeVisible();
  await expect(input).toHaveValue("teammate@example.com");
});

test("team geometry guard rejects the old full-width content-driven layout", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  // Isolated old-behavior fixture: no unsafe application-code toggle.
  await page.setContent(`<div id="old-team" style="position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);display:grid;width:100%;max-width:448px;max-height:90vh;overflow-y:auto;padding:24px;box-sizing:border-box">
    <div style="display:flex;gap:6px"><span>${longName}</span><span>editor</span></div>
    <div style="display:flex;white-space:nowrap">Editor Transfer ownership Remove teammate</div>
  </div>`);
  const old = page.locator("#old-team");
  expect(await contained(old)).toBe(false);
  expect(await old.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
});
