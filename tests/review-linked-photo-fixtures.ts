import sharp from "sharp";
import pg from "pg";
import type { APIRequestContext, Page } from "@playwright/test";
import { createEntryViaApi, createSessionViaApi, expect } from "./fixtures";

export type ReviewPhoto = {
  id: number;
  objectStorageKey: string;
  originalFilename: string;
  createdAt: string;
};

const cachedPngByColor = new Map<string, Promise<Buffer>>();

function pngBufferForColor(color: string): Promise<Buffer> {
  let pending = cachedPngByColor.get(color);
  if (!pending) {
    pending = sharp({
      create: { width: 160, height: 160, channels: 3, background: color },
    }).png().toBuffer();
    cachedPngByColor.set(color, pending);
  }
  return pending;
}

export async function addPhoto(
  request: APIRequestContext,
  sessionId: number,
  color: string,
  relationship: Record<string, unknown> = {},
): Promise<ReviewPhoto> {
  const buffer = await pngBufferForColor(color);
  let uploaded = await request.post("/api/uploads/direct", {
    multipart: { file: { name: "review-evidence.png", mimeType: "image/png", buffer } },
  });
  for (let attempt = 0; attempt < 3 && uploaded.status() === 503; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)));
    uploaded = await request.post("/api/uploads/direct", {
      multipart: { file: { name: "review-evidence.png", mimeType: "image/png", buffer } },
    });
  }
  expect(uploaded.ok(), await uploaded.text()).toBe(true);
  const { objectPath } = await uploaded.json();
  const registered = await request.post(`/api/sessions/${sessionId}/photos`, {
    data: {
      objectStorageKey: objectPath,
      originalFilename: "review-evidence.png",
      mimeType: "image/png",
      fileSize: buffer.length,
      isDetailShot: false,
      ...relationship,
    },
  });
  expect(registered.ok(), await registered.text()).toBe(true);
  return registered.json();
}

export async function createReviewEvidence(request: APIRequestContext) {
  const session = await createSessionViaApi(request, `Review evidence ${Date.now()}`);
  const overview = await addPhoto(request, session.id, "#149650");
  const otherParent = await addPhoto(request, session.id, "#991199");
  // Exact stored whitespace/case is intentional, not a normalized label.
  const label = " Reel A ";
  const pinResponse = await request.post(`/api/photos/${overview.id}/pins`, {
    data: { xPercent: 25, yPercent: 35, label },
  });
  expect(pinResponse.ok(), await pinResponse.text()).toBe(true);
  const pin = await pinResponse.json() as { id: number };
  const linked: ReviewPhoto[] = [];
  for (const color of ["#cc2222", "#2244cc", "#cc9922", "#229999", "#883399", "#112266", "#dd6622"]) {
    linked.push(await addPhoto(request, session.id, color, {
      isDetailShot: true, parentPhotoId: overview.id, linkedPinLabel: label,
    }));
  }
  const nonmatches = [
    await addPhoto(request, session.id, "#ff00ff", {
      isDetailShot: true, parentPhotoId: otherParent.id, linkedPinLabel: label,
    }),
    await addPhoto(request, session.id, "#ff00ff", {
      isDetailShot: true, parentPhotoId: overview.id, linkedPinLabel: "another reel",
    }),
    await addPhoto(request, session.id, "#ff00ff", {
      isDetailShot: true, parentPhotoId: overview.id,
    }),
    await addPhoto(request, session.id, "#ff00ff", {
      isDetailShot: false, parentPhotoId: overview.id, linkedPinLabel: label,
    }),
    await addPhoto(request, session.id, "#ff00ff", {
      isDetailShot: true, parentPhotoId: overview.id, linkedPinLabel: "reel a",
    }),
  ];
  // Entry comes from a detail, but the real committed pin belongs to overview.
  const entry = await createEntryViaApi(request, session.id, { photoId: linked[0].id });
  const persistedPins = await request.get(`/api/sessions/${session.id}/pins`);
  expect(persistedPins.ok()).toBe(true);
  expect(await persistedPins.json()).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: pin.id, photoId: overview.id, entryId: entry.id, label }),
  ]));
  const noLinkEntry = await createEntryViaApi(request, session.id, { photoId: otherParent.id, section: "2" });
  const noLinkPinResponse = await request.post(`/api/photos/${otherParent.id}/pins`, {
    data: { xPercent: 50, yPercent: 50, label: "NO-LINKS", entryId: noLinkEntry.id },
  });
  expect(noLinkPinResponse.ok(), await noLinkPinResponse.text()).toBe(true);
  const noPhotoEntry = await createEntryViaApi(request, session.id, { section: "3" });
  // Real persisted timestamps deliberately disagree with ID order. The last two
  // share a timestamp to prove the explicit descending-ID tie breaker.
  if (!process.env.DATABASE_URL) throw new Error("Review fixture requires its isolated browser database");
  const database = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await database.connect();
  try {
    for (let index = 0; index < linked.length; index++) {
      const rank = index === 0 ? 10 : index;
      await database.query(
        "UPDATE photos SET created_at = $1 WHERE id = $2 AND session_id = $3",
        [new Date(Date.UTC(2025, 0, 1, 0, 0, index >= 5 ? 5 : rank)), linked[index].id, session.id],
      );
    }
  } finally {
    await database.end();
  }
  const storedPhotosResponse = await request.get(`/api/sessions/${session.id}/photos`);
  expect(storedPhotosResponse.ok()).toBe(true);
  const storedPhotos = await storedPhotosResponse.json() as ReviewPhoto[];
  const linkedIds = new Set(linked.map(photo => photo.id));
  const expected = storedPhotos.filter(photo => linkedIds.has(photo.id)).sort((a, b) =>
    new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime() || b.id - a.id,
  );
  expect(expected.map(photo => photo.id)).toEqual([
    linked[0].id, linked[6].id, linked[5].id, linked[4].id, linked[3].id, linked[2].id, linked[1].id,
  ]);
  return { session, overview, otherParent, pin, entry, noLinkEntry, noPhotoEntry, expected, nonmatches };
}

export async function openReview(page: Page, sessionId: number) {
  await page.addLocatorHandler(page.getByTestId("dialog-help-onboarding"), async dialog => {
    await dialog.getByRole("button", { name: "Not now", exact: true }).click();
  });
  await page.goto(`/session/${sessionId}`);
  await enterReview(page);
}

export async function enterReview(page: Page) {
  const modeToggle = page.getByTestId("button-toggle-mobile");
  await expect(modeToggle).toBeVisible();
  if ((await modeToggle.textContent())?.trim() === "Reel IDs") {
    await modeToggle.click();
  }
  await page.getByTestId("tab-review-mode").click();
  await expect(page.getByTestId("review-tab-container")).toBeVisible();
  await expect(page.getByTestId("text-review-cohort-pending")).toBeHidden();
}

export async function expectOverviewCrop(page: Page, overview: ReviewPhoto) {
  const canvas = page.getByTestId("canvas-review-thumbnail");
  await expect(canvas).toBeVisible();
  await expect(canvas).toHaveAttribute("data-photo-url", overview.objectStorageKey);
  // Read the real canvas: a green overview cannot be silently replaced by one
  // of the differently colored detail photos even if metadata stays correct.
  await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) =>
    Array.from(element.getContext("2d")!.getImageData(130, 130, 1, 1).data),
  )).toEqual([20, 150, 80, 255]);
}

export async function expectLinkedSet(page: Page, expected: ReviewPhoto[]) {
  const strip = page.getByTestId("review-linked-photos");
  await expect(strip).toBeVisible();
  await expect(strip.locator('[data-testid^="button-review-linked-photo-"]')).toHaveCount(expected.length);
  expect(await strip.locator('[data-testid^="button-review-linked-photo-"]').evaluateAll(elements =>
    elements.map(element => Number(element.getAttribute("data-testid")!.split("-").at(-1))),
  )).toEqual(expected.map(photo => photo.id));
  for (const photo of expected) {
    const image = page.getByTestId(`img-review-linked-photo-${photo.id}`);
    await expect(image).toHaveAttribute("src", photo.objectStorageKey);
    await expect(page.getByTestId(`button-review-linked-photo-${photo.id}`))
      .toHaveAccessibleName(new RegExp(photo.originalFilename.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  }
}
