import sharp from "sharp";
import pg from "pg";
import { test, expect, createSessionViaApi } from "./fixtures";

type UploadedPhoto = {
  id: number;
  objectStorageKey: string;
};

async function uploadStripPhoto(
  request: import("@playwright/test").APIRequestContext,
  sessionId: number,
  options: {
    filename: string;
    aisle: string;
    section: string;
    color: { r: number; g: number; b: number };
    isDetailShot?: boolean;
    parentPhotoId?: number | null;
  },
): Promise<UploadedPhoto> {
  const buffer = await sharp({
    create: { width: 640, height: 480, channels: 3, background: options.color },
  })
    .png()
    .toBuffer();

  const uploadResponse = await request.post("/api/uploads/direct", {
    multipart: {
      file: { name: options.filename, mimeType: "image/png", buffer },
    },
  });
  expect(uploadResponse.ok(), await uploadResponse.text()).toBe(true);
  const upload = (await uploadResponse.json()) as { objectPath: string };

  const photoResponse = await request.post(`/api/sessions/${sessionId}/photos`, {
    data: {
      objectStorageKey: upload.objectPath,
      originalFilename: options.filename,
      mimeType: "image/png",
      fileSize: buffer.byteLength,
      aisle: options.aisle,
      section: options.section,
      notes: "",
      isDetailShot: options.isDetailShot ?? false,
      ...(options.parentPhotoId != null ? { parentPhotoId: options.parentPhotoId } : {}),
    },
  });
  expect(photoResponse.ok(), await photoResponse.text()).toBe(true);
  return (await photoResponse.json()) as UploadedPhoto;
}

async function setPhotoFilenamesForFixture(
  sessionId: number,
  filenames: Array<{ photoId: number; filename: string }>,
) {
  if (!process.env.DATABASE_URL) {
    throw new Error("Photos Reel layout fixture requires its isolated browser database");
  }
  const database = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await database.connect();
  try {
    for (const { photoId, filename } of filenames) {
      const result = await database.query(
        "UPDATE photos SET original_filename = $1 WHERE id = $2 AND session_id = $3 RETURNING id",
        [filename, photoId, sessionId],
      );
      expect(result.rowCount, `photo ${photoId} should belong to fixture session ${sessionId}`).toBe(1);
    }
  } finally {
    await database.end();
  }
}

async function openPhotosReel(
  page: import("@playwright/test").Page,
  sessionId: number,
) {
  await page.goto(`/session/${sessionId}`);
  const welcomeDialog = page.getByTestId("dialog-help-onboarding");
  if (await welcomeDialog.isVisible().catch(() => false)) {
    await welcomeDialog.getByRole("button", { name: "Not now", exact: true }).click();
  }
  const mobileModeToggle = page.locator('[data-testid="button-toggle-mobile"]');
  if (
    (await mobileModeToggle.isVisible().catch(() => false)) &&
    (await mobileModeToggle.textContent())?.trim() === "Reel IDs"
  ) {
    await mobileModeToggle.click();
  }
  await page.getByTestId("tab-strip-mode").click();
  await expect(page.getByTestId("photo-strip")).toBeVisible();
}

async function getCardBox(page: import("@playwright/test").Page, photoId: number) {
  const card = page.getByTestId(`strip-card-${photoId}`);
  await expect(card).toBeVisible();
  const box = await card.boundingBox();
  expect(box, `card ${photoId} should have a bounding box`).not.toBeNull();
  return box!;
}

async function assertSeqTypographyAndNoOverflow(
  page: import("@playwright/test").Page,
  photoIds: number[],
) {
  for (const photoId of photoIds) {
    const seq = page.getByTestId(`strip-seq-${photoId}`);
    const card = page.getByTestId(`strip-card-${photoId}`);
    await expect(seq).toBeVisible();

    const metrics = await seq.evaluate((el) => {
      const style = getComputedStyle(el);
      return {
        fontSize: style.fontSize,
        fontWeight: Number(style.fontWeight),
        fontFamily: style.fontFamily,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
      };
    });

    expect(metrics.fontSize, `photo ${photoId} number should be 20px`).toBe("20px");
    expect(metrics.fontWeight, `photo ${photoId} number should be bold`).toBeGreaterThanOrEqual(700);
    expect(
      metrics.fontFamily.toLowerCase(),
      `photo ${photoId} number should use monospace font`,
    ).toMatch(/mono|menlo|consolas|courier|jetbrains|fira|dejavu|liberation/);
    expect(
      metrics.scrollWidth,
      `photo ${photoId} number should not overflow horizontally`,
    ).toBeLessThanOrEqual(metrics.clientWidth + 1);

    const cardOverflow = await card.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(
      cardOverflow.scrollWidth,
      `card ${photoId} should not overflow horizontally`,
    ).toBeLessThanOrEqual(cardOverflow.clientWidth + 1);
  }
}

test.describe("Photos Reel row layout and number size @photos-reel-layout", () => {
  test("orders numeric aisle groups before distinct text groups and keeps blank aisles visible", async ({
    page,
    request,
  }) => {
    const session = await createSessionViaApi(request, `Photos Reel aisle groups ${Date.now()}`);
    const aisleValues = [
      "",
      "2",
      "10",
      "90071992547409929",
      "90071992547409930",
      "4A",
      "A",
      "a",
      "Receiving",
      "zebra",
    ];

    for (const [index, aisle] of [...aisleValues].reverse().entries()) {
      await uploadStripPhoto(request, session.id, {
        filename: `AISLE-${index}.png`,
        aisle,
        section: "1",
        color: { r: 40 + index * 10, g: 90, b: 180 },
      });
    }
    await uploadStripPhoto(request, session.id, {
      filename: "AISLE-A-SECTION-2.png",
      aisle: "A",
      section: "2",
      color: { r: 80, g: 140, b: 190 },
    });
    await uploadStripPhoto(request, session.id, {
      filename: "AISLE-2-NO-SECTION.png",
      aisle: "2",
      section: "",
      color: { r: 95, g: 120, b: 170 },
    });
    await uploadStripPhoto(request, session.id, {
      filename: "NO-AISLE-NO-SECTION.png",
      aisle: "",
      section: "",
      color: { r: 110, g: 110, b: 150 },
    });

    await openPhotosReel(page, session.id);

    const groupIds = await page.locator('[data-testid^="strip-aisle-group-"]').evaluateAll((groups) =>
      groups.map((group) => group.getAttribute("data-testid")),
    );
    expect(groupIds).toEqual([
      "strip-aisle-group-none",
      "strip-aisle-group-2",
      "strip-aisle-group-10",
      "strip-aisle-group-90071992547409929",
      "strip-aisle-group-90071992547409930",
      "strip-aisle-group-4A",
      "strip-aisle-group-A",
      "strip-aisle-group-a",
      "strip-aisle-group-Receiving",
      "strip-aisle-group-zebra",
    ]);
    await expect(page.getByTestId("link-strip-aisle-none")).toHaveText("No Aisle Set");
    await expect(page.getByTestId("link-strip-section-none-none")).toHaveText("No Section Set");
    await expect(page.getByTestId("link-strip-section-none-1")).toHaveText("Section 1");
    await expect(page.getByTestId("link-strip-section-2-none")).toHaveText("Aisle 2 | No Section Set");
    await expect(page.getByTestId("link-strip-section-2-1")).toHaveText("Aisle 2 | Section 1");
    await expect(page.getByTestId("link-strip-section-Receiving-1")).toHaveText("Aisle Receiving | Section 1");
    await expect(page.locator('[data-testid^="strip-section-A-"]')).toHaveCount(2);
    await expect(page.getByTestId("strip-section-A-1")).toBeVisible();
    await expect(page.getByTestId("strip-section-A-2")).toBeVisible();
    await expect(page.getByTestId("link-strip-section-A-1")).toHaveText("Aisle A | Section 1");
    await expect(page.getByTestId("link-strip-section-A-2")).toHaveText("Aisle A | Section 2");
  });

  test("groups parent and unaffiliated photos onto new rows, separates orphan details, renders 20px numbers, and preserves section lightbox navigation", async ({
    page,
    request,
  }) => {
    const session = await createSessionViaApi(request, `Photos Reel Layout ${Date.now()}`);

    // Parent in an earlier section so its detail shot in Section 1 is an orphan within Section 1.
    const otherSectionParent = await uploadStripPhoto(request, session.id, {
      filename: "IMG_100.png",
      aisle: "ROW",
      section: "0",
      color: { r: 60, g: 60, b: 60 },
    });

    // Upload in reverse within Section 1 because GET /api/sessions/:id/photos returns newest-first.
    const unlinkedDetail = await uploadStripPhoto(request, session.id, {
      filename: "IMG_108.png",
      aisle: "ROW",
      section: "1",
      color: { r: 120, g: 80, b: 180 },
      isDetailShot: true,
    });

    const unaffiliated2 = await uploadStripPhoto(request, session.id, {
      filename: "x.png",
      aisle: "ROW",
      section: "1",
      color: { r: 150, g: 140, b: 40 },
    });

    const unaffiliated1 = await uploadStripPhoto(request, session.id, {
      filename: "IMG_106.png",
      aisle: "ROW",
      section: "1",
      color: { r: 60, g: 160, b: 70 },
    });

    const parent1 = await uploadStripPhoto(request, session.id, {
      filename: "IMG_102.png",
      aisle: "ROW",
      section: "1",
      color: { r: 180, g: 60, b: 40 },
    });

    const detail1c = await uploadStripPhoto(request, session.id, {
      filename: "IMG_105.png",
      aisle: "ROW",
      section: "1",
      color: { r: 60, g: 160, b: 210 },
      isDetailShot: true,
      parentPhotoId: parent1.id,
    });

    const detail1b = await uploadStripPhoto(request, session.id, {
      filename: "IMG_104.png",
      aisle: "ROW",
      section: "1",
      color: { r: 50, g: 150, b: 200 },
      isDetailShot: true,
      parentPhotoId: parent1.id,
    });

    const detail1a = await uploadStripPhoto(request, session.id, {
      filename: "IMG_103.png",
      aisle: "ROW",
      section: "1",
      color: { r: 40, g: 140, b: 190 },
      isDetailShot: true,
      parentPhotoId: parent1.id,
    });

    const orphanDetail = await uploadStripPhoto(request, session.id, {
      filename: "IMG_101.png",
      aisle: "ROW",
      section: "1",
      color: { r: 40, g: 90, b: 180 },
      isDetailShot: true,
      parentPhotoId: otherSectionParent.id,
    });

    const section1Photos = [
      orphanDetail,
      parent1,
      detail1a,
      detail1b,
      detail1c,
      unaffiliated1,
      unaffiliated2,
      unlinkedDetail,
    ];
    const section1Ids = section1Photos.map((p) => p.id);

    // atomicCreatePhoto stores generated names; seed these two legacy filename
    // shapes directly in the isolated browser database to exercise both paths.
    await setPhotoFilenamesForFixture(session.id, [
      { photoId: otherSectionParent.id, filename: "IMG_324.png" },
      { photoId: unaffiliated2.id, filename: "x" },
    ]);

    // --- Desktop viewport (3-column grid) ---
    await page.setViewportSize({ width: 1280, height: 900 });
    await openPhotosReel(page, session.id);

    await expect(page.getByTestId(`strip-seq-${otherSectionParent.id}`)).toHaveText("i324");
    await expect(page.getByTestId(`strip-seq-${unaffiliated2.id}`)).toHaveText(`i${unaffiliated2.id}`);

    await page.getByTestId(`button-strip-link-${unlinkedDetail.id}`).click();
    const parentPicker = page.getByTestId(`select-strip-link-${unlinkedDetail.id}`);
    const actualParentOptions = (await parentPicker.locator("option").allTextContents()).slice(1);
    const generatedSequence = (photoId: number) => String(photoId).padStart(4, "0").slice(-3);
    const expectedParentOptions = [
      { aisle: "ROW", section: "0", order: 324, imageNumber: "324" },
      {
        aisle: "ROW",
        section: "1",
        order: Number(generatedSequence(parent1.id)),
        imageNumber: generatedSequence(parent1.id),
      },
      {
        aisle: "ROW",
        section: "1",
        order: Number(generatedSequence(unaffiliated1.id)),
        imageNumber: generatedSequence(unaffiliated1.id),
      },
      { aisle: "ROW", section: "1", order: unaffiliated2.id, imageNumber: String(unaffiliated2.id) },
    ]
      .sort((a, b) => a.order - b.order)
      .map(({ aisle, section, imageNumber }) => `${aisle} / ${section} · i${imageNumber}`);
    expect(actualParentOptions).toEqual(expectedParentOptions);
    expect(actualParentOptions.every((option) => !option.includes("#i"))).toBe(true);

    const desktopBoxes = {
      orphanDetail: await getCardBox(page, orphanDetail.id),
      parent1: await getCardBox(page, parent1.id),
      detail1a: await getCardBox(page, detail1a.id),
      detail1b: await getCardBox(page, detail1b.id),
      detail1c: await getCardBox(page, detail1c.id),
      unaffiliated1: await getCardBox(page, unaffiliated1.id),
      unaffiliated2: await getCardBox(page, unaffiliated2.id),
      unlinkedDetail: await getCardBox(page, unlinkedDetail.id),
    };

    const desktopCol1X = desktopBoxes.parent1.x;

    // R1 (desktop): orphan detail sits on its own row above parent1, never sharing a row with parent1
    expect(desktopBoxes.parent1.y).toBeGreaterThan(desktopBoxes.orphanDetail.y + 40);
    expect(Math.abs(desktopBoxes.orphanDetail.x - (desktopCol1X + 12))).toBeLessThan(4);

    // R1 (desktop): parent1 starts in col 1; detail1a and detail1b follow on the same row
    expect(Math.abs(desktopBoxes.detail1a.y - desktopBoxes.parent1.y)).toBeLessThan(3);
    expect(Math.abs(desktopBoxes.detail1b.y - desktopBoxes.parent1.y)).toBeLessThan(3);
    expect(desktopBoxes.detail1a.x).toBeGreaterThan(desktopBoxes.parent1.x + desktopBoxes.parent1.width * 0.8);
    expect(desktopBoxes.detail1b.x).toBeGreaterThan(desktopBoxes.detail1a.x + desktopBoxes.detail1a.width * 0.8);

    // R1 (desktop): 3rd detail shot wraps cleanly onto the next line in col 1 (accounting for sm:ml-3 = 12px)
    expect(desktopBoxes.detail1c.y).toBeGreaterThan(desktopBoxes.parent1.y + 40);
    expect(Math.abs(desktopBoxes.detail1c.x - (desktopCol1X + 12))).toBeLessThan(4);

    // R1 (desktop): unaffiliated1 starts in col 1 on a new row below wrapped detail1c (does not share row)
    expect(desktopBoxes.unaffiliated1.y).toBeGreaterThan(desktopBoxes.detail1c.y + 40);
    expect(Math.abs(desktopBoxes.unaffiliated1.x - desktopCol1X)).toBeLessThan(3);

    // R1 (desktop): unaffiliated2 starts in col 1 on its own row below unaffiliated1
    expect(desktopBoxes.unaffiliated2.y).toBeGreaterThan(desktopBoxes.unaffiliated1.y + 40);
    expect(Math.abs(desktopBoxes.unaffiliated2.x - desktopCol1X)).toBeLessThan(3);

    // R1 (desktop): unlinked detail shot does not attach to unaffiliated2's row
    expect(desktopBoxes.unlinkedDetail.y).toBeGreaterThan(desktopBoxes.unaffiliated2.y + 40);
    expect(Math.abs(desktopBoxes.unlinkedDetail.x - desktopCol1X)).toBeLessThan(3);

    // Preserved 3-column card width on single-card rows
    expect(Math.abs(desktopBoxes.unaffiliated1.width - desktopBoxes.parent1.width)).toBeLessThan(3);
    expect(Math.abs(desktopBoxes.unaffiliated2.width - desktopBoxes.parent1.width)).toBeLessThan(3);

    // R2 (desktop): 20px bold monospace image numbers without horizontal overflow
    await assertSeqTypographyAndNoOverflow(page, section1Ids);

    // R3: section-wide lightbox navigation traverses all 8 photos in Section 1 across row groups
    await page.getByTestId(`img-strip-thumb-${orphanDetail.id}`).click();
    await expect(page.getByTestId("lightbox-overlay")).toBeVisible();
    const lightboxImg = page.getByTestId("img-lightbox-full");
    await expect(lightboxImg).toHaveAttribute("src", orphanDetail.objectStorageKey);

    for (let i = 1; i < section1Photos.length; i++) {
      await page.getByTestId("button-lightbox-next").click();
      await expect(lightboxImg).toHaveAttribute("src", section1Photos[i].objectStorageKey);
    }

    await page.getByTestId("button-lightbox-close").click();
    await expect(page.getByTestId("lightbox-overlay")).toHaveCount(0);

    // --- Mobile viewport (2-column grid) ---
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId(`strip-card-${parent1.id}`)).toBeVisible();

    const mobileBoxes = {
      orphanDetail: await getCardBox(page, orphanDetail.id),
      parent1: await getCardBox(page, parent1.id),
      detail1a: await getCardBox(page, detail1a.id),
      detail1b: await getCardBox(page, detail1b.id),
      detail1c: await getCardBox(page, detail1c.id),
      unaffiliated1: await getCardBox(page, unaffiliated1.id),
      unaffiliated2: await getCardBox(page, unaffiliated2.id),
      unlinkedDetail: await getCardBox(page, unlinkedDetail.id),
    };

    const mobileCol1X = mobileBoxes.parent1.x;

    // R1 (mobile): orphan detail on its own row above parent1
    expect(mobileBoxes.parent1.y).toBeGreaterThan(mobileBoxes.orphanDetail.y + 40);
    expect(Math.abs(mobileBoxes.orphanDetail.x - mobileCol1X)).toBeLessThan(3);

    // R1 (mobile): 2-column grid puts parent1 + detail1a on line 1, detail1b + detail1c on line 2
    expect(Math.abs(mobileBoxes.detail1a.y - mobileBoxes.parent1.y)).toBeLessThan(3);
    expect(mobileBoxes.detail1a.x).toBeGreaterThan(mobileBoxes.parent1.x + mobileBoxes.parent1.width * 0.8);
    expect(mobileBoxes.detail1b.y).toBeGreaterThan(mobileBoxes.parent1.y + 40);
    expect(Math.abs(mobileBoxes.detail1b.x - mobileCol1X)).toBeLessThan(3);
    expect(Math.abs(mobileBoxes.detail1c.y - mobileBoxes.detail1b.y)).toBeLessThan(3);
    expect(mobileBoxes.detail1c.x).toBeGreaterThan(mobileBoxes.detail1b.x + mobileBoxes.detail1b.width * 0.8);

    // R1 (mobile): unaffiliated1, unaffiliated2, and unlinkedDetail each start on their own row in col 1
    expect(mobileBoxes.unaffiliated1.y).toBeGreaterThan(mobileBoxes.detail1c.y + 40);
    expect(Math.abs(mobileBoxes.unaffiliated1.x - mobileCol1X)).toBeLessThan(3);

    expect(mobileBoxes.unaffiliated2.y).toBeGreaterThan(mobileBoxes.unaffiliated1.y + 40);
    expect(Math.abs(mobileBoxes.unaffiliated2.x - mobileCol1X)).toBeLessThan(3);

    expect(mobileBoxes.unlinkedDetail.y).toBeGreaterThan(mobileBoxes.unaffiliated2.y + 40);
    expect(Math.abs(mobileBoxes.unlinkedDetail.x - mobileCol1X)).toBeLessThan(3);

    // Preserved 2-column card width on single-card rows
    expect(Math.abs(mobileBoxes.unaffiliated1.width - mobileBoxes.parent1.width)).toBeLessThan(3);
    expect(Math.abs(mobileBoxes.unaffiliated2.width - mobileBoxes.parent1.width)).toBeLessThan(3);

    // R2 (mobile): 20px bold monospace image numbers without horizontal overflow
    await assertSeqTypographyAndNoOverflow(page, section1Ids);
  });
});
