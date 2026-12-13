import {
  test,
  expect,
  createSessionViaApi,
  createEntryViaApi,
  uploadTestPhoto,
} from "./fixtures";
import { dismissWelcome } from "./footage-helpers";

async function createNoPinEntry(request: Parameters<typeof createEntryViaApi>[0], sessionId: number, reelTag: string) {
  const photo = await uploadTestPhoto(request, sessionId);
  const entry = await createEntryViaApi(request, sessionId, {
    aisle: "A",
    section: "1",
    reelTag,
  });
  const linkResponse = await request.patch(`/api/entries/${entry.id}`, {
    data: { photoId: photo.id },
  });
  expect(linkResponse.ok(), await linkResponse.text()).toBe(true);
  return entry;
}

test("Flagged tab and Table View distinguish No Pin from No Photo entries", async ({ page, request }) => {
  const session = await createSessionViaApi(request, `No Pin and No Photo ${Date.now()}`);
  const noPinEntry = await createNoPinEntry(request, session.id, "LINKED-NO-PIN");
  const noPhotoEntry = await createEntryViaApi(request, session.id, {
    aisle: "A",
    section: "1",
    reelTag: "NO-LINKED-PHOTO",
  });

  await page.goto(`/session/${session.id}`);
  await dismissWelcome(page);
  await page.getByTestId("tab-flagged-mode").click();

  const noPinSection = page.getByTestId("section-no-pin");
  const noPhotoSection = page.getByTestId("section-no-photo");
  await expect(noPinSection).toContainText("Entries Without Pin Markers (1)");
  await expect(noPinSection).toContainText("Photo linked — missing pin marker");
  await expect(noPhotoSection).toContainText("Entries Without Photos (1)");
  await expect(noPhotoSection).toContainText("No photo linked");
  await expect(noPinSection.getByTestId(`button-issue-edit-entry-${noPinEntry.id}`)).toBeVisible();
  await expect(noPinSection.getByTestId(`button-issue-delete-entry-${noPinEntry.id}`)).toBeVisible();
  await expect(noPhotoSection.getByTestId(`button-issue-edit-entry-${noPhotoEntry.id}`)).toBeVisible();
  await expect(noPhotoSection.getByTestId(`button-issue-delete-entry-${noPhotoEntry.id}`)).toBeVisible();

  const noPinChip = page.getByTestId("chip-no-pin");
  const noPhotoChip = page.getByTestId("chip-no-photo");
  await expect(noPinChip).toContainText("1");
  await expect(noPhotoChip).toContainText("1");

  await noPinChip.click();
  await expect(page.getByTestId(`row-entry-${noPinEntry.id}`)).toBeVisible();
  await expect(page.getByTestId(`row-entry-${noPhotoEntry.id}`)).toHaveCount(0);
  await noPinChip.click();
  await noPhotoChip.click();
  await expect(page.getByTestId(`row-entry-${noPhotoEntry.id}`)).toBeVisible();
  await expect(page.getByTestId(`row-entry-${noPinEntry.id}`)).toHaveCount(0);
});

test("Flagged tab hides the empty missing-photo bucket", async ({ page, request }) => {
  const noPinSession = await createSessionViaApi(request, `Only No Pin ${Date.now()}`);
  const noPinEntry = await createNoPinEntry(request, noPinSession.id, "ONLY-NO-PIN");
  await page.goto(`/session/${noPinSession.id}`);
  await dismissWelcome(page);
  await page.getByTestId("tab-flagged-mode").click();
  await expect(page.getByTestId("section-no-pin")).toContainText("Entries Without Pin Markers (1)");
  await expect(page.getByTestId("section-no-photo")).toHaveCount(0);
  await expect(page.getByTestId(`text-issue-photo-status-${noPinEntry.id}`)).toHaveText("Photo linked — missing pin marker");
  await expect(page.getByTestId("chip-no-pin")).toContainText("1");
  await expect(page.getByTestId("chip-no-photo")).toHaveCount(0);

  const noPhotoSession = await createSessionViaApi(request, `Only No Photo ${Date.now()}`);
  const noPhotoEntry = await createEntryViaApi(request, noPhotoSession.id, {
    aisle: "A",
    section: "1",
    reelTag: "ONLY-NO-PHOTO",
  });
  await page.goto(`/session/${noPhotoSession.id}`);
  await dismissWelcome(page);
  await page.getByTestId("tab-flagged-mode").click();
  await expect(page.getByTestId("section-no-pin")).toHaveCount(0);
  await expect(page.getByTestId("section-no-photo")).toContainText("Entries Without Photos (1)");
  await expect(page.getByTestId(`text-issue-photo-status-${noPhotoEntry.id}`)).toHaveText("No photo linked");
  await expect(page.getByTestId("chip-no-pin")).toHaveCount(0);
  await expect(page.getByTestId("chip-no-photo")).toContainText("1");
});

for (const scenario of [
  {
    name: "No Pin only",
    noPinCount: 1,
    noPhotoCount: 0,
    title: "Entries Without Pin Markers (PDF Export)",
  },
  {
    name: "No Photo only",
    noPinCount: 0,
    noPhotoCount: 1,
    title: "Entries Without Photos (PDF Export)",
  },
  {
    name: "mixed No Pin and No Photo",
    noPinCount: 1,
    noPhotoCount: 1,
    title: "Entries With No Pin or No Photo (PDF Export)",
  },
]) {
  test(`Standard PDF warning describes ${scenario.name} entries`, async ({ page, request }) => {
    const session = await createSessionViaApi(request, `PDF warning ${scenario.name} ${Date.now()}`);
    if (scenario.noPinCount) {
      await createNoPinEntry(request, session.id, "WARNING-NO-PIN");
    }
    if (scenario.noPhotoCount) {
      await createEntryViaApi(request, session.id, {
        aisle: "A",
        section: "1",
        reelTag: "WARNING-NO-PHOTO",
      });
    }

    await page.goto(`/session/${session.id}`);
    await dismissWelcome(page);
    await page.getByTestId("button-export").click();
    await page.getByTestId("button-export-pdf").click();

    await expect(page.getByRole("heading", { name: scenario.title })).toBeVisible();
    if (scenario.noPinCount) {
      await expect(page.getByTestId("pdf-warning-no-pin")).toContainText("1 entry has a linked photo but no pin marker");
      await expect(page.getByTestId("pdf-warning-no-pin")).toContainText("Entries Without Pin Markers");
    } else {
      await expect(page.getByTestId("pdf-warning-no-pin")).toHaveCount(0);
    }
    if (scenario.noPhotoCount) {
      await expect(page.getByTestId("pdf-warning-no-photo")).toContainText("1 entry has no linked photo");
      await expect(page.getByTestId("pdf-warning-no-photo")).toContainText("Entries Without Photos");
    } else {
      await expect(page.getByTestId("pdf-warning-no-photo")).toHaveCount(0);
    }
    await expect(page.getByText(/Unpinned/i)).toHaveCount(0);
  });
}
