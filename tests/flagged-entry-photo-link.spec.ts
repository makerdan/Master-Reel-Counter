import {
  test,
  expect,
  createSessionViaApi,
  createEntryViaApi,
  uploadTestPhoto,
} from "./fixtures";
import { dismissWelcome } from "./footage-helpers";

test("Flagged entries can link a session photo without changing pins", async ({
  page,
  request,
  cleanupIds,
}) => {
  const session = await createSessionViaApi(request, `Flagged photo link ${Date.now()}`);
  cleanupIds.push(session.id);
  const photo = await uploadTestPhoto(request, session.id);
  const entry = await createEntryViaApi(request, session.id, {
    reelTag: "UNPINNED-LINK-TARGET",
    photoId: null,
  });
  const createdPinResponse = await request.post(`/api/photos/${photo.id}/pins`, {
    data: {
      xPercent: 40,
      yPercent: 60,
      label: "77",
      reelCount: 1,
      flagged: true,
      flagReason: "Keep this existing pin unchanged",
    },
  });
  expect(createdPinResponse.ok(), await createdPinResponse.text()).toBe(true);

  const initialPinsResponse = await request.get(`/api/sessions/${session.id}/pins`);
  expect(initialPinsResponse.ok(), await initialPinsResponse.text()).toBe(true);
  const initialPins = await initialPinsResponse.json();
  expect(initialPins).toHaveLength(1);

  const pinWriteRequests: string[] = [];
  page.on("request", (browserRequest) => {
    const { pathname } = new URL(browserRequest.url());
    if (
      browserRequest.method() !== "GET" &&
      /^\/api\/(?:pins\/\d+(?:\/flag)?|photos\/\d+\/pins)/.test(pathname)
    ) {
      pinWriteRequests.push(`${browserRequest.method()} ${pathname}`);
    }
  });

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => {
    if (typeof (URL as unknown as Record<string, unknown>).parse !== "function") {
      (URL as unknown as Record<string, unknown>).parse = (url: string, base?: string) => {
        try { return new URL(url, base); } catch { return null; }
      };
    }
  });
  await page.routeWebSocket(/\/ws(?:\?|$)/, (socket) => {
    socket.onMessage((message) => {
      const frame = JSON.parse(String(message));
      if (frame.type === "join") {
        socket.send(JSON.stringify({ type: "joined", sessionId: session.id }));
      } else if (frame.type === "ping") {
        socket.send(JSON.stringify({ type: "pong" }));
      }
    });
  });
  await page.goto(`/session/${session.id}?tab=flagged`);
  await dismissWelcome(page);
  const flaggedTab = page.getByTestId("tab-flagged-mode");
  await expect(flaggedTab).toBeVisible();
  await flaggedTab.click();

  const noPhotoSection = page.getByTestId("section-no-photo");
  const noPinSection = page.getByTestId("section-no-pin");
  const issueCard = noPhotoSection.getByTestId(`issue-entry-card-${entry.id}`);
  await expect(issueCard).toBeVisible();
  await expect(issueCard.getByTestId(`text-issue-photo-status-${entry.id}`)).toHaveText("No photo linked");
  await issueCard.getByTestId(`button-issue-link-photo-${entry.id}`).click();
  const photoSelect = issueCard.getByTestId(`select-issue-photo-${entry.id}`);
  await expect(photoSelect).toBeEnabled();
  await photoSelect.selectOption(String(photo.id));

  const savedResponse = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/entries/${entry.id}` &&
    response.request().method() === "PATCH",
  );
  await issueCard.getByTestId(`button-issue-save-photo-${entry.id}`).click();
  const saveResult = await savedResponse;
  expect(saveResult.status(), "Flagged photo-link PATCH status").toBe(200);
  await expect(noPhotoSection).toHaveCount(0);
  const movedIssueCard = noPinSection.getByTestId(`issue-entry-card-${entry.id}`);
  await expect(movedIssueCard).toBeVisible();
  await expect(movedIssueCard.getByTestId(`text-issue-photo-status-${entry.id}`)).toHaveText("Photo linked — missing pin marker");
  await expect(movedIssueCard.getByTestId(`button-issue-link-photo-${entry.id}`)).toHaveCount(0);

  const freshEntriesResponse = await request.get(`/api/sessions/${session.id}/entries`);
  expect(freshEntriesResponse.ok(), await freshEntriesResponse.text()).toBe(true);
  const freshEntries = await freshEntriesResponse.json() as Array<{ id: number; photoId: number | null }>;
  expect(freshEntries.find((candidate) => candidate.id === entry.id)?.photoId).toBe(photo.id);

  const finalPinsResponse = await request.get(`/api/sessions/${session.id}/pins`);
  expect(finalPinsResponse.ok(), await finalPinsResponse.text()).toBe(true);
  expect(await finalPinsResponse.json()).toEqual(initialPins);
  expect(pinWriteRequests).toEqual([]);

  await page.reload();
  await dismissWelcome(page);
  await expect(page.getByTestId("tab-flagged-mode")).toBeVisible();
  await page.getByTestId("tab-flagged-mode").click();
  await expect(noPhotoSection).toHaveCount(0);
  await expect(noPinSection.getByTestId(`issue-entry-card-${entry.id}`)).toBeVisible();
  await expect(noPinSection.getByTestId(`text-issue-photo-status-${entry.id}`)).toHaveText("Photo linked — missing pin marker");
  await expect(noPinSection.getByTestId(`button-issue-link-photo-${entry.id}`)).toHaveCount(0);
});
