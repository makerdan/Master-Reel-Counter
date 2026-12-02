/**
 * @feature multi-user-photo-concurrency
 *
 * Verifies that two approved collaborators can upload and annotate photos in
 * one disposable session without losing attribution, images, pins, or entries.
 * This is local browser coverage, not production or capacity testing.
 */
import sharp from "sharp";
import { observeUploadAttempts } from "./helpers/upload-attempts";
import { retainUploadFailure } from "./helpers/browser-failure-diagnostics";
import { traceMobileUploads } from "./mobile-upload-trace";
import { clerk as clerkTesting, setupClerkTestingToken } from "@clerk/testing/playwright";
import { parsePublishableKey } from "@clerk/shared/keys";
import type { APIRequestContext, BrowserContext, Page, Response } from "@playwright/test";
import { BASE_URL, test, expect, createEntryViaApi, createSessionViaApi } from "./fixtures";

type SavedPhoto = {
  id: number;
  userId: string;
  uploadedBy: string;
  objectStorageKey: string;
  originalFilename: string;
  width: number;
  height: number;
  aisle: string;
  section: string;
  notes: string;
};

function isResponseFor(response: Response, pathname: string, method: string): boolean {
  return new URL(response.url()).pathname === pathname &&
    response.request().method() === method;
}

async function dismissWelcomeIfVisible(page: Page): Promise<void> {
  const welcome = page.getByTestId("dialog-help-onboarding");
  if (await welcome.isVisible().catch(() => false)) {
    await welcome.getByRole("button", { name: "Not now", exact: true }).click();
  }
}

async function enterMobileFlow(page: Page): Promise<void> {
  const toggle = page.getByTestId("button-toggle-mobile");
  await expect(toggle).toBeVisible();
  if ((await toggle.textContent())?.trim() === "Mobile Flow") {
    await toggle.click();
  }
  await expect(toggle).toHaveText("Reel IDs");
  await expect(page.getByTestId("header-mobile-flow")).toBeVisible();
}

async function leaveMobileFlow(page: Page): Promise<void> {
  const toggle = page.getByTestId("button-toggle-mobile");
  await expect(toggle).toBeVisible();
  if ((await toggle.textContent())?.trim() === "Reel IDs") {
    await toggle.click();
  }
  await expect(toggle).toHaveText("Mobile Flow");
}

async function signInSecondCollaborator(
  context: BrowserContext,
  page: Page,
  emailAddress: string,
): Promise<string> {
  const frontendApiUrl = parsePublishableKey(
    process.env.VITE_CLERK_PUBLISHABLE_KEY,
  )?.frontendApi;
  if (!frontendApiUrl) {
    throw new Error("Concurrent photo browser test requires a valid Clerk publishable key");
  }
  await setupClerkTestingToken({ context, options: { frontendApiUrl } });
  await page.goto("/sign-in");
  await clerkTesting.signIn({ page, emailAddress });
  const identity = await context.request.get("/api/auth/user");
  expect(identity.status(), "the second browser must authenticate as its own approved user").toBe(200);
  const user = await identity.json() as { id?: string };
  if (!user.id) throw new Error("The second browser resolved no local user identity");
  return user.id;
}

async function generatedPhoto(
  width: number,
  height: number,
  color: { r: number; g: number; b: number },
): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: color },
  }).jpeg({ quality: 92 }).toBuffer();
}

async function captureMobilePhoto(
  page: Page,
  input: {
    aisle: string;
    section: string;
    note: string;
    filename: string;
    image: Buffer;
  },
): Promise<void> {
  await page.getByTestId("input-mobile-aisle").fill(input.aisle);
  await page.getByTestId("input-mobile-section").fill(input.section);
  await page.getByTestId("input-mobile-capture-notes").fill(input.note);
  const chooserPromise = page.waitForEvent("filechooser");
  await page.getByTestId("button-mobile-upload").click();
  const chooser = await chooserPromise;
  await chooser.setFiles({
    name: input.filename,
    mimeType: "image/jpeg",
    buffer: input.image,
  });
}

async function readJson<T>(request: APIRequestContext, path: string): Promise<T> {
  const response = await request.get(path);
  expect(response.ok(), `GET ${path} returned ${response.status()}: ${await response.text()}`).toBe(true);
  return response.json() as Promise<T>;
}

async function openTab(page: Page, testId: "tab-strip-mode" | "tab-photo-mode"): Promise<void> {
  await leaveMobileFlow(page);
  const tab = page.getByTestId(testId);
  await expect(tab).toBeVisible();
  await tab.click();
  await expect(tab).toHaveAttribute("data-state", "active");
}

async function expectStripImages(page: Page, photoIds: number[]): Promise<void> {
  await openTab(page, "tab-strip-mode");
  for (const id of photoIds) {
    const card = page.getByTestId(`strip-card-${id}`);
    await expect(card).toBeVisible();
    const image = page.getByTestId(`img-strip-thumb-${id}`);
    await image.scrollIntoViewIfNeeded();
    await expect.poll(() => image.evaluate((element: HTMLImageElement) => ({
      decoded: element.complete && element.naturalWidth > 0 && element.naturalHeight > 0,
      width: element.naturalWidth,
      height: element.naturalHeight,
    })), { timeout: 20_000 }).toMatchObject({ decoded: true });
  }
  await expect(page.locator('[data-testid^="strip-card-"]')).toHaveCount(photoIds.length);
}

async function expectPhotoModeImage(page: Page): Promise<void> {
  await openTab(page, "tab-photo-mode");
  await expect.poll(() => page.getByTestId("photo-viewer").locator("img").evaluate(
    (image: HTMLImageElement) => image.complete && image.naturalWidth > 0 && image.naturalHeight > 0,
  ), { timeout: 20_000 }).toBe(true);
}

async function expectStripNote(page: Page, photoId: number, note: string): Promise<void> {
  await page.getByTestId(`strip-card-${photoId}`).scrollIntoViewIfNeeded();
  const editor = page.getByTestId(`textarea-strip-notes-${photoId}`);
  if (!(await editor.isVisible().catch(() => false))) {
    await page.getByTestId(`button-strip-notes-${photoId}`).click();
  }
  await expect(editor).toHaveValue(note);
}

async function editPhotoNotes(
  page: Page,
  photoId: number,
  note: string,
): Promise<void> {
  const notesButton = page.getByTestId(`button-strip-notes-${photoId}`);
  if (!(await page.getByTestId(`textarea-strip-notes-${photoId}`).isVisible().catch(() => false))) {
    await notesButton.click();
  }
  const saveResponse = page.waitForResponse(response =>
    isResponseFor(response, `/api/photos/${photoId}`, "PATCH"));
  const editor = page.getByTestId(`textarea-strip-notes-${photoId}`);
  await editor.fill(note);
  await editor.press("Tab");
  const response = await saveResponse;
  expect(response.ok(), `photo note save returned ${response.status()}`).toBe(true);
}

async function editPhotoNotesWithOverlap(
  pages: [Page, Page],
  photoId: number,
  notes: [string, string],
): Promise<void> {
  let arrivals = 0;
  let releaseArrival!: () => void;
  let releaseFirst!: () => void;
  let releaseSecond!: () => void;
  const bothArrived = new Promise<void>(resolve => { releaseArrival = resolve; });
  const firstGate = new Promise<void>(resolve => { releaseFirst = resolve; });
  const secondGate = new Promise<void>(resolve => { releaseSecond = resolve; });
  const routePattern = `**/api/photos/${photoId}`;

  await Promise.all(pages.map(async (page, index) => {
    const editor = page.getByTestId(`textarea-strip-notes-${photoId}`);
    if (!(await editor.isVisible().catch(() => false))) {
      await page.getByTestId(`button-strip-notes-${photoId}`).click();
    }
    await page.route(routePattern, async route => {
      if (route.request().method() !== "PATCH") {
        await route.continue();
        return;
      }
      arrivals++;
      if (arrivals === 2) releaseArrival();
      await bothArrived;
      await (index === 0 ? firstGate : secondGate);
      await route.continue();
    });
  }));

  const firstSave = editPhotoNotes(pages[0], photoId, notes[0]);
  const secondSave = editPhotoNotes(pages[1], photoId, notes[1]);
  try {
    await expect.poll(() => arrivals, {
      message: "both collaborators' note saves must reach the controlled overlap barrier",
      timeout: 20_000,
    }).toBe(2);
    releaseFirst();
    await firstSave;
    releaseSecond();
    await secondSave;
  } finally {
    releaseArrival();
    releaseFirst();
    releaseSecond();
    await Promise.all(pages.map(page => page.unroute(routePattern)));
  }
}

async function addEntryFromPhotoPin(
  page: Page,
  photoNumber: 1 | 2,
  pinDetails: { wire: string; footage: string },
  sessionId: number,
): Promise<void> {
  await openTab(page, "tab-photo-mode");
  const photoNumberInput = page.getByTestId("input-photo-number-top");
  await expect(photoNumberInput).toHaveValue("01");
  if (photoNumber === 2) {
    await page.getByTestId("button-next-photo").click();
    await expect(photoNumberInput).toHaveValue("02");
  }
  await expect.poll(() => page.getByTestId("photo-viewer").locator("img").evaluate(
    (image: HTMLImageElement) => image.complete && image.naturalWidth > 0 && image.naturalHeight > 0,
  ), { timeout: 20_000 }).toBe(true);

  const viewer = page.getByTestId("photo-viewer");
  const bounds = await viewer.boundingBox();
  if (!bounds) throw new Error("Reel IDs photo viewer has no visible bounds");
  await viewer.click({ position: { x: bounds.width / 2, y: bounds.height / 2 } });
  await expect(page.getByTestId("pin-entry-row-0")).toBeVisible();
  await page.getByTestId("input-wire-details-0").fill(pinDetails.wire);
  await page.getByTestId("input-footage-0").fill(pinDetails.footage);
  const entriesPath = `/api/sessions/${sessionId}/entries`;
  const entryResponse = page.waitForResponse(response =>
    isResponseFor(response, entriesPath, "POST"));
  await expect(page.getByTestId("button-create-entries-from-pins")).toBeEnabled();
  await page.getByTestId("button-create-entries-from-pins").click();
  const response = await entryResponse;
  expect(response.ok(), `entry creation returned ${response.status()}: ${await response.text()}`).toBe(true);
}

async function readAndSortPhotos(request: APIRequestContext, sessionId: number): Promise<SavedPhoto[]> {
  const photos = await readJson<SavedPhoto[]>(request, `/api/sessions/${sessionId}/photos`);
  return [...photos].sort((a, b) => a.id - b.id);
}

test("two collaborators overlap Mobile Flow uploads and preserve shared photo and pin state @multi-user-photo-concurrency", async ({
  page: ownerPage,
  context: ownerContext,
  browser,
  request: ownerRequest,
  secondApprovedIdentity,
}, testInfo) => {
  // Two clients share one upload slot. Signing, PUT and local fallback have
  // their own deadlines, and busy replies add a persisted retry wait. The
  // default 10s action timeout must not truncate legitimate registration.
  const registrationTimeoutMs = 90_000;
  test.setTimeout(180_000);
  const observations: Record<string, unknown> = {
    scope: "isolated local browser run; no production writes or capacity claim",
    reproduction: [
      "Sign in two approved identities with independent browser contexts.",
      "Share one disposable session with the second identity as editor.",
      "Hold both Mobile Flow direct uploads until both requests have arrived.",
      "Switch between Photos Reel and Reel IDs, add entries on separate photos, then reload both clients.",
    ],
  };
  const session = await createSessionViaApi(ownerRequest, `Concurrent Photos ${Date.now()}`);
  let collaboratorId: number | undefined;
  let secondContext: BrowserContext | undefined;
  const uploadTraces: Awaited<ReturnType<typeof traceMobileUploads>>[] = [];
  let releaseUploads!: () => void;
  const bothUploadRequestsReleased = new Promise<void>(resolve => { releaseUploads = resolve; });
  // Bodies of accepted (200) direct uploads. The server admits one image
  // upload at a time, so overlapping requests may get a busy 503 that the
  // client waits out and resends; those attempts are tracked in uploadStatuses.
  const uploadBodies: Buffer[] = [];
  const rawUploadBodies: Buffer[] = [];
  const uploadStatuses: number[] = [];
  const uploadActors = new Set<Page>();
  const successfulUploads = new Map<Page, number>();
  const uploadEvidence: ReturnType<typeof observeUploadAttempts>[] = [];
  const photoReadCounts = [0, 0];
  const entryReadCounts = [0, 0];
  const watchPhotoReads = (clientPage: Page, index: number) => {
    clientPage.on("response", response => {
      if (isResponseFor(response, `/api/sessions/${session.id}/photos`, "GET")) {
        photoReadCounts[index]++;
      }
      if (isResponseFor(response, `/api/sessions/${session.id}/entries`, "GET")) {
        entryReadCounts[index]++;
      }
    });
  };
  watchPhotoReads(ownerPage, 0);

  try {
    const ownerIdentityResponse = await ownerRequest.get("/api/auth/user");
    expect(ownerIdentityResponse.status()).toBe(200);
    const ownerIdentity = await ownerIdentityResponse.json() as { id: string };
    const ownerSessionResponse = await ownerRequest.get(`/api/sessions/${session.id}`);
    expect(ownerSessionResponse.status()).toBe(200);
    expect((await ownerSessionResponse.json()).userId).toBe(ownerIdentity.id);

    const added = await ownerRequest.post(`/api/sessions/${session.id}/collaborators`, {
      data: { username: secondApprovedIdentity.userId, role: "editor" },
    });
    expect(added.ok(), `could not grant editor access: ${await added.text()}`).toBe(true);
    collaboratorId = (await added.json() as { id: number }).id;

    secondContext = await browser.newContext({
      baseURL: BASE_URL,
      storageState: { cookies: [], origins: [] },
      extraHTTPHeaders: { "x-replit-e2e": "1" },
      viewport: { width: 1280, height: 900 },
    });
    const collaboratorPage = await secondContext.newPage();
    watchPhotoReads(collaboratorPage, 1);
    const collaboratorIdentity = await signInSecondCollaborator(
      secondContext,
      collaboratorPage,
      secondApprovedIdentity.email,
    );
    expect(collaboratorIdentity).toBe(secondApprovedIdentity.userId);
    expect(collaboratorIdentity).not.toBe(ownerIdentity.id);

    const collaboratorSessionResponse = await secondContext.request.get(`/api/sessions/${session.id}`);
    expect(collaboratorSessionResponse.status()).toBe(200);
    expect((await collaboratorSessionResponse.json()).role).toBe("editor");

    await ownerPage.setViewportSize({ width: 1280, height: 900 });
    await Promise.all([
      ownerPage.goto(`/session/${session.id}?tab=strip`),
      collaboratorPage.goto(`/session/${session.id}?tab=strip`),
    ]);
    await Promise.all([
      dismissWelcomeIfVisible(ownerPage),
      dismissWelcomeIfVisible(collaboratorPage),
    ]);
    await Promise.all([
      expect(ownerPage.getByTestId("text-session-name")).toHaveText(session.name),
      expect(collaboratorPage.getByTestId("text-session-name")).toHaveText(session.name),
    ]);
    await Promise.all([
      enterMobileFlow(ownerPage),
      enterMobileFlow(collaboratorPage),
    ]);

    const photoSpecs = [
      {
        page: ownerPage,
        aisle: "A-OWNER",
        section: "011",
        note: "owner capture metadata",
        filename: "owner-concurrent.jpg",
        image: await generatedPhoto(41, 29, { r: 31, g: 91, b: 204 }),
      },
      {
        page: collaboratorPage,
        aisle: "B-EDITOR",
        section: "022",
        note: "editor capture metadata",
        filename: "editor-concurrent.jpg",
        image: await generatedPhoto(53, 37, { r: 208, g: 83, b: 34 }),
      },
    ] as const;

    for (const [actorIndex, { page: clientPage }] of photoSpecs.entries()) {
      uploadEvidence.push(observeUploadAttempts(
        clientPage.context(), clientPage === ownerPage ? "owner" : "editor", testInfo,
      ));
      uploadTraces.push(await traceMobileUploads(
        clientPage.context(), session.id, actorIndex === 0 ? "owner" : "editor",
      ));
      // Install the queue observer in the already-open document too. No captures
      // exist yet; reloading here preserves auth and starts the same real view.
      await clientPage.reload();
      await enterMobileFlow(clientPage);
      clientPage.on("response", response => {
        if (isResponseFor(response, "/api/uploads/direct", "POST")) {
          uploadStatuses.push(response.status());
          if (response.status() === 200) {
            uploadBodies.push(response.request().postDataBuffer() ?? Buffer.alloc(0));
            successfulUploads.set(clientPage, (successfulUploads.get(clientPage) ?? 0) + 1);
          }
        }
      });
      await clientPage.route("**/api/uploads/direct", async route => {
        if (route.request().method() !== "POST") {
          await route.continue();
          return;
        }
        const body = route.request().postDataBuffer() ?? Buffer.alloc(0);
        rawUploadBodies.push(body);
        uploadActors.add(clientPage);
        await bothUploadRequestsReleased;
        await route.continue();
      });
    }
    const photoRegistrationPath = `/api/sessions/${session.id}/photos`;
    const registrationResponses = photoSpecs.map(({ page: clientPage }) =>
      clientPage.waitForResponse(
        response => isResponseFor(response, photoRegistrationPath, "POST"),
        { timeout: registrationTimeoutMs },
      ));
    // Attach rejection handlers immediately: capture/barrier assertions may
    // fail before these waits are awaited. Still rethrow through Promise.all.
    for (const response of registrationResponses) void response.catch(() => {});
    const captureActions = Promise.all(photoSpecs.map(async ({ page: clientPage, ...input }) =>
      captureMobilePhoto(clientPage, input)));
    await expect.poll(() => uploadActors.size, {
      message: "both distinct clients must reach the direct-upload overlap barrier",
      timeout: 30_000,
    }).toBe(2);
    const captures = await Promise.all(photoSpecs.map(({ page: clientPage }, index) =>
      uploadTraces[index].snapshot(clientPage)));
    expect(captures.map(items => items.length), "one claimed capture in each held context").toEqual([1, 1]);
    expect(captures.flat().every(item => item.inFlight)).toBe(true);
    releaseUploads();
    await captureActions;
    const registeredResponses = await Promise.all(registrationResponses);
    for (const response of registeredResponses) {
      expect(response.ok(), `photo registration returned ${response.status()}: ${await response.text()}`).toBe(true);
    }
    // Response listeners finish on the browser's real request identity. Do not
    // read async route-continuation tails before they have settled.
    for (const [index, trace] of uploadTraces.entries()) {
      await trace.assertComplete(captures[index], [photoSpecs[index].page]);
    }
    expect(uploadStatuses).toHaveLength(rawUploadBodies.length);
    expect(uploadBodies).toHaveLength(2);
    expect(
      uploadStatuses.filter(status => status !== 200),
      "every extra upload attempt was a busy reply that the client waited out",
    ).toEqual(uploadStatuses.filter(status => status === 503 || status === 429));
    expect(uploadBodies.every(body => body.length > 0)).toBe(true);
    expect(rawUploadBodies.every(body => body.length > 0)).toBe(true);
    for (const evidence of uploadEvidence) {
      expect(evidence.records.filter(record => record.outcome === "successful")).toHaveLength(1);
      expect(evidence.registrations).toHaveLength(1);
      expect(evidence.registrations[0]).toMatchObject({ status: 200, outcome: "successful" });
      expect(evidence.records.every(record =>
        record.outcome === "successful" && record.status === 200
        || record.outcome === "rejected" && (record.status === 503 || record.status === 429),
      )).toBe(true);
      expect(evidence.records.every(record => record.fileSha256 && record.fileBytes! > 0)).toBe(true);
      expect(new Set(evidence.records.map(record => record.fileSha256)).size).toBe(1);
      for (let index = 1; index < evidence.records.length; index++) {
        expect(evidence.records[index - 1].outcome).toBe("rejected");
        expect(evidence.records[index].startedMs - evidence.records[index - 1].respondedMs!)
          .toBeGreaterThanOrEqual(500);
      }
    }
    expect(uploadEvidence.flatMap(evidence => evidence.records)).toHaveLength(rawUploadBodies.length);
    // Only the per-capture proven busy retries above may repeat; successful
    // writes and registrations may not.
    expect(photoSpecs.map(({ page: clientPage }) => successfulUploads.get(clientPage) ?? 0))
      .toEqual([1, 1]);

    const ownerPhotoIds = await readAndSortPhotos(ownerRequest, session.id);
    const collaboratorPhotoIds = await readAndSortPhotos(secondContext.request, session.id);
    expect(collaboratorPhotoIds).toEqual(ownerPhotoIds);
    expect(ownerPhotoIds).toHaveLength(2);
    expect(new Set(ownerPhotoIds.map(photo => photo.id)))
      .toEqual(new Set(uploadTraces.flatMap(trace => trace.registrations.map(item => item.photoId))));
    expect(new Set(ownerPhotoIds.map(photo => photo.id)).size).toBe(2);
    expect(new Set(ownerPhotoIds.map(photo => photo.objectStorageKey)).size).toBe(2);
    const ownerPhoto = ownerPhotoIds.find(photo => photo.aisle === "A-OWNER");
    const collaboratorPhoto = ownerPhotoIds.find(photo => photo.aisle === "B-EDITOR");
    expect(ownerPhoto).toBeDefined();
    expect(collaboratorPhoto).toBeDefined();
    expect(ownerPhoto).toMatchObject({
      userId: ownerIdentity.id,
      uploadedBy: "Playwright Owner",
      aisle: "A-OWNER",
      section: "011",
      notes: "owner capture metadata",
      width: 41,
      height: 29,
    });
    expect(collaboratorPhoto).toMatchObject({
      userId: collaboratorIdentity,
      uploadedBy: "Second Playwright",
      aisle: "B-EDITOR",
      section: "022",
      notes: "editor capture metadata",
      width: 53,
      height: 37,
    });
    for (const photo of ownerPhotoIds) {
      expect(photo.objectStorageKey).toMatch(/^\/uploads\/[A-Za-z0-9._-]+$/);
      expect(photo.originalFilename).toContain(
        `S${session.id}_P${String(photo.id).padStart(4, "0")}`,
      );
    }
    observations.uploads = ownerPhotoIds.map(photo => ({
      id: photo.id,
      objectStorageKey: photo.objectStorageKey,
      aisle: photo.aisle,
      section: photo.section,
      width: photo.width,
      height: photo.height,
      userId: photo.userId,
      uploadedBy: photo.uploadedBy,
    }));

    const photoIds = ownerPhotoIds.map(photo => photo.id);
    await Promise.all([
      leaveMobileFlow(ownerPage),
      leaveMobileFlow(collaboratorPage),
    ]);
    await Promise.all([
      ownerPage.getByTestId("tab-strip-mode").click(),
      collaboratorPage.getByTestId("tab-photo-mode").click(),
    ]);
    await Promise.all([
      expectStripImages(ownerPage, photoIds),
      expectPhotoModeImage(collaboratorPage),
    ]);
    await expect(collaboratorPage.getByTestId("online-users")).toBeVisible();
    await expect(ownerPage.getByTestId("online-users")).toBeVisible();
    await expect(collaboratorPage.getByTestId("avatar-online-0")).toBeVisible();

    const firstRemoteReadCount = photoReadCounts[1];
    const firstNote = "owner changed notes while editor used Reel IDs";
    await editPhotoNotes(ownerPage, ownerPhoto!.id, firstNote);
    await expect.poll(() => photoReadCounts[1], {
      message: "the editor's independent session view should refresh after the owner's photo update",
      timeout: 20_000,
    }).toBeGreaterThan(firstRemoteReadCount);

    const ownerEntryReadBaseline = entryReadCounts[0];
    await addEntryFromPhotoPin(
      collaboratorPage,
      2,
      { wire: "CONCURRENT-EDITOR-ENTRY", footage: "122" },
      session.id,
    );
    const firstSavedEntries = await readJson<Array<{ id: number; userId: string; photoId: number | null }>>(
      ownerRequest,
      `/api/sessions/${session.id}/entries`,
    );
    expect(firstSavedEntries).toHaveLength(1);
    expect(firstSavedEntries[0]).toMatchObject({
      userId: collaboratorIdentity,
      photoId: collaboratorPhoto!.id,
    });
    const firstSavedPins = await readJson<Array<{ id: number; photoId: number; entryId: number | null }>>(
      ownerRequest,
      `/api/sessions/${session.id}/pins`,
    );
    expect(firstSavedPins).toHaveLength(1);
    expect(firstSavedPins[0]).toMatchObject({
      photoId: collaboratorPhoto!.id,
      entryId: firstSavedEntries[0]!.id,
    });
    await expect.poll(() => entryReadCounts[0], {
      message: "the editor's saved entry should reach the owner's session view in real time",
      timeout: 20_000,
    }).toBeGreaterThan(ownerEntryReadBaseline);

    await Promise.all([
      openTab(ownerPage, "tab-photo-mode"),
      expectStripImages(collaboratorPage, photoIds),
    ]);
    const collaboratorEntryReadBaseline = entryReadCounts[1];
    await addEntryFromPhotoPin(
      ownerPage,
      1,
      { wire: "CONCURRENT-OWNER-ENTRY", footage: "245" },
      session.id,
    );
    await expect.poll(() => entryReadCounts[1], {
      message: "the owner's saved entry should reach the editor's session view in real time",
      timeout: 20_000,
    }).toBeGreaterThan(collaboratorEntryReadBaseline);
    const secondNote = "editor changed notes while owner used Reel IDs";
    const ownerPhotoReadBaseline = photoReadCounts[0];
    await editPhotoNotes(collaboratorPage, collaboratorPhoto!.id, secondNote);
    await expect.poll(() => photoReadCounts[0], {
      message: "the owner's Reel IDs view should refresh after the editor's photo update",
      timeout: 20_000,
    }).toBeGreaterThan(ownerPhotoReadBaseline);

    await Promise.all([
      openTab(ownerPage, "tab-strip-mode"),
      openTab(collaboratorPage, "tab-strip-mode"),
    ]);
    const concurrentNotes = [
      "owner overlapping note save",
      "editor overlapping note save",
    ] as const;
    const noteReadBaselines = [...photoReadCounts];
    await editPhotoNotesWithOverlap(
      [ownerPage, collaboratorPage],
      ownerPhoto!.id,
      [concurrentNotes[0], concurrentNotes[1]],
    );
    await Promise.all([0, 1].map(index => expect.poll(() => photoReadCounts[index], {
      message: `client ${index + 1} should refetch the photo after overlapping note saves`,
      timeout: 20_000,
    }).toBeGreaterThan(noteReadBaselines[index]!)));
    for (const clientRequest of [ownerRequest, secondContext.request]) {
      const realtimePhotos = await readAndSortPhotos(clientRequest, session.id);
      expect(realtimePhotos.find(photo => photo.id === ownerPhoto!.id)?.notes)
        .toBe(concurrentNotes[1]);
    }

    const ownerPinEntry = await createEntryViaApi(ownerRequest, session.id, {
      aisle: ownerPhoto!.aisle,
      section: ownerPhoto!.section,
      category: "CONCURRENT-OWNER-PIN",
      photoId: ownerPhoto!.id,
    });
    const collaboratorPinEntry = await createEntryViaApi(secondContext.request, session.id, {
      aisle: ownerPhoto!.aisle,
      section: ownerPhoto!.section,
      category: "CONCURRENT-EDITOR-PIN",
      photoId: ownerPhoto!.id,
    });
    const concurrentPinBodies = [
      {
        photoId: ownerPhoto!.id,
        entryId: ownerPinEntry.id,
        draftClientId: `concurrent-owner-${Date.now()}`,
        label: "CONCURRENT-OWNER-PIN",
        xPercent: 23.25,
        yPercent: 71.5,
        reelCount: 1,
      },
      {
        photoId: ownerPhoto!.id,
        entryId: collaboratorPinEntry.id,
        draftClientId: `concurrent-editor-${Date.now()}`,
        label: "CONCURRENT-EDITOR-PIN",
        xPercent: 76.75,
        yPercent: 28.5,
        reelCount: 1,
      },
    ] as const;
    let pinRequestsStarted = 0;
    let releasePinArrival!: () => void;
    let releasePinRequests!: () => void;
    const bothPinRequestsStarted = new Promise<void>(resolve => { releasePinArrival = resolve; });
    const pinRequestGate = new Promise<void>(resolve => { releasePinRequests = resolve; });
    const pinRoute = `**/api/photos/${ownerPhoto!.id}/pins`;
    await Promise.all([ownerPage, collaboratorPage].map(page => page.route(pinRoute, async route => {
      if (route.request().method() !== "POST") {
        await route.continue();
        return;
      }
      pinRequestsStarted++;
      if (pinRequestsStarted === 2) releasePinArrival();
      await bothPinRequestsStarted;
      await pinRequestGate;
      await route.continue();
    })));
    const pinWrites = [ownerPage, collaboratorPage].map(async (clientPage, index) =>
      clientPage.evaluate(async ({ photoId, body }) => {
        const response = await fetch(`/api/photos/${photoId}/pins`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        return { status: response.status, body: await response.json() };
      }, { photoId: ownerPhoto!.id, body: concurrentPinBodies[index]! }));
    let createdPins: Array<Awaited<(typeof pinWrites)[number]>>;
    try {
      await expect.poll(() => pinRequestsStarted, {
        message: "both collaborators' pin saves must wait at the same-photo overlap barrier",
        timeout: 20_000,
      }).toBe(2);
      releasePinRequests();
      createdPins = await Promise.all(pinWrites);
    } finally {
      releasePinArrival();
      releasePinRequests();
      await Promise.all([ownerPage, collaboratorPage].map(page => page.unroute(pinRoute)));
    }
    for (const [index, result] of createdPins.entries()) {
      expect(result.status, `collaborator ${index + 1} pin save should succeed`).toBe(200);
      expect(result.body).toMatchObject({
        photoId: ownerPhoto!.id,
        entryId: index === 0 ? ownerPinEntry.id : collaboratorPinEntry.id,
        draftClientId: concurrentPinBodies[index]!.draftClientId,
        label: concurrentPinBodies[index]!.label,
        xPercent: concurrentPinBodies[index]!.xPercent,
        yPercent: concurrentPinBodies[index]!.yPercent,
      });
    }
    const concurrentPinIds = createdPins.map(result => (result.body as { id: number }).id);

    const savedPhotos = await readAndSortPhotos(ownerRequest, session.id);
    const collaboratorSavedPhotos = await readAndSortPhotos(secondContext.request, session.id);
    expect(collaboratorSavedPhotos).toEqual(savedPhotos);
    expect(savedPhotos).toHaveLength(2);
    expect(savedPhotos.find(photo => photo.id === ownerPhoto!.id)).toMatchObject({
      id: ownerPhoto!.id,
      userId: ownerIdentity.id,
      uploadedBy: "Playwright Owner",
      objectStorageKey: ownerPhoto!.objectStorageKey,
      originalFilename: ownerPhoto!.originalFilename,
      width: 41,
      height: 29,
      aisle: "A-OWNER",
      section: "011",
      notes: concurrentNotes[1],
    });
    expect(savedPhotos.find(photo => photo.id === collaboratorPhoto!.id)).toMatchObject({
      id: collaboratorPhoto!.id,
      userId: collaboratorIdentity,
      uploadedBy: "Second Playwright",
      objectStorageKey: collaboratorPhoto!.objectStorageKey,
      originalFilename: collaboratorPhoto!.originalFilename,
      width: 53,
      height: 37,
      aisle: "B-EDITOR",
      section: "022",
      notes: secondNote,
    });

    const savedEntries = await readJson<Array<{ id: number; userId: string; photoId: number | null }>>(
      ownerRequest,
      `/api/sessions/${session.id}/entries`,
    );
    const savedPins = await readJson<Array<{
      id: number;
      photoId: number;
      entryId: number | null;
      draftClientId: string | null;
      label: string | null;
      xPercent: number;
      yPercent: number;
    }>>(
      ownerRequest,
      `/api/sessions/${session.id}/pins`,
    );
    expect(savedEntries).toHaveLength(4);
    expect(new Set(savedEntries.map(entry => entry.id)).size).toBe(4);
    expect(new Set(savedPins.map(pin => pin.id)).size).toBe(4);
    expect(savedEntries.filter(entry => entry.id === ownerPinEntry.id)[0]?.userId).toBe(ownerIdentity.id);
    expect(savedEntries.filter(entry => entry.id === collaboratorPinEntry.id)[0]?.userId).toBe(collaboratorIdentity);
    const samePhotoConcurrentPins = savedPins.filter(pin => concurrentPinIds.includes(pin.id));
    expect(samePhotoConcurrentPins).toHaveLength(2);
    for (const expectedPin of concurrentPinBodies) {
      expect(samePhotoConcurrentPins).toContainEqual(expect.objectContaining({
        photoId: ownerPhoto!.id,
        entryId: expectedPin.entryId,
        draftClientId: expectedPin.draftClientId,
        label: expectedPin.label,
        xPercent: expectedPin.xPercent,
        yPercent: expectedPin.yPercent,
      }));
    }
    expect(samePhotoConcurrentPins.every(pin => pin.photoId === ownerPhoto!.id)).toBe(true);
    expect(savedPins).toHaveLength(4);
    expect(savedPins.every(pin => savedEntries.some(entry =>
      entry.id === pin.entryId && entry.photoId === pin.photoId,
    ))).toBe(true);

    await Promise.all([
      expectStripImages(ownerPage, photoIds),
      openTab(collaboratorPage, "tab-photo-mode"),
    ]);
    await Promise.all([
      ownerPage.reload(),
      collaboratorPage.reload(),
    ]);
    await Promise.all([
      dismissWelcomeIfVisible(ownerPage),
      dismissWelcomeIfVisible(collaboratorPage),
    ]);
    await Promise.all([
      expectStripImages(ownerPage, photoIds),
      expectStripImages(collaboratorPage, photoIds),
    ]);
    for (const photo of savedPhotos) {
      await Promise.all([
        expectStripNote(ownerPage, photo.id, photo.notes),
        expectStripNote(collaboratorPage, photo.id, photo.notes),
      ]);
    }

    for (const [clientPage, identityId] of [
      [ownerPage, ownerIdentity.id],
      [collaboratorPage, collaboratorIdentity],
    ] as const) {
      const saved = await readAndSortPhotos(clientPage.context().request, session.id);
      expect(saved).toEqual(savedPhotos);
      const entries = await readJson<Array<{ id: number; userId: string; photoId: number | null }>>(
        clientPage.context().request,
        `/api/sessions/${session.id}/entries`,
      );
      const pins = await readJson<Array<{
        id: number;
        photoId: number;
        entryId: number | null;
        draftClientId: string | null;
        label: string | null;
        xPercent: number;
        yPercent: number;
      }>>(
        clientPage.context().request,
        `/api/sessions/${session.id}/pins`,
      );
      expect(entries).toEqual(savedEntries);
      expect(pins).toEqual(savedPins);
      expect(entries.some(entry => entry.userId === identityId)).toBe(true);
    }

    await Promise.all([
      expectPhotoModeImage(ownerPage),
      expectPhotoModeImage(collaboratorPage),
    ]);
    const photoOrder = [...savedPhotos].sort((a, b) =>
      a.aisle.localeCompare(b.aisle) ||
      Number.parseInt(a.section, 10) - Number.parseInt(b.section, 10) ||
      a.id - b.id);
    for (const [index, photo] of photoOrder.entries()) {
      if (index > 0) {
        await ownerPage.getByTestId("button-next-photo").click();
        await expect(ownerPage.getByTestId("input-photo-number-top"))
          .toHaveValue(String(index + 1).padStart(2, "0"));
      }
      await expect(ownerPage.locator('[data-testid^="pin-committed-"]')).toHaveCount(
        savedPins.filter(pin => pin.photoId === photo.id).length,
      );
      for (const pin of samePhotoConcurrentPins.filter(candidate => candidate.photoId === photo.id)) {
        const marker = ownerPage.getByTestId(`pin-committed-committed-${pin.id}`);
        await expect(marker).toBeVisible();
        await expect.poll(() => marker.evaluate(element => ({
          left: (element as HTMLElement).style.left,
          top: (element as HTMLElement).style.top,
        }))).toEqual({
          left: `${pin.xPercent}%`,
          top: `${pin.yPercent}%`,
        });
      }
    }
    for (const [index, photo] of photoOrder.entries()) {
      if (index > 0) {
        await collaboratorPage.getByTestId("button-next-photo").click();
        await expect(collaboratorPage.getByTestId("input-photo-number-top"))
          .toHaveValue(String(index + 1).padStart(2, "0"));
      }
      await expect(collaboratorPage.locator('[data-testid^="pin-committed-"]')).toHaveCount(
        savedPins.filter(pin => pin.photoId === photo.id).length,
      );
      for (const pin of samePhotoConcurrentPins.filter(candidate => candidate.photoId === photo.id)) {
        const marker = collaboratorPage.getByTestId(`pin-committed-committed-${pin.id}`);
        await expect(marker).toBeVisible();
        await expect.poll(() => marker.evaluate(element => ({
          left: (element as HTMLElement).style.left,
          top: (element as HTMLElement).style.top,
        }))).toEqual({
          left: `${pin.xPercent}%`,
          top: `${pin.yPercent}%`,
        });
      }
    }

    observations.concurrentSamePhotoEdits = {
      noteConflict: "last successful PATCH wins; writes were released owner first, editor second",
      finalNote: concurrentNotes[1],
      pinIds: concurrentPinIds,
      pinClientIds: concurrentPinBodies.map(pin => pin.draftClientId),
      pinPositions: concurrentPinBodies.map(pin => ({
        xPercent: pin.xPercent,
        yPercent: pin.yPercent,
      })),
      entryIds: [ownerPinEntry.id, collaboratorPinEntry.id],
      realtimePhotoReadCounts: [...photoReadCounts],
    };
    observations.persisted = {
      photoIds: savedPhotos.map(photo => photo.id),
      pinIds: savedPins.map(pin => pin.id),
      entryIds: savedEntries.map(entry => entry.id),
      ownerIdentity: ownerIdentity.id,
      editorIdentity: collaboratorIdentity,
      productionBehaviorVerified: false,
      capacityTested: false,
    };
    await testInfo.attach("concurrent-photo-workflow-observation", {
      body: JSON.stringify(observations, null, 2),
      contentType: "application/json",
    });
  } catch (error) {
    await retainUploadFailure(testInfo, uploadEvidence, registrationTimeoutMs).catch(() => {
      console.warn("Safe upload failure diagnostics could not be saved");
    });
    observations.failure = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    for (const evidence of uploadEvidence) evidence.finish();
    releaseUploads();
    for (const trace of uploadTraces) {
      await trace.attach(testInfo).catch(() => {});
      trace.dispose();
    }
    if (secondContext) await secondContext.close().catch(() => {});
    if (collaboratorId !== undefined) {
      const removed = await ownerRequest.delete(
        `/api/sessions/${session.id}/collaborators/${collaboratorId}`,
      ).catch(() => null);
      if (removed && removed.status() !== 200 && removed.status() !== 404) {
        observations.cleanupFailure = `collaborator cleanup returned HTTP ${removed.status()}`;
      }
    }
    await testInfo.attach("concurrent-photo-workflow-observation", {
      body: JSON.stringify(observations, null, 2),
      contentType: "application/json",
    }).catch(() => {});
  }
});
