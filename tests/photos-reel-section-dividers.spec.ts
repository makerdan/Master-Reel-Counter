import sharp from "sharp";
import { test, expect, createSessionViaApi } from "./fixtures";

async function uploadPhoto(
  request: import("@playwright/test").APIRequestContext,
  sessionId: number,
  filename: string,
  aisle: string,
  section: string,
  color: { r: number; g: number; b: number },
) {
  const buffer = await sharp({
    create: { width: 400, height: 300, channels: 3, background: color },
  }).png().toBuffer();

  const uploadResponse = await request.post("/api/uploads/direct", {
    multipart: {
      file: { name: filename, mimeType: "image/png", buffer },
    },
  });
  expect(uploadResponse.ok(), await uploadResponse.text()).toBe(true);
  const upload = await uploadResponse.json() as { objectPath: string };

  const photoResponse = await request.post(`/api/sessions/${sessionId}/photos`, {
    data: {
      objectStorageKey: upload.objectPath,
      originalFilename: filename,
      mimeType: "image/png",
      fileSize: buffer.byteLength,
      aisle,
      section,
      notes: "",
      isDetailShot: false,
    },
  });
  expect(photoResponse.ok(), await photoResponse.text()).toBe(true);
  return await photoResponse.json() as { id: number };
}

async function openPhotosReel(
  page: import("@playwright/test").Page,
  sessionId: number,
) {
  await page.goto(`/session/${sessionId}`);
  const stripTab = page.getByTestId("tab-strip-mode");
  const mobileModeToggle = page.getByTestId("button-toggle-mobile");
  await expect(stripTab.or(mobileModeToggle).first()).toBeVisible({ timeout: 15_000 });

  const welcomeDialog = page.getByTestId("dialog-help-onboarding");
  if (await welcomeDialog.isVisible().catch(() => false)) {
    await welcomeDialog.getByRole("button", { name: "Not now", exact: true }).click();
    await expect(welcomeDialog).toHaveCount(0);
  }

  if (!(await stripTab.isVisible().catch(() => false))) {
    await mobileModeToggle.click();
  }
  await expect(stripTab).toBeVisible();
  await stripTab.click();
  await expect(page.getByTestId("photo-strip")).toBeVisible();
}

async function assertDividerGeometry(
  page: import("@playwright/test").Page,
  aisle: string,
  prevSection: string,
  nextSection: string,
) {
  const prevEl = page.getByTestId(`strip-section-${aisle}-${prevSection}`);
  const nextEl = page.getByTestId(`strip-section-${aisle}-${nextSection}`);
  const divider = page.getByTestId(`divider-strip-section-${aisle}-${nextSection}`);

  await expect(prevEl).toBeVisible();
  await expect(nextEl).toBeVisible();
  await expect(divider).toBeVisible();

  const dividerClasses = (await divider.getAttribute("class"))?.split(/\s+/) ?? [];
  expect(dividerClasses).toContain("border-orange-500/40");
  expect(dividerClasses).toContain("sm:border-orange-600/50");

  const styles = await divider.evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      tagName: el.tagName,
      borderTopWidth: parseFloat(cs.borderTopWidth),
      borderTopStyle: cs.borderTopStyle,
    };
  });
  expect(styles.tagName).toBe("HR");
  expect(styles.borderTopWidth).toBeGreaterThanOrEqual(1);
  expect(styles.borderTopStyle).toBe("solid");

  const prevBox = (await prevEl.boundingBox())!;
  const divBox = (await divider.boundingBox())!;
  const nextBox = (await nextEl.boundingBox())!;

  expect(divBox.width).toBeGreaterThan(100);
  expect(divBox.y).toBeGreaterThan(prevBox.y + prevBox.height);
  expect(nextBox.y).toBeGreaterThan(divBox.y);
}

test.describe("Photos Reel section dividers @photos-reel-dividers", () => {
  for (const viewport of [
    { name: "desktop", width: 1280, height: 900 },
    { name: "mobile", width: 390, height: 844 },
  ]) {
    test(`renders horizontal dividers only between consecutive sections on ${viewport.name}`, async ({
      page,
      request,
    }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const session = await createSessionViaApi(
        request,
        `Photos Reel Dividers ${viewport.name} ${Date.now()}`,
      );

      // Multi-section aisle A1 (3 sections -> 2 dividers)
      await uploadPhoto(request, session.id, "a1-s1.png", "A1", "001", { r: 30, g: 90, b: 170 });
      await uploadPhoto(request, session.id, "a1-s2.png", "A1", "002", { r: 170, g: 90, b: 30 });
      await uploadPhoto(request, session.id, "a1-s3.png", "A1", "003", { r: 40, g: 140, b: 80 });

      // Single-section aisle B1 (1 section -> 0 dividers)
      await uploadPhoto(request, session.id, "b1-s1.png", "B1", "001", { r: 110, g: 60, b: 150 });

      await openPhotosReel(page, session.id);

      const multiAisle = page.getByTestId("strip-aisle-group-A1");
      await expect(multiAisle).toBeVisible();
      await expect(page.getByTestId("link-strip-section-A1-001")).toHaveText("Aisle A1 | Section 001");
      await expect(page.getByTestId("link-strip-section-A1-002")).toHaveText("Aisle A1 | Section 002");
      await expect(page.getByTestId("link-strip-section-A1-003")).toHaveText("Aisle A1 | Section 003");
      await expect(multiAisle.locator("hr")).toHaveCount(2);
      await expect(page.getByTestId("divider-strip-section-A1-001")).toHaveCount(0);
      const aisleClasses = (await multiAisle.getAttribute("class"))?.split(/\s+/) ?? [];
      expect(aisleClasses).toContain("border-blue-500");
      expect(aisleClasses).toContain("sm:!border-blue-600/50");
      const sectionClasses = (
        await page.getByTestId("strip-section-A1-002").getAttribute("class")
      )?.split(/\s+/) ?? [];
      expect(sectionClasses).toContain("border-blue-400");

      await assertDividerGeometry(page, "A1", "001", "002");
      await assertDividerGeometry(page, "A1", "002", "003");

      // Confirm no extra divider after the last section
      const lastChildTestId = await multiAisle.locator("> div.space-y-4 > *").last().getAttribute("data-testid");
      expect(lastChildTestId).toBe("strip-section-A1-003");

      // Single-section aisle renders zero dividers
      const singleAisle = page.getByTestId("strip-aisle-group-B1");
      await expect(singleAisle).toBeVisible();
      await expect(page.getByTestId("link-strip-section-B1-001")).toHaveText("Aisle B1 | Section 001");
      await expect(singleAisle.locator("hr")).toHaveCount(0);

      // Existing Photos Reel interactions remain intact: lightbox open/close and section jump
      const firstThumb = multiAisle.locator('[data-testid^="img-strip-thumb-"]').first();
      await expect(firstThumb).toBeVisible();
      await firstThumb.click();
      await expect(page.getByTestId("lightbox-overlay")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("lightbox-overlay")).toHaveCount(0);

      await page.getByTestId("link-strip-section-A1-002").click();
      await expect(page.getByTestId("photo-strip")).toHaveCount(0);
    });
  }
});
