/**
 * @feature scan
 * Guards the parity bug where per-photo scan reports skipped-pin count in the
 * result toast but session-wide scan omits it. Both paths must surface the
 * same metric. Buttons are located via stable data-testid attributes so
 * label changes don't produce false passes/failures.
 */
import { test, expect, createSessionViaApi, uploadTestPhoto } from "./fixtures";

const MOCK_SKIP_PAYLOAD = {
  results: [{ pinId: -1, pinLabel: "P1", rawText: null, readable: false }],
  truncated: true,
  truncatedCount: 1,
};

test.describe("scan result parity @scan", () => {
  test("per-photo scan shows a successful result from the route contract", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(request, `Scan Parity Session ${Date.now()}`);
    cleanupIds.push(sess.id);

    const photo = await uploadTestPhoto(request, sess.id);

    const pinResponse = await request.post(`/api/photos/${photo.id}/pins`, {
      data: { label: "P1", xPercent: 50, yPercent: 50, reelCount: 1, isDraft: true },
    });
    expect(pinResponse.ok(), "Pin creation must succeed before scanning").toBeTruthy();
    const pin = await pinResponse.json();

    await page.route(`**/api/photos/${photo.id}/analyze-labels`, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          results: [{ pinId: pin.id, pinLabel: "P1", rawText: "THHN 12 AWG", readable: true }],
          truncated: false,
          truncatedCount: 0,
        }),
      }),
    );

    await page.goto(`/session/${sess.id}?tab=scanner`);
    await expect(page.locator('[data-testid="btn-analyze-labels"]')).toBeVisible({ timeout: 8_000 });
    await page.click('[data-testid="btn-analyze-labels"]');
    await expect(page.locator('[role="status"]').getByText("Analysis complete").first()).toBeVisible({
      timeout: 12_000,
    });
  });

  test("per-photo scan shows a user-visible error when the route fails", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(request, `Scan Parity Session ${Date.now()}`);
    cleanupIds.push(sess.id);

    const photo = await uploadTestPhoto(request, sess.id);

    const pinResponse = await request.post(`/api/photos/${photo.id}/pins`, {
      data: { photoId: photo.id, label: "P1", xPercent: 50, yPercent: 50, reelCount: 1, isDraft: true },
    });
    expect(pinResponse.ok(), `Pin creation failed: ${await pinResponse.text()}`).toBe(true);

    let scanRequestCount = 0;
    await page.route(`**/api/photos/${photo.id}/analyze-labels`, async (route) => {
      scanRequestCount += 1;
      await route.fulfill({
        status: 422,
        contentType: "application/json",
        body: JSON.stringify({ message: "Scan request could not be processed" }),
      });
    });

    await page.goto(`/session/${sess.id}?tab=scanner`);
    await page.waitForLoadState("domcontentloaded");

    // Use stable data-testid — hard failure if button is missing (guards UI wiring)
    await expect(
      page.locator('[data-testid="btn-analyze-labels"]'),
      "btn-analyze-labels must be present in the scanner tab",
    ).toBeVisible({ timeout: 8_000 });
    const scanResponse = page.waitForResponse(
      (response) => response.url().includes(`/api/photos/${photo.id}/analyze-labels`),
    );
    await page.click('[data-testid="btn-analyze-labels"]');
    expect((await scanResponse).status()).toBe(422);
    expect(scanRequestCount).toBe(1);
    await expect(
      page.locator('[role="status"]').getByText(
        "1 failed — tap Retry on affected cards.",
        { exact: true },
      ),
      "A failed scan must show the retry recovery action",
    ).toBeVisible({ timeout: 8_000 });
  });

  test("per-photo scan toast shows skipped-pin count", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(request, `Scan Parity Session ${Date.now()}`);
    cleanupIds.push(sess.id);

    const photo = await uploadTestPhoto(request, sess.id);

    const pinResponse = await request.post(`/api/photos/${photo.id}/pins`, {
      data: { photoId: photo.id, label: "P1", xPercent: 50, yPercent: 50, reelCount: 1, isDraft: true },
    });
    expect(pinResponse.ok(), `Pin creation failed: ${await pinResponse.text()}`).toBe(true);

    await page.route(`**/api/photos/${photo.id}/analyze-labels`, (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(MOCK_SKIP_PAYLOAD) }),
    );

    await page.goto(`/session/${sess.id}?tab=scanner`);
    await page.waitForLoadState("domcontentloaded");

    // Use stable data-testid — hard failure if button is missing (guards UI wiring)
    await expect(
      page.locator('[data-testid="btn-analyze-labels"]'),
      "btn-analyze-labels must be present in the scanner tab",
    ).toBeVisible({ timeout: 8_000 });
    await page.click('[data-testid="btn-analyze-labels"]');

    await expect(
      page.locator('[role="status"]').getByText(/1 pin(?:s)? skipped/i).first(),
      "Per-photo scan toast must report skipped-pin count",
    ).toBeVisible({ timeout: 12_000 });
  });

  test("session-wide scan toast shows skipped-pin count", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(request, `Scan Parity Session ${Date.now()}`);
    cleanupIds.push(sess.id);

    const photo = await uploadTestPhoto(request, sess.id);

    const pinResponse = await request.post(`/api/photos/${photo.id}/pins`, {
      data: { photoId: photo.id, label: "P1", xPercent: 50, yPercent: 50, reelCount: 1, isDraft: true },
    });
    expect(pinResponse.ok(), `Pin creation failed: ${await pinResponse.text()}`).toBe(true);

    await page.route(`**/api/photos/${photo.id}/analyze-labels`, (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(MOCK_SKIP_PAYLOAD) }),
    );

    await page.goto(`/session/${sess.id}?tab=scanner`);
    await page.waitForLoadState("domcontentloaded");

    // Switch to batch/session-wide mode — hard failure if button missing
    await expect(
      page.locator('[data-testid="btn-mode-batch"]'),
      "btn-mode-batch must be present in the scanner tab",
    ).toBeVisible({ timeout: 8_000 });
    await page.click('[data-testid="btn-mode-batch"]');

    // Trigger session-wide scan — hard failure if button missing
    await expect(
      page.locator('[data-testid="btn-analyze-labels"]'),
      "btn-analyze-labels must be visible after switching to batch mode",
    ).toBeVisible({ timeout: 8_000 });
    await page.click('[data-testid="btn-analyze-labels"]');

    // Parity check: session-wide toast must also show skipped count
    await expect(
      page.locator('[role="status"]').getByText(/1 pin(?:s)? skipped/i).first(),
      "Session-wide scan toast must report skipped-pin count — parity with per-photo scan",
    ).toBeVisible({ timeout: 12_000 });
  });

  test("desktop Scan Panel close button has high light-mode contrast, works across states, and fits without right-side occlusion", async ({
    page,
    request,
    cleanupIds,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });

    const sess = await createSessionViaApi(request, `Scan Panel Layout ${Date.now()}`);
    cleanupIds.push(sess.id);

    const photo1 = await uploadTestPhoto(request, sess.id);
    await uploadTestPhoto(request, sess.id);
    await request.patch(`/api/photos/${photo1.id}`, {
      data: { aisle: "Aisle-Long-Name-12", section: "Section-North-45" },
    });

    const pinResponse = await request.post(`/api/photos/${photo1.id}/pins`, {
      data: { photoId: photo1.id, label: "P1", xPercent: 50, yPercent: 50, reelCount: 1, isDraft: true },
    });
    expect(pinResponse.ok(), `Pin creation failed: ${await pinResponse.text()}`).toBe(true);
    const pin = await pinResponse.json();

    await page.route(`**/api/photos/${photo1.id}/analyze-labels`, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          results: [{ pinId: pin.id, pinLabel: "P1", rawText: "UNMATCHED VERY LONG WIRE LABEL TEXT 999999", readable: true }],
          truncated: false,
          truncatedCount: 0,
        }),
      }),
    );

    // Force light mode to verify dark Scan Panel contrast in light theme
    await page.addInitScript(() => {
      try { localStorage.setItem("theme", "light"); } catch {}
    });

    await page.goto(`/session/${sess.id}`);
    await page.evaluate(() => {
      document.documentElement.classList.remove("dark");
      document.documentElement.classList.add("light");
    });

    await page.getByTestId("tab-photo-mode").click();
    await page.getByTestId("button-scan-panel-toggle").click();

    const panel = page.getByTestId("scan-panel-desktop");
    await expect(panel).toBeVisible({ timeout: 8_000 });

    const parseRgb = (color: string) => {
      const match = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      if (!match) return null;
      return [Number(match[1]), Number(match[2]), Number(match[3])] as const;
    };
    const relativeLuminance = (rgb: readonly [number, number, number]) => {
      const [r, g, b] = rgb.map((c) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrastRatio = (fg: readonly [number, number, number], bg: readonly [number, number, number]) => {
      const l1 = relativeLuminance(fg);
      const l2 = relativeLuminance(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    const panelBg = await panel.evaluate((el) => getComputedStyle(el).backgroundColor);
    const panelBgRgb = parseRgb(panelBg);
    expect(panelBgRgb, `Expected dark RGB background on Scan Panel, got ${panelBg}`).not.toBeNull();

    const outerClose = page.getByTestId("button-scan-panel-close-desktop");
    const innerClose = panel.getByTestId("btn-scanner-close");
    await expect(outerClose).toBeVisible();
    await expect(outerClose).toHaveAttribute("aria-label", "Close Scan Panel");
    await expect(innerClose).toBeVisible();
    await expect(innerClose).toHaveAttribute("aria-label", "Close Scan Panel");

    for (const [label, btn] of [["outer desktop close", outerClose], ["inner scanner close", innerClose]] as const) {
      const fg = await btn.evaluate((el) => getComputedStyle(el).color);
      const fgRgb = parseRgb(fg);
      expect(fgRgb, `Expected RGB foreground on ${label}, got ${fg}`).not.toBeNull();
      const ratio = contrastRatio(fgRgb!, panelBgRgb!);
      expect(ratio, `${label} contrast ratio (${ratio.toFixed(2)}) must be >= 7 on dark panel in light mode`).toBeGreaterThanOrEqual(7);
    }

    // Analyze to render long status badges inside the half-width panel
    await expect(panel.getByTestId("btn-analyze-labels")).toBeVisible({ timeout: 8_000 });
    await panel.getByTestId("btn-analyze-labels").click();
    await expect(panel.getByTestId(`catalog-unmatched-${pin.id}`)).toBeVisible({ timeout: 12_000 });

    // Assert no horizontal overflow and no right-side occlusion on visible header/card elements
    const layoutMetrics = await panel.evaluate((panelEl) => {
      const panelRect = panelEl.getBoundingClientRect();
      const selectors = [
        '[data-testid="button-scan-panel-close-desktop"]',
        '[data-testid="btn-scanner-close"]',
        '[data-testid="select-scanner-photo"]',
        '[data-testid="btn-mode-single"]',
        '[data-testid="btn-mode-batch"]',
        '[data-testid="btn-analyze-labels"]',
        '[data-testid^="card-pin-"]',
        '[data-testid^="catalog-unmatched-"]',
        '[data-testid^="badge-incomplete-"]',
      ];
      const overflows: Array<{ selector: string; right: number; panelRight: number }> = [];
      for (const selector of selectors) {
        panelEl.querySelectorAll(selector).forEach((el) => {
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 && rect.height === 0) return;
          if (rect.right > panelRect.right + 1) {
            overflows.push({ selector, right: rect.right, panelRight: panelRect.right });
          }
        });
      }
      return {
        scrollWidth: panelEl.scrollWidth,
        clientWidth: panelEl.clientWidth,
        overflows,
      };
    });
    expect(layoutMetrics.scrollWidth, "Scan Panel must not horizontally overflow").toBeLessThanOrEqual(layoutMetrics.clientWidth + 1);
    expect(layoutMetrics.overflows, `Visible Scan Panel elements must not extend past right edge: ${JSON.stringify(layoutMetrics.overflows)}`).toEqual([]);

    // Switch to batch mode (outer header hides) and confirm inner close button stays visible and closes the panel
    await panel.getByTestId("btn-mode-batch").click();
    await expect(outerClose).toHaveCount(0);
    await expect(innerClose).toBeVisible();
    await innerClose.click();
    await expect(panel).toHaveCount(0);

    // Verify empty/no-pins state on a photo with no pins: readable light text and working close button
    const emptySess = await createSessionViaApi(request, `Scan Panel Empty ${Date.now()}`);
    cleanupIds.push(emptySess.id);
    await uploadTestPhoto(request, emptySess.id);

    await page.goto(`/session/${emptySess.id}`);
    await page.evaluate(() => {
      document.documentElement.classList.remove("dark");
      document.documentElement.classList.add("light");
    });
    await page.getByTestId("tab-photo-mode").click();
    await page.getByTestId("button-scan-panel-toggle").click();
    await expect(panel).toBeVisible({ timeout: 8_000 });

    const emptyStateContainer = panel.locator('[data-testid="scanner-no-pins"], [data-testid="scanner-no-photos"]').first();
    await expect(emptyStateContainer).toBeVisible({ timeout: 8_000 });
    const emptyTextColor = await emptyStateContainer.locator("p").first().evaluate((el) => getComputedStyle(el).color);
    const emptyTextRgb = parseRgb(emptyTextColor);
    expect(emptyTextRgb, `Expected RGB color on empty state text, got ${emptyTextColor}`).not.toBeNull();
    expect(
      contrastRatio(emptyTextRgb!, panelBgRgb!),
      "Empty/no-pins copy inside dark Scan Panel must be readable in light mode",
    ).toBeGreaterThanOrEqual(7);

    const emptyClose = emptyStateContainer.getByTestId("btn-scanner-close");
    await expect(emptyClose).toBeVisible();
    await expect(emptyClose).toHaveAttribute("aria-label", "Close Scan Panel");
    await emptyClose.click();
    await expect(panel).toHaveCount(0);
  });
});
