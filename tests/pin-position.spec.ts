/**
 * @feature pin-position
 *
 * Guards the regression where committed pin entries did not carry the pin's
 * label number into the `position` field. Both the PhotoMode commit path
 * (PhotoMode.tsx) and the AI Label Scanner commit path (LabelScannerTab.tsx)
 * were affected. The `position` column in Table View would appear blank even
 * though the pin had a numeric label.
 *
 * Root cause: PhotoMode hardcoded `position: ""` and LabelScannerTab omitted
 * the field entirely when building the entry payload on commit.
 */
import { test, expect, createSessionViaApi, uploadTestPhoto } from "./fixtures";

test.describe("pin label → entry position field @pin-position", () => {
  /**
   * Server-side contract: the API must accept and persist the position value
   * passed in the entry creation payload. If this breaks, the client-side fix
   * cannot work regardless of what the frontend sends.
   */
  test("API stores position when provided in entry creation", async ({
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(
      request,
      `Position Scanner ${Date.now()}`,
    );

    const operationId = `entry-operation-${Date.now()}`;
    cleanupIds.push(sess.id);

    const res = await request.post(`/api/sessions/${sess.id}/entries`, {
      data: {
        aisle: "22",
        section: "46",
        position: "42",
        reelTag: "TC1241000",
        footage: 1000,
        reelCount: 1,
      },
    });
    expect(res.ok(), `entries POST failed: ${await res.text()}`).toBe(true);

    const entry = await res.json();
    expect(
      entry.position,
      "Server must persist the position value from the request body",
    ).toBe("42");
  });

  /**
   * LabelScannerTab commits through the server-side background apply-job
   * workflow. Verify job completion, user-visible confirmation, and the
   * persisted entry/pin link instead of relying on an obsolete direct entries
   * POST from the browser.
   */
  test("LabelScannerTab commit persists pin label as position", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(
      request,
      `Position Scanner ${Date.now()}`,
    );

    cleanupIds.push(sess.id);

    const photo = await uploadTestPhoto(request, sess.id);

    // Create a draft pin with label 42 and pre-filled wire data so that the
    // scanner card is committable (editCatalog/Vendor/Footage come from
    // pin.wireDetails via applyPinSeed, no catalog match required).
    const pinRes = await request.post(`/api/photos/${photo.id}/pins`, {
      data: {
        photoId: photo.id,
        label: "42",
        xPercent: 50,
        yPercent: 50,
        reelCount: 1,
        wireDetails: "TC1241000",
        vendorCode: "COP",
        footage: 1000,
      },
    });
    expect(pinRes.ok(), `pin creation failed: ${await pinRes.text()}`).toBe(
      true,
    );
    const pin = await pinRes.json();

    // Mock a recognizable catalog result so the scanner selects and populates
    // the draft card before the commit request is captured.
    await page.route(`**/api/photos/${photo.id}/analyze-labels`, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          results: [
            { pinId: pin.id, pinLabel: "42", rawText: "THHN1RD500", readable: true },
          ],
          truncated: false,
          truncatedCount: 0,
        }),
      }),
    );

    const welcomeDialog = page.getByTestId("dialog-help-onboarding");
    await page.addLocatorHandler(welcomeDialog, async (dialog) => {
      await dialog.getByRole("button", { name: "Not now", exact: true }).click();
    });

    await page.goto(`/session/${sess.id}?tab=scanner`);
    await page.waitForLoadState("domcontentloaded");

    await expect(
      page.locator('[data-testid="btn-analyze-labels"]'),
      "btn-analyze-labels must be present in scanner tab",
    ).toBeVisible({ timeout: 8_000 });

    await page.click('[data-testid="btn-analyze-labels"]');

    // Phase transitions to "results" after analysis completes — apply button
    // becomes visible.
    await expect(
      page.locator('[data-testid="btn-apply-labels"]'),
      "btn-apply-labels must appear after analysis finishes",
    ).toBeVisible({ timeout: 12_000 });

    const applyResponsePromise = page.waitForResponse((response) =>
      response.request().method() === "POST" &&
      response.url().endsWith(`/api/sessions/${sess.id}/scanner-apply-jobs`),
    );
    await page.click('[data-testid="btn-apply-labels"]');
    const applyResponse = await applyResponsePromise;
    expect(
      applyResponse.ok(),
      `scanner apply-job creation failed: ${await applyResponse.text()}`,
    ).toBe(true);
    const applyJob = await applyResponse.json() as { id: string };
    expect(applyJob.id).toBeTruthy();

    const appliedToast = page.getByRole("status").getByText("Applied", { exact: true });
    await Promise.all([
      expect.poll(async () => {
        const response = await request.get(
          `/api/sessions/${sess.id}/scanner-apply-jobs/${applyJob.id}`,
        );
        expect(response.ok(), await response.text()).toBe(true);
        return response.json();
      }, { timeout: 15_000 }).toMatchObject({
        status: "completed",
        successCount: 1,
        succeededPinIds: [pin.id],
        failures: [],
      }),
      expect(
        appliedToast,
        "the scanner should report the completed apply job to the user",
      ).toBeVisible({ timeout: 15_000 }),
    ]);

    const entriesResponse = await request.get(
      `/api/sessions/${sess.id}/entries`,
    );
    expect(entriesResponse.ok(), await entriesResponse.text()).toBe(true);
    const allEntries = (await entriesResponse.json()) as Array<{
      id: number;
      photoId: number;
      position: string | null;
    }>;
    const photoEntries = allEntries.filter((entry) => entry.photoId === photo.id);
    expect(photoEntries, "the source pin must create exactly one entry").toHaveLength(1);
    expect(photoEntries[0].position).toBe("42");

    const pinsResponse = await request.get(`/api/photos/${photo.id}/pins`);
    expect(pinsResponse.ok(), await pinsResponse.text()).toBe(true);
    const savedPins = (await pinsResponse.json()) as Array<{
      id: number;
      label: string | null;
      entryId: number | null;
    }>;
    const sourcePin = savedPins.find((candidate) => candidate.id === pin.id);
    expect(sourcePin, "the source pin must remain persisted").toBeTruthy();
    expect(sourcePin?.label).toBe("42");
    expect(sourcePin?.entryId).toBe(photoEntries[0].id);
  });

  test("repeated entry POSTs with one idempotency key return the original entry", async ({
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(
      request,
      `Position Scanner ${Date.now()}`,
    );
    cleanupIds.push(sess.id);

    const operationId = `entry-operation-${Date.now()}`;
    const payload = {
      aisle: "22",
      section: "46",
      position: "42",
      reelTag: "IDEMPOTENT-ENTRY",
      footage: 1000,
      reelCount: 1,
    };
    const headers = { "Idempotency-Key": operationId };

    const firstResponse = await request.post(
      `/api/sessions/${sess.id}/entries`,
      { headers, data: payload },
    );
    expect(
      firstResponse.ok(),
      `initial entries POST failed: ${await firstResponse.text()}`,
    ).toBe(true);
    const firstEntry = await firstResponse.json();

    const retryResponse = await request.post(
      `/api/sessions/${sess.id}/entries`,
      { headers, data: payload },
    );
    expect(
      retryResponse.ok(),
      `repeated entries POST failed: ${await retryResponse.text()}`,
    ).toBe(true);
    const retriedEntry = await retryResponse.json();
    expect(retriedEntry.id).toBe(firstEntry.id);

    const entriesResponse = await request.get(
      `/api/sessions/${sess.id}/entries`,
    );
    expect(entriesResponse.ok()).toBe(true);
    const entries = await entriesResponse.json();
    expect(entries).toHaveLength(1);
    expect(entries[0].id).toBe(firstEntry.id);
  });
});
