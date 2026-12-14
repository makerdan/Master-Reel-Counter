import { test, expect, createEntryViaApi, createSessionViaApi, uploadTestPhoto } from "./fixtures";
import { checkPdfCancelReopen } from "./pdf-cancellation-helpers";
import { exercisePdfBusyRetry } from "./pdf-capacity-helpers";
import type { Page } from "@playwright/test";
import { fulfillNativePdfDownload } from "./pdf-native-download-helpers";

async function createUnassignedDetailPhoto(
  request: Parameters<typeof createSessionViaApi>[0],
  sessionId: number,
  options: { pinLabel?: string } = {},
) {
  const parent = await uploadTestPhoto(request, sessionId);
  const detail = await uploadTestPhoto(request, sessionId);
  if (options.pinLabel) {
    const pinResponse = await request.post(`/api/photos/${parent.id}/pins`, {
      data: { xPercent: 25, yPercent: 35, label: options.pinLabel },
    });
    expect(pinResponse.ok(), await pinResponse.text()).toBe(true);
  }
  const linkResponse = await request.patch(`/api/photos/${detail.id}`, {
    data: { parentPhotoId: parent.id, isDetailShot: true },
  });
  expect(linkResponse.ok(), await linkResponse.text()).toBe(true);
  return { parent, detail };
}

async function openDashboardReset(page: Page, session: { id: number; name: string }, keyboard = false) {
  const trigger = page.getByTestId(`button-session-menu-${session.id}`);
  if (keyboard) {
    await trigger.focus();
    await trigger.press("Enter");
    await page.keyboard.press("End");
    await expect(page.getByTestId(`menu-delete-session-${session.id}`)).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(page.getByTestId(`menu-reset-session-${session.id}`)).toBeFocused();
    await page.keyboard.press("Enter");
  } else {
    await trigger.click();
    await page.getByTestId(`menu-reset-session-${session.id}`).click();
  }
  await expect(page.getByRole("alertdialog")).toHaveCount(1);
  await expect(page.getByRole("heading", {
    name: `Reset "${session.name}" to photos only?`, exact: true,
  })).toBeVisible();
  if (!keyboard) return;
  await expect(page.getByTestId("button-cancel-reset-session")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByTestId("button-confirm-reset-session")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByTestId("button-cancel-reset-session")).toBeFocused();
}

async function expectPersistedSessionStatus(
  page: Page,
  request: Parameters<typeof createSessionViaApi>[0],
  sessionId: number,
  status: "active" | "completed",
  action: () => Promise<unknown>,
) {
  const [response] = await Promise.all([
    page.waitForResponse(response =>
      new URL(response.url()).pathname === `/api/sessions/${sessionId}`
      && response.request().method() === "PATCH"),
    action(),
  ]);
  expect(response.ok(), `status change failed: ${response.status()} ${await response.text()}`).toBe(true);
  const savedResponse = await request.get(`/api/sessions/${sessionId}`);
  expect(savedResponse.ok()).toBe(true);
  const saved = await savedResponse.json();
  expect(saved.status).toBe(status);
  if (status === "completed") expect(saved.completedAt).toEqual(expect.any(String));
  else expect(saved.completedAt).toBeNull();
  await expect(page.getByTestId(`badge-session-status-${sessionId}`)).toHaveText(status);
  // A fast response can beat the dropdown's closing animation. Finish that
  // transition before the next action attempts to reopen the same menu.
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByTestId(`button-session-menu-${sessionId}`)).toHaveAttribute("aria-expanded", "false");
}

async function expectDashboardResetReleased(page: Page, sessionId: number, documentOrigin: number) {
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  // Observe lock cleanup without altering body styles or forcing pointer input.
  await expect.poll(() => page.evaluate(() => ({
    bodyPointerEvents: getComputedStyle(document.body).pointerEvents,
    closedOverlays: document.querySelectorAll('.fixed.inset-0[data-state="closed"]').length,
    menus: document.querySelectorAll('[role="menu"]').length,
  })), "closed reset must release the dropdown/dialog modal locks").toEqual({
    bodyPointerEvents: "auto", closedOverlays: 0, menus: 0,
  });
  await page.keyboard.press("Tab");
  await expect.poll(() => page.evaluate(() =>
    document.activeElement !== document.body && document.activeElement !== document.documentElement,
  )).toBe(true);
  await page.getByTestId(`card-session-${sessionId}`).click();
  await expect(page).toHaveURL(`/session/${sessionId}`);
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentOrigin);
  await page.getByTestId("button-back").click();
  await expect(page.getByTestId("text-dashboard-title")).toBeVisible();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentOrigin);
}

for (const exit of ["success", "cancel", "escape", "failure"] as const) {
  test(`Dashboard reset releases input after ${exit}`, async ({ page, request }, testInfo) => {
    const session = await createSessionViaApi(request, `Dashboard reset ${exit} ${Date.now()}`);
    const other = await createSessionViaApi(request, `Dashboard reset other ${Date.now()}`);
    // Exercise a meaningful reset, not the separate unchanged-list invalidation path.
    if (exit === "success") await createEntryViaApi(request, session.id);
    const resetRequests: string[] = [];
    page.on("request", (req) => {
      if (req.method() === "POST" && /\/api\/sessions\/\d+\/reset-to-photos$/.test(new URL(req.url()).pathname)) {
        resetRequests.push(new URL(req.url()).pathname);
      }
    });
    if (exit === "failure") {
      await page.route(`**/api/sessions/${session.id}/reset-to-photos`, (route) => route.fulfill({
        status: 503, contentType: "application/json",
        body: JSON.stringify({ message: "Controlled disposable reset failure" }),
      }));
    }

    await page.goto("/");
    const documentOrigin = await page.evaluate(() => performance.timeOrigin);
    await openDashboardReset(page, session, exit === "escape");
    if (exit === "escape") {
      await page.keyboard.press("Escape");
    } else if (exit === "cancel") {
      await page.getByTestId("button-cancel-reset-session").click();
    } else {
      const response = page.waitForResponse((res) =>
        new URL(res.url()).pathname === `/api/sessions/${session.id}/reset-to-photos`
        && res.request().method() === "POST");
      await page.getByTestId("button-confirm-reset-session").click();
      expect((await response).status()).toBe(exit === "failure" ? 503 : 200);
      await expect(page.getByText(
        exit === "failure" ? "Failed to reset session" : "Session reset to photos only",
        { exact: true },
      )).toBeVisible();
    }
    try {
      await expectDashboardResetReleased(page, other.id, documentOrigin);
      await expectDashboardResetReleased(page, session.id, documentOrigin);
      expect(resetRequests).toEqual(exit === "cancel" || exit === "escape"
        ? [] : [`/api/sessions/${session.id}/reset-to-photos`]);
    } finally {
      // Identity-free diagnostics also establish the old transition's residual lock.
      await testInfo.attach("reset-modal-lifecycle", {
        contentType: "application/json",
        body: JSON.stringify(await page.evaluate(() => ({
          bodyPointerEvents: getComputedStyle(document.body).pointerEvents,
          inlinePointerEvents: document.body.style.pointerEvents,
          dialogs: document.querySelectorAll('[role="alertdialog"]').length,
          menus: document.querySelectorAll('[role="menu"]').length,
          closedOverlays: document.querySelectorAll('.fixed.inset-0[data-state="closed"]').length,
          focusedTag: document.activeElement?.tagName,
        }))),
      });
    }
  });
}

test("Dashboard reset repeated cancel and reopen keeps both session menus usable", async ({ page, request }) => {
  const sessions = [
    await createSessionViaApi(request, `Dashboard reset repeat A ${Date.now()}`),
    await createSessionViaApi(request, `Dashboard reset repeat B ${Date.now()}`),
  ];
  let resetRequests = 0;
  page.on("request", (req) => {
    if (req.method() === "POST" && /\/reset-to-photos$/.test(new URL(req.url()).pathname)) resetRequests++;
  });
  await page.goto("/");
  const documentOrigin = await page.evaluate(() => performance.timeOrigin);
  for (const keyboard of [false, true, false]) {
    for (const session of sessions) {
      await openDashboardReset(page, session, keyboard);
      if (keyboard) await page.keyboard.press("Escape");
      else await page.getByTestId("button-cancel-reset-session").click();
      await expectDashboardResetReleased(page, sessions.find((s) => s.id !== session.id)!.id, documentOrigin);
    }
  }
  expect(resetRequests).toBe(0);
});

for (const exploded of [false, true]) {
  test(`Dashboard PDF busy retry generates only the selected quality (${exploded ? "exploded" : "standard"})`, async ({ page, request }) => {
    const session = await createSessionViaApi(request, `Dashboard PDF busy retry ${Date.now()}`);
    await exercisePdfBusyRetry(page, session.id, true, exploded);
  });
}

test("Dashboard PDF cancellation fences late starts and progress after reopening", async ({ page, request }) => {
  const session = await createSessionViaApi(request, `Cancel PDF dashboard ${Date.now()}`);
  await checkPdfCancelReopen(page, session.id, "dashboard");
});

test.describe("dashboard session actions", () => {
  test("shows session validation beside fields but keeps service failures generic", async ({
    page,
  }) => {
    let postCount = 0;
    await page.route("**/api/sessions", async (route) => {
      if (route.request().method() !== "POST") {
        await route.fallback();
        return;
      }
      postCount += 1;
      if (postCount === 1) {
        await route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({
            code: "SESSION_VALIDATION_ERROR",
            errors: {
              name: ["Session name must be 500 characters or fewer"],
              location: ["Location must be text"],
            },
            formErrors: [],
          }),
        });
        return;
      }
      if (postCount === 2) {
        await route.fulfill({
          status: 503,
          contentType: "application/json",
          body: JSON.stringify({ message: "temporary service failure" }),
        });
        return;
      }
      await route.abort();
    });

    await page.goto("/");
    await page.getByTestId("button-new-session").click();
    const name = page.getByTestId("input-session-name");
    const location = page.getByTestId("input-session-location");
    await name.fill("A session");
    await location.fill("Dock 4");
    await page.getByTestId("button-create-session").click();

    await expect(page.getByText("Session name must be 500 characters or fewer")).toBeVisible();
    await expect(page.getByText("Location must be text")).toBeVisible();
    await expect(name).toHaveAttribute("aria-invalid", "true");
    await expect(location).toHaveAttribute("aria-invalid", "true");
    await expect(name).toHaveAttribute("aria-describedby", "session-name-error");
    await expect(location).toHaveAttribute("aria-describedby", "session-location-error");

    await name.fill("Corrected name");
    await expect(page.getByText("Session name must be 500 characters or fewer")).toHaveCount(0);
    await expect(page.getByText("Location must be text")).toHaveCount(0);
    await expect(name).toHaveAttribute("aria-invalid", "false");
    await expect(location).toHaveAttribute("aria-invalid", "false");

    await page.getByTestId("button-create-session").click();
    await expect(page.getByText("Failed to create session", { exact: true })).toBeVisible();
    await expect(name).toHaveAttribute("aria-invalid", "false");
    await expect(location).toHaveAttribute("aria-invalid", "false");

    await page.getByTestId("button-create-session").click();
    await expect(page.getByText("Failed to create session", { exact: true })).toBeVisible();
    await expect(name).toHaveAttribute("aria-invalid", "false");
    await expect(location).toHaveAttribute("aria-invalid", "false");
    expect(postCount).toBe(3);
  });

  test("bulk completion reviews and completes every selected session", async ({ page, request }) => {
    const session = await createSessionViaApi(request, `Dashboard bulk ${Date.now()}`);
    const secondSession = await createSessionViaApi(request, `Dashboard bulk second ${Date.now()}`);
    const { detail } = await createUnassignedDetailPhoto(request, session.id);
    const { detail: secondDetail } = await createUnassignedDetailPhoto(request, secondSession.id);

    await page.goto("/");
    await expect(page.getByTestId(`card-session-${session.id}`)).toBeVisible();
    await expect(page.getByTestId(`card-session-${secondSession.id}`)).toBeVisible();
    await page.getByTestId(`checkbox-select-session-${session.id}`).click();
    await page.getByTestId(`checkbox-select-session-${secondSession.id}`).click();
    await expect(page.getByTestId("bulk-action-bar")).toBeVisible();
    await page.getByTestId("button-bulk-complete").click();

    await expect(page.getByTestId("dialog-detail-photo-review")).toBeVisible();
    await expect(page.getByTestId(`detail-photo-review-item-${detail.id}`)).toBeVisible();
    await expect(page.getByTestId(`detail-photo-review-item-${secondDetail.id}`)).toBeVisible();
    await page.getByTestId(`button-review-leave-unassigned-${detail.id}`).click();
    await page.getByTestId(`button-review-leave-unassigned-${secondDetail.id}`).click();
    await expect(page.getByTestId(`detail-photo-review-item-${detail.id}`)).toHaveCount(0);
    await expect(page.getByTestId(`detail-photo-review-item-${secondDetail.id}`)).toHaveCount(0);
    await page.getByTestId("button-confirm-detail-photo-review").click();
    await expect(page.getByTestId(`badge-session-status-${session.id}`)).toHaveText("completed");
    await expect(page.getByTestId(`badge-session-status-${secondSession.id}`)).toHaveText("completed");
    await expect(page.getByTestId("bulk-action-bar")).toHaveCount(0);
  });

  test("individual completion honors a saved unassigned photo decision after reload and reopen", async ({ page, request }) => {
    const session = await createSessionViaApi(request, `Dashboard detail completion ${Date.now()}`);
    const { detail } = await createUnassignedDetailPhoto(request, session.id);

    await page.goto("/");
    await page.getByTestId(`button-session-menu-${session.id}`).click();
    await page.getByTestId(`menu-toggle-status-${session.id}`).click();
    await expect(page.getByTestId(`detail-photo-review-item-${detail.id}`)).toBeVisible();
    await page.getByTestId(`button-review-leave-unassigned-${detail.id}`).click();
    await expect(page.getByTestId(`detail-photo-review-item-${detail.id}`)).toHaveCount(0);
    await expectPersistedSessionStatus(page, request, session.id, "completed", () =>
      page.getByTestId("button-confirm-detail-photo-review").click());

    await page.reload();
    await page.getByTestId(`button-session-menu-${session.id}`).click();
    const reopened = page.waitForResponse(response =>
      response.request().method() === "PATCH"
      && new URL(response.url()).pathname === `/api/sessions/${session.id}`);
    const refreshed = page.waitForResponse(response =>
      response.request().method() === "GET"
      && new URL(response.url()).pathname === "/api/sessions");
    await expectPersistedSessionStatus(page, request, session.id, "active", () =>
      page.getByTestId(`menu-toggle-status-${session.id}`).click());
    expect((await reopened).ok()).toBe(true);
    await refreshed;
    // The status refetch can finish before Radix has released its closing menu.
    // Observe completion of that lifecycle before opening the same menu again.
    await expect.poll(() => page.evaluate(() => ({
      pointerEvents: getComputedStyle(document.body).pointerEvents,
      menus: document.querySelectorAll('[role="menu"]').length,
      closingOverlays: document.querySelectorAll('.fixed.inset-0[data-state="closed"]').length,
    }))).toEqual({ pointerEvents: "auto", menus: 0, closingOverlays: 0 });
    await page.getByTestId(`button-session-menu-${session.id}`).click();
    await expectPersistedSessionStatus(page, request, session.id, "completed", () =>
      page.getByTestId(`menu-toggle-status-${session.id}`).click());
    await expect(page.getByTestId("dialog-detail-photo-review")).toHaveCount(0);
    await expect(page.getByTestId(`badge-session-status-${session.id}`)).toHaveText("completed");
  });

  test("sessions without unresolved detail photos complete without a review prompt", async ({ page, request }) => {
    const session = await createSessionViaApi(request, `Dashboard no detail review ${Date.now()}`);

    await page.goto("/");
    await page.getByTestId(`button-session-menu-${session.id}`).click();
    const completion = page.waitForResponse(response =>
      response.request().method() === "PATCH"
      && new URL(response.url()).pathname === `/api/sessions/${session.id}`);
    await expectPersistedSessionStatus(page, request, session.id, "completed", () =>
      page.getByTestId(`menu-toggle-status-${session.id}`).click());
    const response = await completion;
    expect(response.ok(), `session completion ${response.status()}: ${await response.text()}`).toBe(true);

    await expect(page.getByTestId("dialog-detail-photo-review")).toHaveCount(0);
    await expect(page.getByTestId(`badge-session-status-${session.id}`)).toHaveText("completed");
  });

  test("completion remains possible while a linked photo is still unresolved", async ({ page, request }) => {
    const session = await createSessionViaApi(request, `Dashboard unresolved completion ${Date.now()}`);
    const { detail } = await createUnassignedDetailPhoto(request, session.id);

    await page.goto("/");
    await page.getByTestId(`button-session-menu-${session.id}`).click();
    await page.getByTestId(`menu-toggle-status-${session.id}`).click();
    await expect(page.getByTestId(`detail-photo-review-item-${detail.id}`)).toBeVisible();
    await expectPersistedSessionStatus(page, request, session.id, "completed", () =>
      page.getByTestId("button-complete-with-unresolved-detail-photos").click());

    await expect(page.getByTestId("dialog-detail-photo-review")).toHaveCount(0);
    await expect(page.getByTestId(`badge-session-status-${session.id}`)).toHaveText("completed");
  });

  test("completion review opens the existing editor to assign a detail photo pin", async ({ page, request }) => {
    const session = await createSessionViaApi(request, `Dashboard assign detail pin ${Date.now()}`);
    const { parent, detail } = await createUnassignedDetailPhoto(request, session.id, { pinLabel: "035" });

    await page.goto("/");
    await page.getByTestId(`button-session-menu-${session.id}`).click();
    await page.getByTestId(`menu-toggle-status-${session.id}`).click();
    await expect(page.getByTestId(`detail-photo-review-item-${detail.id}`)).toBeVisible();
    await page.getByTestId(`button-review-assign-pin-${detail.id}`).click();

    await expect(page).toHaveURL(new RegExp(`/session/${session.id}\\?tab=strip&linkPhotoId=${detail.id}`));
    await expect(page.getByTestId(`button-strip-confirm-link-${detail.id}`)).toBeVisible();
    await page.getByTestId(`select-strip-pin-${detail.id}`).selectOption("035");
    await page.getByTestId(`button-strip-confirm-link-${detail.id}`).click();
    await expect(page.getByTestId(`badge-link-info-${detail.id}`)).toHaveText("Detail of P035");
    await expect(page.getByTestId(`badge-link-info-${detail.id}`)).toHaveAttribute("title", /Pin P035$/);
    const photosResponse = await request.get(`/api/sessions/${session.id}/photos`);
    expect(photosResponse.ok()).toBe(true);
    expect(await photosResponse.json()).toContainEqual(expect.objectContaining({
      id: detail.id, parentPhotoId: parent.id, linkedPinLabel: "035",
    }));

    await page.getByTestId("button-back").click();
    await expect(page.getByTestId("text-dashboard-title")).toBeVisible();
    await page.getByTestId(`button-session-menu-${session.id}`).click();
    await expectPersistedSessionStatus(page, request, session.id, "completed", () =>
      page.getByTestId(`menu-toggle-status-${session.id}`).click());
    await expect(page.getByTestId("dialog-detail-photo-review")).toHaveCount(0);
    await expect(page.getByTestId(`badge-session-status-${session.id}`)).toHaveText("completed");
  });

  test("Photos Reel child link picker supports Alternate View preset with and without a pin", async ({
    page,
    request,
  }) => {
    const session = await createSessionViaApi(request, `Photos Reel Alternate View ${Date.now()}`);
    const parent = await uploadTestPhoto(request, session.id);
    const childNoPin = await uploadTestPhoto(request, session.id);
    const childWithPin = await uploadTestPhoto(request, session.id);
    const pinResponse = await request.post(`/api/photos/${parent.id}/pins`, {
      data: { xPercent: 25, yPercent: 35, label: "035" },
    });
    expect(pinResponse.ok(), await pinResponse.text()).toBe(true);

    await page.goto(`/session/${session.id}?tab=strip`);

    // Link without a pin using the "Alternate View" preset
    await page.getByTestId(`button-strip-link-${childNoPin.id}`).click();
    await page.getByTestId(`select-strip-link-${childNoPin.id}`).selectOption(String(parent.id));
    const reasonSelectNoPin = page.getByTestId(`select-strip-reason-${childNoPin.id}`);
    await expect(reasonSelectNoPin.locator("option")).toHaveText([
      "No reason",
      "Close-up",
      "Re-shoot for flag",
      "Better tag visibility",
      "Alternate View",
      "Custom…",
    ]);
    await reasonSelectNoPin.selectOption("Alternate View");
    await page.getByTestId(`button-strip-confirm-link-${childNoPin.id}`).click();
    await expect(page.getByTestId(`badge-link-info-${childNoPin.id}`)).toHaveText("Alternate View");
    await expect(page.getByTestId(`badge-link-info-${childNoPin.id}`)).toHaveAttribute("title", /\(Alternate View\)$/);
    await expect(page.getByTestId(`text-link-reason-${childNoPin.id}`)).toHaveText("Alternate View");

    // Link with a pin using the "Alternate View" preset
    await page.getByTestId(`button-strip-link-${childWithPin.id}`).click();
    await page.getByTestId(`select-strip-link-${childWithPin.id}`).selectOption(String(parent.id));
    await page.getByTestId(`select-strip-pin-${childWithPin.id}`).selectOption("035");
    await page.getByTestId(`select-strip-reason-${childWithPin.id}`).selectOption("Alternate View");
    await page.getByTestId(`button-strip-confirm-link-${childWithPin.id}`).click();
    await expect(page.getByTestId(`badge-link-info-${childWithPin.id}`)).toHaveText("Alternate View · P035");
    await expect(page.getByTestId(`badge-link-info-${childWithPin.id}`)).toHaveAttribute("title", /\(Alternate View\) · Pin P035$/);
    await expect(page.getByTestId(`text-link-reason-${childWithPin.id}`)).toHaveText("Alternate View · Pin P035");

    // Reload and verify persistence without duplicating "Alternate View" as a custom reason
    await page.reload();
    await expect(page.getByTestId(`badge-link-info-${childNoPin.id}`)).toHaveText("Alternate View");
    await expect(page.getByTestId(`text-link-reason-${childNoPin.id}`)).toHaveText("Alternate View");
    await expect(page.getByTestId(`badge-link-info-${childWithPin.id}`)).toHaveText("Alternate View · P035");
    await expect(page.getByTestId(`text-link-reason-${childWithPin.id}`)).toHaveText("Alternate View · Pin P035");

    await page.getByTestId(`button-strip-edit-link-${childWithPin.id}`).click();
    const reopenedReasonSelect = page.getByTestId(`select-strip-reason-${childWithPin.id}`);
    await expect(reopenedReasonSelect).toHaveValue("Alternate View");
    await expect(reopenedReasonSelect.locator("option")).toHaveText([
      "No reason",
      "Close-up",
      "Re-shoot for flag",
      "Better tag visibility",
      "Alternate View",
      "Custom…",
    ]);

    const photosResponse = await request.get(`/api/sessions/${session.id}/photos`);
    expect(photosResponse.ok()).toBe(true);
    const savedPhotos = await photosResponse.json();
    expect(savedPhotos).toContainEqual(expect.objectContaining({
      id: childNoPin.id, parentPhotoId: parent.id, linkReason: "Alternate View", linkedPinLabel: null,
    }));
    expect(savedPhotos).toContainEqual(expect.objectContaining({
      id: childWithPin.id, parentPhotoId: parent.id, linkReason: "Alternate View", linkedPinLabel: "035",
    }));
  });

  test("cancelling link edits restores saved details and custom reasons survive reload", async ({
    page,
    request,
  }) => {
    const session = await createSessionViaApi(request, `Photos Reel preserve link edit ${Date.now()}`);
    const parent = await uploadTestPhoto(request, session.id);
    const detail = await uploadTestPhoto(request, session.id);
    const pinResponse = await request.post(`/api/photos/${parent.id}/pins`, {
      data: { xPercent: 25, yPercent: 35, label: "035" },
    });
    expect(pinResponse.ok(), await pinResponse.text()).toBe(true);

    await page.goto(`/session/${session.id}?tab=strip`);
    await page.getByTestId(`button-strip-link-${detail.id}`).click();
    await page.getByTestId(`select-strip-link-${detail.id}`).selectOption(String(parent.id));
    await page.getByTestId(`select-strip-pin-${detail.id}`).selectOption("035");
    const reasonSelect = page.getByTestId(`select-strip-reason-${detail.id}`);
    await reasonSelect.selectOption("__custom__");
    await page.getByTestId(`input-strip-custom-reason-${detail.id}`).fill("Inspection note");
    await page.getByTestId(`button-strip-confirm-link-${detail.id}`).click();

    const badge = page.getByTestId(`badge-link-info-${detail.id}`);
    await expect(badge).toHaveText("Inspection note · P035");
    await expect(badge).toHaveAttribute("title", /\(Inspection note\) · Pin P035$/);
    await expect(page.getByTestId(`text-link-reason-${detail.id}`)).toHaveText("Inspection note · Pin P035");
    await page.reload();

    await page.getByTestId(`button-strip-edit-link-${detail.id}`).click();
    const reloadedReasonSelect = page.getByTestId(`select-strip-reason-${detail.id}`);
    await expect(reloadedReasonSelect).toHaveValue("Inspection note");
    await expect(reloadedReasonSelect.locator("option")).toContainText(["Inspection note"]);
    await page.getByTestId(`select-strip-pin-${detail.id}`).selectOption("");
    await reloadedReasonSelect.selectOption("Close-up");
    await page.getByTestId(`button-strip-cancel-link-${detail.id}`).click();

    await expect(badge).toHaveText("Inspection note · P035");
    await expect(badge).toHaveAttribute("title", /\(Inspection note\) · Pin P035$/);
    await expect(page.getByTestId(`text-link-reason-${detail.id}`)).toHaveText("Inspection note · Pin P035");
    let photosResponse = await request.get(`/api/sessions/${session.id}/photos`);
    expect(photosResponse.ok()).toBe(true);
    let savedPhotos = await photosResponse.json();
    expect(savedPhotos).toContainEqual(expect.objectContaining({
      id: detail.id, parentPhotoId: parent.id, linkReason: "Inspection note", linkedPinLabel: "035",
    }));

    await page.getByTestId(`button-strip-edit-link-${detail.id}`).click();
    await expect(page.getByTestId(`select-strip-reason-${detail.id}`)).toHaveValue("Inspection note");
    await page.getByTestId(`button-strip-confirm-link-${detail.id}`).click();
    await expect(page.getByTestId(`badge-link-info-${detail.id}`)).toHaveText("Inspection note · P035");
    photosResponse = await request.get(`/api/sessions/${session.id}/photos`);
    expect(photosResponse.ok()).toBe(true);
    savedPhotos = await photosResponse.json();
    expect(savedPhotos).toContainEqual(expect.objectContaining({
      id: detail.id, parentPhotoId: parent.id, linkReason: "Inspection note", linkedPinLabel: "035",
    }));
  });

  test("Photos Reel syncs link badge, tooltip, and editor on live photo updates without overwriting open drafts", async ({
    page,
    request,
  }) => {
    const session = await createSessionViaApi(request, `Photos Reel live link sync ${Date.now()}`);
    const parent = await uploadTestPhoto(request, session.id);
    const detail = await uploadTestPhoto(request, session.id);
    for (const label of ["035", "042"]) {
      const pinResponse = await request.post(`/api/photos/${parent.id}/pins`, {
        data: { xPercent: 25, yPercent: 35, label },
      });
      expect(pinResponse.ok(), await pinResponse.text()).toBe(true);
    }
    const initialLink = await request.patch(`/api/photos/${detail.id}`, {
      data: {
        parentPhotoId: parent.id,
        isDetailShot: true,
        linkReason: "Close-up",
        linkedPinLabel: "035",
      },
    });
    expect(initialLink.ok(), await initialLink.text()).toBe(true);

    const joinedWs = new Promise<void>((resolve) => {
      page.on("websocket", (ws) => {
        ws.on("framereceived", (event) => {
          if (typeof event.payload === "string" && event.payload.includes('"type":"joined"')) {
            resolve();
          }
        });
      });
    });

    await page.goto(`/session/${session.id}?tab=strip`);
    const badge = page.getByTestId(`badge-link-info-${detail.id}`);
    await expect(badge).toHaveText("Close-up of P035");
    await expect(badge).toHaveAttribute("title", /\(Close-up\) · Pin P035$/);
    await expect(page.getByTestId(`text-link-reason-${detail.id}`)).toHaveText("Close-up · Pin P035");
    await joinedWs;

    const firstRefresh = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().endsWith(`/api/sessions/${session.id}/photos`) &&
        res.status() === 200,
    );
    const externalEdit = await request.patch(`/api/photos/${detail.id}`, {
      data: {
        linkReason: "Alternate View",
        linkedPinLabel: "042",
      },
    });
    expect(externalEdit.ok(), await externalEdit.text()).toBe(true);
    await firstRefresh;

    await expect(badge).toHaveText("Alternate View · P042");
    await expect(badge).toHaveAttribute("title", /\(Alternate View\) · Pin P042$/);
    await expect(page.getByTestId(`text-link-reason-${detail.id}`)).toHaveText("Alternate View · Pin P042");

    await page.getByTestId(`button-strip-edit-link-${detail.id}`).click();
    const pinSelect = page.getByTestId(`select-strip-pin-${detail.id}`);
    const reasonSelect = page.getByTestId(`select-strip-reason-${detail.id}`);
    await expect(pinSelect).toHaveValue("042");
    await expect(reasonSelect).toHaveValue("Alternate View");

    // External update while Edit link is open must not overwrite the local draft.
    await reasonSelect.selectOption("Re-shoot for flag");
    const secondRefresh = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().endsWith(`/api/sessions/${session.id}/photos`) &&
        res.status() === 200,
    );
    const concurrentEdit = await request.patch(`/api/photos/${detail.id}`, {
      data: {
        linkReason: "Better tag visibility",
        linkedPinLabel: "035",
      },
    });
    expect(concurrentEdit.ok(), await concurrentEdit.text()).toBe(true);
    await secondRefresh;

    await expect(reasonSelect).toHaveValue("Re-shoot for flag");
    await expect(pinSelect).toHaveValue("042");

    // Cancelling the open draft restores the latest persisted server values.
    await page.getByTestId(`button-strip-cancel-link-${detail.id}`).click();
    await expect(badge).toHaveText("Tag visibility · P035");
    await expect(badge).toHaveAttribute("title", /\(Better tag visibility\) · Pin P035$/);
    await expect(page.getByTestId(`text-link-reason-${detail.id}`)).toHaveText("Better tag visibility · Pin P035");

    // External unlink while closed removes the badge and restores the Link button without reloading.
    const thirdRefresh = page.waitForResponse(
      (res) =>
        res.request().method() === "GET" &&
        res.url().endsWith(`/api/sessions/${session.id}/photos`) &&
        res.status() === 200,
    );
    const externalUnlink = await request.patch(`/api/photos/${detail.id}`, {
      data: {
        parentPhotoId: null,
        isDetailShot: false,
        linkReason: null,
        linkedPinLabel: null,
      },
    });
    expect(externalUnlink.ok(), await externalUnlink.text()).toBe(true);
    await thirdRefresh;

    await expect(badge).toBeHidden();
    await expect(page.getByTestId(`button-strip-link-${detail.id}`)).toBeVisible();
  });

  test("inline rename can be cancelled without changing the session", async ({ page, request }) => {
    const session = await createSessionViaApi(request, `Dashboard inline rename cancel ${Date.now()}`);

    await page.goto("/");
    await expect(page.getByTestId(`card-session-${session.id}`)).toBeVisible();
    await page.getByTestId(`btn-rename-hint-${session.id}`).click();

    const renameInput = page.getByTestId(`input-inline-rename-${session.id}`);
    await expect(renameInput).toBeFocused();
    await renameInput.fill(`${session.name} unsaved`);
    await renameInput.press("Escape");

    await expect(page.getByTestId(`text-session-name-${session.id}`)).toHaveText(session.name);
    await expect(page).toHaveURL("/");
  });

  test("cancelling dashboard PDF quality selection stops progress polling", async ({
    page,
    request,
  }) => {
    const session = await createSessionViaApi(request, `Dashboard PDF cancel ${Date.now()}`);
    let progressRequests = 0;
    const startUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/start\\?.*`);
    const generateUrl = new RegExp(`/api/sessions/${session.id}/export/pdf\\?.*`);
    const progressUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/progress/.*`);

    await page.route(startUrl, async (route) => {
      const quality = new URL(route.request().url()).searchParams.get("quality");
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ jobId: `dashboard-${quality}-job` }),
      });
    });
    await page.route(generateUrl, async (route) => {
      await route.fulfill({ status: 200, body: "" });
    });
    await page.route(progressUrl, async (route) => {
      progressRequests += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ done: 0, total: 1, complete: false }),
      });
    });

    await page.goto("/");
    await page.getByTestId(`button-session-menu-${session.id}`).click();
    await page.getByTestId(`menu-export-session-${session.id}`).click();
    await page.getByTestId(`menu-export-pdf-${session.id}`).click();
    await expect(page.getByTestId("button-dashboard-pdf-quality-full")).toBeVisible();
    await page.getByTestId("button-dashboard-pdf-quality-standard").click();
    await page.getByTestId("button-dashboard-pdf-quality-cancel").click();

    await expect(page.getByTestId("button-dashboard-pdf-quality-confirm")).toHaveCount(0);
    expect(progressRequests).toBe(0);
  });

  test("dashboard offers Exploded PDF and starts the dedicated export job", async ({
    page,
    request,
  }) => {
    const session = await createSessionViaApi(request, `Dashboard exploded PDF ${Date.now()}`);
    const startCalls: string[] = [];
    const generationCalls: string[] = [];
    const startUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/exploded/start\\?.*`);
    const generationUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/exploded\\?.*`);
    const progressUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/progress/.*`);
    const downloadUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/download/.*`);

    await page.route(startUrl, async (route) => {
      const quality = new URL(route.request().url()).searchParams.get("quality") ?? "standard";
      startCalls.push(quality);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ jobId: `dashboard-exploded-${quality}` }),
      });
    });
    await page.route(generationUrl, async (route) => {
      generationCalls.push(route.request().url());
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ started: true }) });
    });
    await page.route(progressUrl, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ done: 1, total: 1, complete: true }),
      });
    });
    await page.route(downloadUrl, async (route) => {
      await fulfillNativePdfDownload(page, route);
    });

    await page.goto("/");
    await page.getByTestId(`button-session-menu-${session.id}`).click();
    await page.getByTestId(`menu-export-session-${session.id}`).click();
    await page.getByTestId(`menu-export-pdf-exploded-${session.id}`).click();
    await expect(page.getByRole("heading", { name: "Exploded PDF Export Quality" })).toBeVisible();

    const downloadPromise = page.waitForEvent("download", { timeout: 15_000 });
    await page.getByTestId("button-dashboard-pdf-quality-standard").click();
    await page.getByTestId("button-dashboard-pdf-quality-confirm").click();
    expect((await downloadPromise).suggestedFilename()).toMatch(/Exploded.*\.pdf$/);
    await expect.poll(() => startCalls).toEqual(["standard"]);
    expect(generationCalls).toHaveLength(1);
    expect(generationCalls.every((url) => new URL(url).pathname.endsWith("/export/pdf/exploded"))).toBe(true);
  });

  test("dashboard PDF failures show allowlisted reasons and retry with a fresh job", async ({
    page,
    request,
  }) => {
    const session = await createSessionViaApi(request, `Dashboard PDF safe failures ${Date.now()}`);
    const startCounts = { full: 0, standard: 0 };
    const sentinel = "/private/reports/export-secret.pem api_key=PDF_PRIVATE_SENTINEL_7f8c";
    const startUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/start\\?.*`);
    const generateUrl = new RegExp(`/api/sessions/${session.id}/export/pdf\\?.*`);
    const progressUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/progress/.*`);
    const downloadUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/download/.*`);

    await page.addInitScript(() => localStorage.setItem("pdfExportQuality", "full"));
    await page.route(startUrl, async (route) => {
      const quality = new URL(route.request().url()).searchParams.get("quality") as "full" | "standard";
      startCounts[quality] += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ jobId: `dashboard-safe-${quality}-${startCounts[quality]}` }),
      });
    });
    await page.route(generateUrl, async (route) => {
      await route.fulfill({ status: 200, body: "" });
    });
    await page.route(progressUrl, async (route) => {
      const jobId = new URL(route.request().url()).pathname.split("/").at(-1)!;
      if (jobId === "dashboard-safe-full-1") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            done: 1,
            total: 1,
            complete: true,
            failure: { code: "UNRECOGNIZED_PRIVATE_FAILURE", message: sentinel },
          }),
        });
        return;
      }
      if (jobId === "dashboard-safe-full-2") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            done: 1,
            total: 1,
            complete: true,
            failure: { code: "PHOTO_UNAVAILABLE", message: sentinel, photoId: 2718 },
          }),
        });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ done: 1, total: 1, complete: true, failure: null }),
      });
    });
    await page.route(downloadUrl, async (route) => {
      expect(new URL(route.request().url()).pathname).toContain("dashboard-safe-full-3");
      await fulfillNativePdfDownload(page, route);
    });

    await page.goto("/");
    await page.getByTestId(`button-session-menu-${session.id}`).click();
    await page.getByTestId(`menu-export-session-${session.id}`).click();
    await page.getByTestId(`menu-export-pdf-${session.id}`).click();
    await page.getByTestId("button-dashboard-pdf-quality-confirm").click();

    await expect(page.getByText("PDF Export Failed", { exact: true })).toBeVisible();
    await expect(page.getByText(
      "PDF export failed. Please try again. If the problem persists, contact support.",
      { exact: true },
    )).toBeVisible();
    await expect(page.locator("body")).not.toContainText(sentinel);
    await page.getByRole("button", { name: "Try Again" }).click();
    await expect(page.getByTestId("button-dashboard-pdf-quality-confirm")).toBeVisible();
    expect(startCounts.full).toBe(1);
    await page.getByTestId("button-dashboard-pdf-quality-confirm").click();

    await expect(page.getByText(
      "Could not load report photo 2718. Retry the export; if it still fails, replace or remove that photo before exporting.",
      { exact: true },
    )).toBeVisible();
    await expect(page.locator("body")).not.toContainText(sentinel);
    await page.getByRole("button", { name: "Try Again" }).click();
    await expect(page.getByTestId("button-dashboard-pdf-quality-confirm")).toBeVisible();
    expect(startCounts.full).toBe(2);

    const downloadPromise = page.waitForEvent("download");
    await page.getByTestId("button-dashboard-pdf-quality-confirm").click();
    expect((await downloadPromise).suggestedFilename()).toMatch(/\.pdf$/i);
    expect(startCounts.full).toBe(3);
    await expect(page.locator("body")).not.toContainText(sentinel);
  });

  test("retrying an interrupted dashboard PDF export starts a fresh export", async ({
    page,
    request,
  }) => {
    const session = await createSessionViaApi(request, `Dashboard PDF retry ${Date.now()}`);
    const startCounts = { full: 0, standard: 0 };
    const startUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/start\\?.*`);
    const generateUrl = new RegExp(`/api/sessions/${session.id}/export/pdf\\?.*`);
    const progressUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/progress/.*`);
    const downloadUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/download/.*`);

    await page.addInitScript(() => {
      localStorage.setItem("pdfExportQuality", "full");
    });
    await page.route(startUrl, async (route) => {
      const quality = new URL(route.request().url()).searchParams.get("quality") as "full" | "standard";
      startCounts[quality] += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ jobId: `dashboard-${quality}-job-${startCounts[quality]}` }),
      });
    });
    await page.route(generateUrl, async (route) => {
      await route.fulfill({ status: 200, body: "" });
    });
    await page.route(progressUrl, async (route) => {
      const jobId = new URL(route.request().url()).pathname.split("/").at(-1);
      if (jobId === "dashboard-full-job-1") {
        await route.fulfill({ status: 404, body: "Job not found" });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ done: 1, total: 1, complete: true }),
      });
    });
    await page.route(downloadUrl, async (route) => {
      expect(new URL(route.request().url()).pathname).toContain("dashboard-full-job-2");
      await fulfillNativePdfDownload(page, route);
    });

    await page.goto("/");
    await page.getByTestId(`button-session-menu-${session.id}`).click();
    await page.getByTestId(`menu-export-session-${session.id}`).click();
    await page.getByTestId(`menu-export-pdf-${session.id}`).click();
    await page.getByTestId("button-dashboard-pdf-quality-confirm").click();

    await expect(page.getByText("PDF Export Interrupted", { exact: true })).toBeVisible();
    await expect(page.getByText(
      "PDF generation was interrupted — the server may have restarted. Please try again.",
      { exact: true },
    )).toBeVisible();
    await page.getByRole("button", { name: "Try Again" }).click();
    await expect(page.getByTestId("button-dashboard-pdf-quality-confirm")).toBeVisible();
    expect(startCounts.full).toBe(1);
    expect(startCounts.standard).toBe(0);

    await page.getByTestId("button-dashboard-pdf-quality-confirm").click();
    await expect(page.getByText("PDF download started", { exact: true })).toBeVisible();
  });

  test("retrying an interrupted session-page PDF export starts a fresh export", async ({
    page,
    request,
  }) => {
    const session = await createSessionViaApi(request, `Session PDF retry ${Date.now()}`);
    const startCounts = { full: 0, standard: 0 };
    let missingJobResponses = 0;
    const startUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/start\\?.*`);
    const generateUrl = new RegExp(`/api/sessions/${session.id}/export/pdf\\?.*`);
    const progressUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/progress/.*`);
    const downloadUrl = new RegExp(`/api/sessions/${session.id}/export/pdf/download/.*`);

    await page.addInitScript(() => {
      localStorage.setItem("pdfExportQuality", "full");
    });
    await page.route(startUrl, async (route) => {
      const quality = new URL(route.request().url()).searchParams.get("quality") as "full" | "standard";
      startCounts[quality] += 1;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ jobId: `session-${quality}-job-${startCounts[quality]}` }),
      });
    });
    await page.route(generateUrl, async (route) => {
      await route.fulfill({ status: 200, body: "" });
    });
    await page.route(progressUrl, async (route) => {
      const jobId = new URL(route.request().url()).pathname.split("/").at(-1);
      if (jobId === "session-full-job-1") {
        missingJobResponses += 1;
        await route.fulfill({ status: 404, body: "Job not found" });
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ done: 1, total: 1, complete: true }),
      });
    });
    await page.route(downloadUrl, async (route) => {
      expect(new URL(route.request().url()).pathname).toContain("session-full-job-2");
      await fulfillNativePdfDownload(page, route);
    });

    await page.goto(`/session/${session.id}`);
    await page.getByTestId("button-export").click();
    await page.getByTestId("button-export-pdf").click();
    await page.getByTestId("button-pdf-quality-confirm").click();

    await expect(page.getByText("PDF Export Interrupted", { exact: true })).toBeVisible();
    await expect(page.getByText(
      "PDF generation was interrupted — the server may have restarted. Please try again.",
      { exact: true },
    )).toBeVisible();
    expect(missingJobResponses).toBe(1);
    await page.getByRole("button", { name: "Try Again" }).click();
    await expect(page.getByTestId("button-pdf-quality-full")).toBeVisible();
    await expect(page.getByTestId("button-pdf-quality-confirm")).toBeVisible();
    expect(startCounts.full).toBe(1);
    expect(startCounts.standard).toBe(0);

    const downloadPromise = page.waitForEvent("download");
    await page.getByTestId("button-pdf-quality-confirm").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
    expect(await download.path()).not.toBeNull();
  });
});
