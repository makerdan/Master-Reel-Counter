import { test, expect, createSessionViaApi } from "./fixtures";

test.describe("dashboard session actions", () => {
  test("bulk completion updates the selected session", async ({ page, request }) => {
    const session = await createSessionViaApi(request, `Dashboard bulk ${Date.now()}`);

    await page.goto("/");
    await expect(page.getByTestId(`card-session-${session.id}`)).toBeVisible();
    await page.getByTestId(`checkbox-select-session-${session.id}`).click();
    await expect(page.getByTestId("bulk-action-bar")).toBeVisible();
    await page.getByTestId("button-bulk-complete").click();

    await expect(page.getByTestId(`badge-session-status-${session.id}`)).toHaveText("completed");
    await expect(page.getByTestId("bulk-action-bar")).toHaveCount(0);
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
});
