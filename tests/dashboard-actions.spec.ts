import { test, expect, createSessionViaApi } from "./fixtures";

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
      await route.fulfill({
        status: 200,
        contentType: "application/pdf",
        body: "x".repeat(600),
      });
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
    await expect.poll(() => startCounts.full).toBe(2);
    await expect.poll(() => startCounts.standard).toBe(2);

    await page.getByTestId("button-dashboard-pdf-quality-confirm").click();
    await expect(page.getByText("PDF export complete", { exact: true })).toBeVisible();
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
      await route.fulfill({
        status: 200,
        contentType: "application/pdf",
        body: "x".repeat(600),
      });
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
    await expect.poll(() => startCounts.full).toBe(2);
    await expect.poll(() => startCounts.standard).toBe(2);

    const downloadPromise = page.waitForEvent("download");
    await page.getByTestId("button-pdf-quality-confirm").click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
    expect(await download.path()).not.toBeNull();
  });
});
