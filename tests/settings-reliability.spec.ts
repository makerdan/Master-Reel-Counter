import { expect, test, type Page, type Route } from "@playwright/test";

type Settings = {
  userId: string;
  encodingEnabled: boolean;
  defaultExportFormat: string;
  companyName: string | null;
  companyLogoKey: string | null;
  exportFooterText: string | null;
  photoQuality: number;
  useReceivingQuality: boolean;
  receivingPhotoQuality: number;
  useOnFloorQuality: boolean;
  onFloorPhotoQuality: number;
  defaultAislePrefix: string | null;
  sectionAdvanceStep: number;
  defaultUnit: string;
  defaultTheme: string;
  thumbnailSize: string;
  largerTouchTargets: boolean;
  textSize: string;
  timezone: string;
  helpGuideVersion: number;
  helpGuideCompletedAt: string | null;
};

function settingsFixture(): Settings {
  return {
    userId: "settings-reliability",
    encodingEnabled: false,
    defaultExportFormat: "pdf",
    companyName: "Original Company",
    companyLogoKey: null,
    exportFooterText: "Original footer",
    photoQuality: 95,
    useReceivingQuality: true,
    receivingPhotoQuality: 40,
    useOnFloorQuality: true,
    onFloorPhotoQuality: 40,
    defaultAislePrefix: "Original aisle",
    sectionAdvanceStep: 1,
    defaultUnit: "feet",
    defaultTheme: "system",
    thumbnailSize: "medium",
    largerTouchTargets: false,
    textSize: "default",
    timezone: "America/Chicago",
    helpGuideVersion: 0,
    helpGuideCompletedAt: null,
  };
}

async function fulfillJson(route: Route, body: unknown, status = 200): Promise<void> {
  await route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

async function routeSettings(page: Page, settings: Settings): Promise<void> {
  await page.route("**/api/settings", async (route) => {
    if (route.request().method() === "GET") {
      await fulfillJson(route, settings);
      return;
    }
    await fulfillJson(route, settings);
  });
}

test.describe("Settings reliability", () => {
  test("shows initial loading and failed-read retry without fallback preference values", async ({ page }) => {
    const settings = settingsFixture();
    let finishInitialRead: (() => Promise<void>) | undefined;
    let reads = 0;
    await page.route("**/api/settings", async (route) => {
      if (route.request().method() !== "GET") {
        await fulfillJson(route, settings);
        return;
      }
      reads++;
      if (reads === 1) {
        await new Promise<void>((resolve) => {
          finishInitialRead = async () => {
            await fulfillJson(route, { message: "temporary failure" }, 503);
            resolve();
          };
        });
        return;
      }
      await fulfillJson(route, settings);
    });

    await page.goto("/settings");
    await expect(page.getByTestId("settings-loading")).toBeVisible();
    await expect(page.getByTestId("input-default-aisle-prefix")).toHaveCount(0);
    expect(finishInitialRead).toBeDefined();
    await finishInitialRead!();

    await expect(page.getByTestId("settings-error")).toBeVisible();
    await expect(page.getByTestId("input-company-name")).toHaveCount(0);
    await page.getByTestId("button-retry-settings").click();
    await expect(page.getByTestId("input-default-aisle-prefix")).toHaveValue("Original aisle");
    await expect(page.getByTestId("input-company-name")).toHaveValue("Original Company");
  });

  test("keeps typed preference drafts and persists the newest value after delayed saves", async ({ page }) => {
    const stored = settingsFixture();
    const pending: Array<{
      payload: Record<string, string | null>;
      complete: () => Promise<void>;
    }> = [];

    await page.route("**/api/settings", async (route) => {
      if (route.request().method() === "GET") {
        await fulfillJson(route, stored);
        return;
      }
      const payload = route.request().postDataJSON() as Record<string, string | null>;
      await new Promise<void>((resolve, reject) => {
        pending.push({
          payload,
          complete: async () => {
            try {
              Object.assign(stored, payload);
              await fulfillJson(route, stored);
              resolve();
            } catch (error) {
              reject(error);
            }
          },
        });
      });
    });

    await page.goto("/settings");
    await expect(page.getByTestId("input-default-aisle-prefix")).toHaveValue("Original aisle");

    const saveLatestText = async (
      selector: string,
      field: keyof Pick<Settings, "defaultAislePrefix" | "companyName" | "exportFooterText">,
      firstValue: string,
      latestValue: string,
      firstRequestIndex: number,
    ) => {
      const input = page.getByTestId(selector);
      await input.fill(firstValue);
      await expect.poll(() => pending.length).toBe(firstRequestIndex + 1);
      await input.fill(latestValue);
      await expect(input).toHaveValue(latestValue);
      await page.waitForTimeout(400);
      expect(pending).toHaveLength(firstRequestIndex + 1);

      await pending[firstRequestIndex].complete();
      await expect.poll(() => pending.length).toBe(firstRequestIndex + 2);
      expect(pending[firstRequestIndex + 1].payload[field]).toBe(latestValue);
      await expect(input).toHaveValue(latestValue);
      await pending[firstRequestIndex + 1].complete();
      await expect.poll(() => stored[field]).toBe(latestValue);
      await expect(input).toHaveValue(latestValue);
    };

    await saveLatestText(
      "input-default-aisle-prefix",
      "defaultAislePrefix",
      "Receiving aisle",
      "Receiving aisle 14",
      0,
    );
    await saveLatestText(
      "input-company-name",
      "companyName",
      "North Wire",
      "North Wire & Cable",
      2,
    );
    await saveLatestText(
      "input-export-footer",
      "exportFooterText",
      "Internal draft",
      "Internal draft — page one",
      4,
    );

    await page.reload();
    await expect(page.getByTestId("input-default-aisle-prefix")).toHaveValue("Receiving aisle 14");
    await expect(page.getByTestId("input-company-name")).toHaveValue("North Wire & Cable");
    await expect(page.getByTestId("input-export-footer")).toHaveValue("Internal draft — page one");
  });

  test("imports quoted CSV and TSV values without shifting catalog columns", async ({ page }) => {
    const settings = settingsFixture();
    const imported: Array<Record<string, unknown>> = [];
    await routeSettings(page, settings);
    await page.route("**/api/wire-catalogs", async (route) => {
      await fulfillJson(route, imported.map((item, index) => ({ id: index + 1, userId: settings.userId, ...item })));
    });
    await page.route("**/api/wire-catalogs/bulk", async (route) => {
      const payload = route.request().postDataJSON() as { catalogs: Array<Record<string, unknown>> };
      imported.push(...payload.catalogs);
      await fulfillJson(route, { imported: payload.catalogs.length });
    });

    await page.goto("/settings");
    await expect(page.getByTestId("button-toggle-bulk-import")).toBeVisible();
    await page.getByTestId("button-toggle-bulk-import").click();
    await page.getByTestId("textarea-bulk-csv").fill([
      "Catalog,Vendor,Reel Length,Description,Color,Jacket Type,Conductors,Ground Size,Wire Type",
      'CSV-500,COP,500,"#10 AWG, THHN ""black"" insulation",BK,THHN,1,10,THHN',
      ',SKIP,100,"invalid row",, ,,,,',
    ].join("\n"));
    await page.getByTestId("button-preview-csv").click();
    await expect(page.getByTestId("row-bulk-preview-0")).toContainText('CSV-500');
    await expect(page.getByTestId("row-bulk-preview-0")).toContainText('#10 AWG, THHN "black" insulation');
    await expect(page.getByTestId("text-bulk-error")).toContainText("1 row(s) skipped");
    await page.getByTestId("button-confirm-bulk-import").click();
    await expect.poll(() => imported.length).toBe(1);
    expect(imported[0]).toMatchObject({
      catalog: "CSV-500",
      vendor: "COP",
      reelLength: 500,
      description: '#10 AWG, THHN "black" insulation',
      color: "BK",
      jacketType: "THHN",
      conductors: "1",
      groundSize: "10",
      wireType: "THHN",
    });
    await expect(page.getByTestId("row-wire-catalog-1")).toContainText('#10 AWG, THHN "black" insulation');

    await page.getByTestId("button-toggle-bulk-import").click();
    await page.getByTestId("textarea-bulk-csv").fill([
      "Catalog\tVendor\tReel Length\tDescription\tColor\tJacket Type\tConductors\tGround Size\tWire Type",
      'TSV-250\tVND\t250\t"Description\twith tab and ""quote"""\tWH\tXHHW\t3\t8\tXHHW',
    ].join("\n"));
    await page.getByTestId("button-preview-csv").click();
    await expect(page.getByTestId("row-bulk-preview-0")).toContainText('Description\twith tab and "quote"');
    await page.getByTestId("button-confirm-bulk-import").click();
    await expect.poll(() => imported.length).toBe(2);
    expect(imported[1]).toMatchObject({
      catalog: "TSV-250",
      vendor: "VND",
      reelLength: 250,
      description: 'Description\twith tab and "quote"',
      color: "WH",
      jacketType: "XHHW",
      conductors: "3",
      groundSize: "8",
      wireType: "XHHW",
    });
    await expect(page.getByTestId("row-wire-catalog-2")).toContainText('Description\twith tab and "quote"');
  });

  test("allows retrying failed avatar and logo uploads with the identical file", async ({ page }) => {
    await routeSettings(page, settingsFixture());
    const avatarAttempts: number[] = [];
    const logoAttempts: number[] = [];
    await page.route("**/api/user/profile/avatar", async (route) => {
      avatarAttempts.push(avatarAttempts.length + 1);
      if (avatarAttempts.length === 1) {
        await fulfillJson(route, { message: "temporary failure" }, 503);
        return;
      }
      await fulfillJson(route, { customAvatarKey: "/uploads/avatar-retry.jpg" });
    });
    await page.route("**/api/settings/logo", async (route) => {
      logoAttempts.push(logoAttempts.length + 1);
      if (logoAttempts.length === 1) {
        await fulfillJson(route, { message: "temporary failure" }, 503);
        return;
      }
      await fulfillJson(route, { companyLogoKey: "/uploads/logo-retry.png" });
    });

    await page.goto("/settings");
    const image = {
      name: "same-file-retry.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    };

    const avatarInput = page.getByTestId("input-avatar-file");
    await avatarInput.setInputFiles(image);
    await expect.poll(() => avatarAttempts.length).toBe(1);
    await expect(avatarInput).toHaveValue("");
    await avatarInput.setInputFiles(image);
    await expect.poll(() => avatarAttempts.length).toBe(2);
    await expect(page.getByText("Photo updated", { exact: true })).toBeVisible();

    const logoInput = page.getByTestId("input-logo-file");
    await logoInput.setInputFiles(image);
    await expect.poll(() => logoAttempts.length).toBe(1);
    await expect(logoInput).toHaveValue("");
    await logoInput.setInputFiles(image);
    await expect.poll(() => logoAttempts.length).toBe(2);
    await expect(page.getByText("Logo uploaded", { exact: true })).toBeVisible();
  });
});
