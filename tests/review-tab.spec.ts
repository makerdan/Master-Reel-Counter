/**
 * @feature review
 * Guards reviewer-position persistence: the current entry index is stored in
 * sessionStorage and must be restored after a hard page reload so a reviewer
 * does not lose their place.
 */
import {
  test,
  expect,
  createSessionViaApi,
  createEntryViaApi,
} from "./fixtures";
import {
  createReviewEvidence, enterReview, expectLinkedSet, expectOverviewCrop, openReview,
} from "./review-linked-photo-fixtures";
import pg from "pg";
import { observeReview, secondReviewClient, trackNativeSockets } from "./review-sync-fixtures";

test("R1 R2 two collaborators refresh committed decisions and recover after readmission @review", async ({
  page, context, browser, request, secondApprovedIdentity,
}) => {
  test.setTimeout(150_000);
  const owner = await (await request.get("/api/auth/user")).json() as { id: string };
  expect(owner.id).not.toBe(secondApprovedIdentity.userId);
  const session = await createSessionViaApi(request, `Review sync ${Date.now()}`);
  const unrelated = await createSessionViaApi(request, `Unrelated review ${Date.now()}`);
  await createEntryViaApi(request, unrelated.id);
  const entries = await Promise.all([1, 2].map(section =>
    createEntryViaApi(request, session.id, { section: String(section) })));
  entries.sort((a, b) => a.id - b.id);
  const added = await request.post(`/api/sessions/${session.id}/collaborators`, {
    data: { username: secondApprovedIdentity.userId, role: "editor" },
  });
  expect(added.ok(), await added.text()).toBe(true);
  const cohort = [
    { userId: owner.id, username: "Owner" },
    { userId: secondApprovedIdentity.userId, username: "Editor" },
  ].sort((a, b) => a.userId.localeCompare(b.userId));
  const target = entries[cohort.findIndex(user => user.userId === secondApprovedIdentity.userId)];
  const ownerEntry = entries.find(entry => entry.id !== target.id)!;
  const database = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await database.connect();
  try {
    await database.query("UPDATE counting_sessions SET review_cohort=$1 WHERE id=$2",
      [JSON.stringify(cohort), session.id]);
  } finally { await database.end(); }
  // Keep the recipient an existing reviewer rather than redesigning late-joiner
  // assignment semantics as part of synchronization.
  expect((await request.post(`/api/sessions/${session.id}/review-responses`, {
    data: { entryId: ownerEntry.id, verdict: "approved" },
  })).ok()).toBe(true);
  const editor = await secondReviewClient(browser, secondApprovedIdentity);
  const flagsPage = await context.newPage();
  const unrelatedPage = await context.newPage();
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await trackNativeSockets(page);
    const recipient = observeReview(page, session.id);
    const actor = observeReview(editor.page, session.id);
    const flags = observeReview(flagsPage, session.id);
    const other = observeReview(unrelatedPage, unrelated.id);
    await Promise.all([
      openReview(page, session.id), openReview(editor.page, session.id),
      openReview(flagsPage, session.id), openReview(unrelatedPage, unrelated.id),
    ]);
    await flagsPage.getByTestId("tab-flagged-mode").click();
    await expect(flagsPage.getByTestId("text-flagged-heading")).toBeVisible();
    await expect.poll(() => [recipient.joins, actor.joins, flags.joins, other.joins]).toEqual([1, 1, 1, 1]);
    await expect.poll(() => recipient.reads > 0 && actor.reads > 0 && other.reads > 0 && flags.reads > 0).toBe(true);
    const teamRow = page.getByTestId(`reviewer-status-${secondApprovedIdentity.userId}`);
    await expect(teamRow).toContainText("0/1");
    // Settle setup's tab activation before measuring any mutation; no subsequent
    // action changes the recipient's focus, route or socket during live checks.
    await page.bringToFront();
    await expect.poll(() => page.evaluate(() => document.hasFocus() && document.visibilityState === "visible")).toBe(true);
    const endpoint = `/api/sessions/${session.id}/review-responses`;
    const baselineOther = { ...other };
    const navigation = recipient.navigations;
    const focus = await page.evaluate(() => (window as any).__reviewFocusChanges);
    const mutate = async (method: "POST" | "DELETE", suffix: string, data?: object) => {
      const before = [recipient, actor, flags].map(state => ({ reads: state.reads, events: state.events }));
      const response = await editor.context.request.fetch(endpoint + suffix, { method, data });
      expect(response.ok(), await response.text()).toBe(true);
      for (const [index, state] of [recipient, actor, flags].entries()) {
        await expect.poll(() => state.events).toBeGreaterThan(before[index].events);
        await expect.poll(() => state.reads).toBeGreaterThan(before[index].reads);
      }
      expect(recipient.joins, "no reconnect may cause the live refresh").toBe(1);
      expect(recipient.navigations, "no navigation may cause the live refresh").toBe(navigation);
      expect(await page.evaluate(() => (window as any).__reviewFocusChanges), "no focus change may cause the live refresh").toBe(focus);
      expect(other, "an unrelated mounted query must not refresh").toEqual(baselineOther);
      for (const state of [recipient, actor, flags]) {
        expect(state.badReads, "review reads must succeed").toEqual([]);
        expect(state.badEvents, "review frames must be scoped and payload-free").toBe(0);
      }
    };
    const persisted = async (verdict: string | null, reason: string | null = null) => {
      for (const client of [request, editor.context.request]) {
        const response = await client.get(endpoint);
        expect(response.ok()).toBe(true);
        const rows = (await response.json() as any[]).filter(row => row.userId === secondApprovedIdentity.userId);
        expect(rows).toEqual(verdict === null ? [] : [expect.objectContaining({
          entryId: target.id, verdict, flagReason: reason,
        })]);
      }
    };
    await mutate("POST", "", { entryId: target.id, verdict: "approved" });
    await expect(teamRow).toContainText("1/1");
    await expect(editor.page.getByTestId("badge-review-progress")).toContainText("1 of 1");
    await persisted("approved");
    await mutate("POST", "", { entryId: target.id, verdict: "flagged", flagReason: "Check shared label" });
    await expect(flagsPage.getByTestId(`review-flagged-entry-${target.id}`)).toContainText("Check shared label");
    await persisted("flagged", "Check shared label");
    await mutate("DELETE", `/${target.id}`);
    await expect(teamRow).toContainText("0/1");
    await expect(editor.page.getByTestId("badge-review-progress")).toContainText("0 of 1");
    await expect(flagsPage.getByTestId(`review-flagged-entry-${target.id}`)).toHaveCount(0);
    await persisted(null);
    await mutate("POST", "", { entryId: target.id, verdict: "flagged", flagReason: "Resolve this flag" });
    await expect(flagsPage.getByTestId(`review-flagged-entry-${target.id}`)).toContainText("Resolve this flag");
    await mutate("POST", "/resolve", { entryId: target.id });
    await expect(teamRow).toContainText("1/1");
    await expect(flagsPage.getByTestId(`review-flagged-entry-${target.id}`)).toHaveCount(0);
    await persisted("approved");

    // Existing reconnect prefix invalidation must recover a missed decision.
    const beforeDisconnect = { ...recipient };
    await page.evaluate(() => {
      (window as any).__reviewHoldAdmission = true;
      (window as any).__reviewSockets.forEach((socket: WebSocket) => socket.close());
    });
    const removed = await editor.context.request.delete(`${endpoint}/${target.id}`);
    expect(removed.ok()).toBe(true);
    await persisted(null);
    expect(recipient.events).toBe(beforeDisconnect.events);
    expect(recipient.reads, "HTTP stays online, but no query may refresh before readmission").toBe(beforeDisconnect.reads);
    await page.evaluate(() => (window as any).__reviewReleaseAdmission());
    await expect.poll(() => recipient.joins, { timeout: 20_000 }).toBeGreaterThan(beforeDisconnect.joins);
    await expect.poll(() => recipient.reads).toBeGreaterThan(beforeDisconnect.reads);
    await expect(teamRow).toContainText("0/1");
    expect(recipient.navigations).toBe(navigation);
  } finally {
    await Promise.all([editor.context.close(), flagsPage.close(), unrelatedPage.close()]);
  }
});

test.describe("review tab persistence @review", () => {
  test("reviewer position is restored after hard reload", async ({
    page,
    request,
    cleanupIds,
  }) => {
    const sess = await createSessionViaApi(
      request,
      `Review Persist ${Date.now()}`,
    );
    cleanupIds.push(sess.id);

    // Need enough entries that index 3 is reachable (0-based)
    for (let i = 0; i < 5; i++) {
      await createEntryViaApi(request, sess.id, {
        aisle: "A",
        section: String(i + 1),
      });
    }

    await page.goto(`/session/${sess.id}`);
    await page.waitForLoadState("domcontentloaded");
    await page.click('[data-testid="tab-review-mode"]');

    const container = page.locator('[data-testid="review-tab-container"]');
    await expect(container).toBeVisible({ timeout: 10_000 });

    // Wait for cohort assignment (loading gate)
    const cohortPending = page.locator(
      '[data-testid="text-review-cohort-pending"]',
    );
    await expect(cohortPending).toBeHidden({ timeout: 15_000 });

    // Advance to entry index 3 (click Next 3 times from entry 0)
    const nextBtn = page.locator('[data-testid="button-review-next"]');
    for (let i = 0; i < 3; i++) {
      await expect(nextBtn).toBeVisible({ timeout: 5_000 });
      await expect(nextBtn).toBeEnabled({ timeout: 10_000 });
      await nextBtn.click();
      await page.waitForTimeout(300);
    }

    // Read the counter text, e.g. "4 / 5" (1-based display of index 3)
    const counterEl = page.locator('[data-testid="text-review-entry-counter"]');
    await expect(counterEl).toBeVisible();
    const counterBefore = await counterEl.textContent();

    // Hard reload
    await page.reload();
    await page.click('[data-testid="tab-review-mode"]');
    await expect(container).toBeVisible({ timeout: 10_000 });
    await expect(cohortPending).toBeHidden({ timeout: 15_000 });

    // The counter should be the same position as before reload
    await expect(counterEl).toBeVisible({ timeout: 10_000 });
    const counterAfter = await counterEl.textContent();
    expect(counterAfter).toBe(counterBefore);
  });
});

test.describe("Review linked evidence @review", () => {
  test.setTimeout(120_000);

  test("review-flagged photos preview in place with bounded zoom and pan", async ({ page, request }) => {
    const fixture = await createReviewEvidence(request);
    await page.setViewportSize({ width: 402, height: 874 });
    await openReview(page, fixture.session.id);

    for (const entry of [fixture.entry, fixture.noLinkEntry, fixture.noPhotoEntry]) {
      const response = await request.post(`/api/sessions/${fixture.session.id}/review-responses`, {
        data: { entryId: entry.id, verdict: "flagged", flagReason: "Inspect this photo" },
      });
      expect(response.ok(), await response.text()).toBe(true);
    }

    const flaggedTab = page.getByTestId("tab-flagged-mode");
    await flaggedTab.click();
    await expect(flaggedTab).toHaveAttribute("aria-selected", "true");
    const firstPreviewButton = page.getByTestId(`button-preview-review-flagged-${fixture.entry.id}`);
    const reelIdsButton = page.getByTestId(`button-view-review-flagged-${fixture.entry.id}`);
    await expect(firstPreviewButton).toBeVisible();
    await expect(reelIdsButton).toBeVisible();
    expect(await reelIdsButton.evaluate(element => element.previousElementSibling?.getAttribute("data-testid")))
      .toBe(`button-preview-review-flagged-${fixture.entry.id}`);

    await firstPreviewButton.click();
    const modal = page.getByTestId("modal-review-photo-preview");
    const preview = page.getByTestId("img-review-flag-preview");
    const stage = page.getByTestId("review-photo-preview-stage");
    await expect(modal).toBeVisible();
    await expect(modal).toContainText("Pin Reel A");
    await expect(preview).toHaveAttribute("src", fixture.expected[0].objectStorageKey);
    await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(160);
    await expect(preview).toHaveAttribute("data-zoom", "1");
    await expect(preview).toHaveAttribute("data-pan-x", "0");
    await expect(flaggedTab).toHaveAttribute("aria-selected", "true");

    const zoomIn = modal.getByRole("button", { name: "Zoom in" });
    const zoomOut = modal.getByRole("button", { name: "Zoom out" });
    for (let index = 0; index < 8; index++) await zoomIn.click();
    await expect(preview).toHaveAttribute("data-zoom", "5");
    await expect(zoomIn).toBeDisabled();
    const stageBox = (await stage.boundingBox())!;
    await page.mouse.move(stageBox.x + 10, stageBox.y + stageBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(stageBox.x + stageBox.width - 10, stageBox.y + stageBox.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => preview.evaluate(image => Number(image.getAttribute("data-pan-x")))).toBeGreaterThan(0);
    let imageBox = (await preview.boundingBox())!;
    let cropBox = (await stage.boundingBox())!;
    expect(imageBox.x).toBeLessThanOrEqual(cropBox.x + 1);
    expect(imageBox.x + imageBox.width).toBeGreaterThanOrEqual(cropBox.x + cropBox.width - 1);

    await page.mouse.move(cropBox.x + cropBox.width - 10, cropBox.y + cropBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(cropBox.x + 10, cropBox.y + cropBox.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => preview.evaluate(image => Number(image.getAttribute("data-pan-x")))).toBeLessThan(0);
    imageBox = (await preview.boundingBox())!;
    cropBox = (await stage.boundingBox())!;
    expect(imageBox.x).toBeLessThanOrEqual(cropBox.x + 1);
    expect(imageBox.x + imageBox.width).toBeGreaterThanOrEqual(cropBox.x + cropBox.width - 1);

    const dispatchTouchDrag = (fromX: number, toX: number) => stage.evaluate((element, point) => {
      const fire = (type: string, x: number, active: boolean) => {
        const touch = new Touch({
          identifier: 1,
          target: element,
          clientX: x,
          clientY: point.y,
        });
        element.dispatchEvent(new TouchEvent(type, {
          touches: active ? [touch] : [],
          targetTouches: active ? [touch] : [],
          changedTouches: [touch],
          bubbles: true,
          cancelable: true,
        }));
      };
      fire("touchstart", point.fromX, true);
      fire("touchmove", point.toX, true);
      fire("touchend", point.toX, false);
    }, { fromX, toX, y: cropBox.y + cropBox.height / 2 });
    const panBeforeTouch = Number(await preview.getAttribute("data-pan-x"));
    await dispatchTouchDrag(cropBox.x + 10, cropBox.x + cropBox.width - 10);
    await expect.poll(() => preview.evaluate(image => Number(image.getAttribute("data-pan-x"))))
      .not.toBe(panBeforeTouch);
    imageBox = (await preview.boundingBox())!;
    cropBox = (await stage.boundingBox())!;
    expect(imageBox.x).toBeLessThanOrEqual(cropBox.x + 1);
    expect(imageBox.x + imageBox.width).toBeGreaterThanOrEqual(cropBox.x + cropBox.width - 1);

    for (let index = 0; index < 8; index++) await zoomOut.click();
    await expect(preview).toHaveAttribute("data-zoom", "1");
    await expect(preview).toHaveAttribute("data-pan-x", "0");
    await expect(preview).toHaveAttribute("data-pan-y", "0");
    await expect(zoomOut).toBeDisabled();

    for (let index = 0; index < 8; index++) await zoomIn.click();
    await page.mouse.move(cropBox.x + 10, cropBox.y + cropBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(cropBox.x + cropBox.width - 10, cropBox.y + cropBox.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect.poll(() => preview.evaluate(image => Number(image.getAttribute("data-pan-x")))).not.toBe(0);
    await modal.getByRole("button", { name: "Close photo preview" }).click();
    await expect(modal).toBeHidden();
    await expect(flaggedTab).toHaveAttribute("aria-selected", "true");

    const secondPreviewButton = page.getByTestId(`button-preview-review-flagged-${fixture.noLinkEntry.id}`);
    await secondPreviewButton.click();
    const secondModal = page.getByTestId("modal-review-photo-preview");
    const secondPreview = page.getByTestId("img-review-flag-preview");
    await expect(secondModal).toBeVisible();
    await expect(secondModal).toContainText("Pin NO-LINKS");
    await expect(secondPreview).toHaveAttribute("src", fixture.otherParent.objectStorageKey);
    await expect(secondPreview).toHaveAttribute("data-zoom", "1");
    await expect(secondPreview).toHaveAttribute("data-pan-x", "0");
    await secondModal.getByRole("button", { name: "Close photo preview" }).click();

    await expect(page.getByTestId(`button-preview-review-flagged-${fixture.noPhotoEntry.id}`)).toHaveCount(0);
    await page.getByTestId(`button-view-review-flagged-${fixture.entry.id}`).click();
    await expect(page.getByTestId("tab-photo-mode")).toHaveAttribute("aria-selected", "true");
  });

  test("R1 zoomed linked preview survives portrait landscape portrait resizing", async ({ page, request }) => {
    const fixture = await createReviewEvidence(request);
    const portrait = { width: 390, height: 844 };
    const landscape = { width: 844, height: 390 };
    await page.setViewportSize(portrait);
    await page.clock.install();
    await openReview(page, fixture.session.id);
    await page.clock.fastForward(61_000);
    await expectOverviewCrop(page, fixture.overview);
    await page.getByTestId("button-approve").click();
    const verdict = page.getByTestId("text-existing-verdict");
    await expect(verdict).toContainText("Approved");
    await expect(page.getByTestId(`card-review-entry-${fixture.entry.id}`)).toBeVisible();
    const counter = page.getByTestId("text-review-entry-counter");
    const counterBefore = await counter.textContent();
    const verdictBefore = await verdict.textContent();

    const canvas = page.getByTestId("canvas-review-thumbnail");
    const readMainTransform = () => canvas.evaluate(element => ({
      zoom: element.getAttribute("data-zoom"),
      panX: element.getAttribute("data-pan-x"),
      panY: element.getAttribute("data-pan-y"),
    }));
    const initialTransform = await readMainTransform();
    await page.getByTestId("btn-review-zoom-in").click();
    await expect.poll(async () => (await readMainTransform()).zoom).not.toBe(initialTransform.zoom);
    await canvas.scrollIntoViewIfNeeded();
    const bounds = (await canvas.boundingBox())!;
    await page.mouse.move(bounds.x + 130, bounds.y + 130);
    await page.mouse.down();
    await page.mouse.move(bounds.x + 145, bounds.y + 135, { steps: 3 });
    await page.mouse.up();
    const mainBefore = await readMainTransform();
    expect(Number(mainBefore.panX)).not.toBe(0);
    expect(Number(mainBefore.panY)).not.toBe(0);

    // A non-first photo catches a reset to the first thumbnail during resize.
    const selected = fixture.expected[1];
    const thumbnail = page.getByTestId(`button-review-linked-photo-${selected.id}`);
    await thumbnail.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByTestId("dialog-review-linked-photo");
    const preview = page.getByTestId("img-review-linked-preview");
    await expect(dialog).toBeVisible();
    await expect(preview).toHaveAttribute("src", selected.objectStorageKey);
    await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(160);
    await dialog.evaluate(element => Promise.all(
      element.getAnimations({ subtree: true }).map(animation => animation.finished),
    ));
    const initialWidth = (await preview.boundingBox())!.width;
    await page.getByTestId("button-review-linked-zoom-in").click();
    await expect.poll(async () => (await preview.boundingBox())!.width).toBeGreaterThan(initialWidth);
    const zoomedTransform = preview.locator("..");
    await expect(zoomedTransform).toHaveAttribute("data-zoom", "1.5");

    for (const viewport of [portrait, landscape, portrait]) {
      await page.setViewportSize(viewport);
      await expect(dialog).toBeVisible();
      await expect(dialog).toHaveAttribute("role", "dialog");
      await expect(dialog).toContainText(`Entry ${fixture.entry.id}`);
      await expect(preview).toHaveAttribute("src", selected.objectStorageKey);
      await expect(zoomedTransform).toHaveAttribute("data-zoom", "1.5");
      // Visibility alone allows off-screen controls. Check full viewport bounds
      // before any action that could scroll a clipped Close into view.
      for (const control of [dialog, ...await dialog.getByRole("button", { name: "Close", exact: true }).all()]) {
        await expect(control).toBeVisible();
        await expect(control).toBeInViewport({ ratio: 1 });
        await expect.poll(() => control.evaluate(element => {
          const rect = element.getBoundingClientRect();
          return rect.left >= 0 && rect.top >= 0 &&
            rect.right <= window.innerWidth && rect.bottom <= window.innerHeight;
        })).toBe(true);
      }
      const close = dialog.getByRole("button", { name: "Close", exact: true }).last();
      await expect(close).toBeEnabled();
      // Trial performs real hit-target checks without closing the preview.
      await close.click({ trial: true });
      expect(await dialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
    }

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(thumbnail).toBeFocused();
    await expect(page.getByTestId(`card-review-entry-${fixture.entry.id}`)).toBeVisible();
    await expect(counter).toHaveText(counterBefore!);
    await expect(verdict).toHaveText(verdictBefore!);
    expect(await readMainTransform()).toEqual(mainBefore);
    const persisted = await request.get(`/api/sessions/${fixture.session.id}/review-responses`);
    expect(persisted.ok(), await persisted.text()).toBe(true);
    expect(await persisted.json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ entryId: fixture.entry.id, verdict: "approved" }),
    ]));
  });

  test("R1 R2 exact linked evidence keeps overview and accessible independent previews", async ({ page, request }) => {
    const fixture = await createReviewEvidence(request);
    await page.clock.install();
    await openReview(page, fixture.session.id);
    await expect(page.getByTestId(`card-review-entry-${fixture.entry.id}`)).toBeVisible();
    await expect(page.getByTestId("review-spinner")).toBeVisible();
    await expect(page.getByTestId("canvas-review-thumbnail")).toHaveCount(0);
    await expect(page.getByTestId("review-linked-photos")).toHaveCount(0);
    await expect(page.getByTestId("dialog-review-linked-photo")).toHaveCount(0);
    await page.clock.fastForward(61_000);
    await expectOverviewCrop(page, fixture.overview);
    await expectLinkedSet(page, fixture.expected);
    for (const excluded of fixture.nonmatches) {
      await expect(page.getByTestId(`button-review-linked-photo-${excluded.id}`)).toHaveCount(0);
    }
    const canvas = page.getByTestId("canvas-review-thumbnail");
    await page.getByTestId("btn-review-zoom-in").click();
    const bounds = (await canvas.boundingBox())!;
    await page.mouse.move(bounds.x + 130, bounds.y + 130);
    await page.mouse.down();
    await page.mouse.move(bounds.x + 145, bounds.y + 135, { steps: 3 });
    await page.mouse.up();
    const mainState = await canvas.evaluate(element => ({
      zoom: element.getAttribute("data-zoom"),
      panX: element.getAttribute("data-pan-x"),
      panY: element.getAttribute("data-pan-y"),
    }));
    expect(Number(mainState.zoom)).toBeLessThan(0.12);
    expect(Number(mainState.panX)).not.toBe(0);

    for (const [index, photo] of fixture.expected.entries()) {
      const thumbnail = page.getByTestId(`button-review-linked-photo-${photo.id}`);
      await thumbnail.focus();
      await page.keyboard.press("Enter");
      const dialog = page.getByTestId("dialog-review-linked-photo");
      await expect(dialog).toBeVisible();
      await expect(dialog).toHaveAttribute("role", "dialog");
      const preview = page.getByTestId("img-review-linked-preview");
      await expect(preview).toHaveAttribute("src", photo.objectStorageKey);
      await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(160);
      await dialog.evaluate(element => Promise.all(
        element.getAnimations({ subtree: true }).map(animation => animation.finished),
      ));
      // The actual rendered image, not just a zoom label, must enlarge.
      const initialWidth = (await preview.boundingBox())!.width;
      await page.getByTestId("button-review-linked-zoom-in").click();
      await expect.poll(async () => (await preview.boundingBox())!.width).toBeGreaterThan(initialWidth);
      await page.getByTestId("button-review-linked-zoom-out").click();
      await expect.poll(async () => (await preview.boundingBox())!.width).toBeCloseTo(initialWidth, 0);
      await page.keyboard.press("Tab");
      expect(await dialog.evaluate(element => element.contains(document.activeElement))).toBe(true);
      if (index % 2 === 0) await page.keyboard.press("Escape");
      else await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
      await expect(dialog).toBeHidden();
      await expect(thumbnail).toBeFocused();
      expect(await canvas.evaluate(element => ({
        zoom: element.getAttribute("data-zoom"),
        panX: element.getAttribute("data-pan-x"),
        panY: element.getAttribute("data-pan-y"),
      }))).toEqual(mainState);
      await expect(page.getByTestId(`card-review-entry-${fixture.entry.id}`)).toBeVisible();
    }
    await page.reload();
    await enterReview(page);
    await expectOverviewCrop(page, fixture.overview);
    await expectLinkedSet(page, fixture.expected);

    // A remote reviewer unlinks the selected photo while its dialog is open.
    const selected = fixture.expected[0];
    await page.getByTestId(`button-review-linked-photo-${selected.id}`).click();
    await expect(page.getByTestId("dialog-review-linked-photo")).toBeVisible();
    const unlink = await request.patch(`/api/photos/${selected.id}`, { data: { linkedPinLabel: null } });
    expect(unlink.ok(), await unlink.text()).toBe(true);
    await expect(page.getByTestId(`button-review-linked-photo-${selected.id}`)).toHaveCount(0);
    await expect(page.getByTestId("dialog-review-linked-photo")).toBeHidden();
    // Navigation caused by removing the current entry must also close an open
    // preview, even though the Review component stays mounted.
    await page.getByTestId(`button-review-linked-photo-${fixture.expected[1].id}`).click();
    const deletion = await request.delete(`/api/entries/${fixture.entry.id}`);
    expect(deletion.ok(), await deletion.text()).toBe(true);
    await expect(page.getByTestId(`card-review-entry-${fixture.noLinkEntry.id}`)).toBeVisible();
    await expect(page.getByTestId("dialog-review-linked-photo")).toBeHidden();
    await expect(page.getByTestId("review-linked-photos")).toHaveCount(0);
  });

  test("R2 R3 narrow themed thumbnails isolate image failures and persist verdicts", async ({ page, request }) => {
    const fixture = await createReviewEvidence(request);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.clock.install();
    const failed = fixture.expected[1];
    await page.route(`**${failed.objectStorageKey}`, route => route.fulfill({ status: 503, body: "Unavailable" }));
    await openReview(page, fixture.session.id);
    await expect(page.getByTestId("review-linked-photos")).toHaveCount(0);
    await page.clock.fastForward(61_000);
    await expectOverviewCrop(page, fixture.overview);
    await expect(page.getByTestId(`review-linked-unavailable-${failed.id}`)).toBeVisible();
    await page.getByTestId(`button-review-linked-photo-${failed.id}`).click();
    await expect(page.getByTestId("dialog-review-linked-photo").getByText("Photo unavailable", { exact: true })).toBeVisible();
    await page.getByTestId("dialog-review-linked-photo").getByRole("button", { name: "Close", exact: true }).last().click();
    await expect(page.getByTestId("dialog-review-linked-photo")).toBeHidden();
    const strip = page.getByTestId("review-linked-photos");
    const metrics = await strip.evaluate(element => ({
      width: element.clientWidth, scroll: element.scrollWidth,
      right: element.getBoundingClientRect().right,
    }));
    expect(metrics.scroll).toBeGreaterThan(metrics.width);
    expect(metrics.right).toBeLessThanOrEqual(390);
    for (const photo of fixture.expected.filter(photo => photo.id !== failed.id)) {
      const control = page.getByTestId(`button-review-linked-photo-${photo.id}`);
      const controlBox = (await control.boundingBox())!;
      expect(controlBox.width).toBeGreaterThanOrEqual(44);
      expect(controlBox.height).toBeGreaterThanOrEqual(44);
      const imageBox = (await page.getByTestId(`img-review-linked-photo-${photo.id}`).boundingBox())!;
      expect(imageBox.width).toBeGreaterThanOrEqual(39);
      expect(imageBox.width).toBeLessThanOrEqual(41);
      expect(imageBox.height).toBeGreaterThanOrEqual(39);
      expect(imageBox.height).toBeLessThanOrEqual(41);
    }
    // Exercise the real theme tokens in both themes without changing user prefs.
    const initialDark = await page.locator("html").evaluate(element => element.classList.contains("dark"));
    for (const dark of [false, true]) {
      await page.locator("html").evaluate((element, enabled) => element.classList.toggle("dark", enabled), dark);
      const control = page.getByTestId(`button-review-linked-photo-${fixture.expected[0].id}`);
      await control.click();
      await expect(page.getByTestId("img-review-linked-preview")).toHaveAttribute("src", fixture.expected[0].objectStorageKey);
      await page.getByTestId("button-review-linked-zoom-in").click();
      await page.getByTestId("dialog-review-linked-photo").getByRole("button", { name: "Close", exact: true }).last().click();
      await expect(control).toBeFocused();
    }
    await page.locator("html").evaluate((element, dark) => element.classList.toggle("dark", dark), initialDark);
    await page.getByTestId("button-approve").click();
    await expect(page.getByTestId("button-remove-approval")).toBeVisible();
    await expect(page.getByTestId("badge-review-progress")).toContainText("1 of 3");
    await page.reload();
    await enterReview(page);
    // Narrow screens re-enter Full Mode after reload. Existing Review behavior
    // can choose the next unreviewed entry; explicitly revisit the saved verdict.
    if (!(await page.getByTestId(`card-review-entry-${fixture.entry.id}`).isVisible())) {
      await page.getByTestId("button-review-prev").click();
    }
    await expect(page.getByTestId("text-existing-verdict")).toContainText("Approved");
    await page.getByTestId(`button-review-linked-photo-${fixture.expected[0].id}`).click();
    await page.getByTestId("dialog-review-linked-photo").getByRole("button", { name: "Close", exact: true }).last().click();
    await expect(page.getByTestId("text-existing-verdict")).toContainText("Approved");
    const persistedApprovals = await request.get(`/api/sessions/${fixture.session.id}/review-responses`);
    expect(await persistedApprovals.json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ entryId: fixture.entry.id, verdict: "approved" }),
    ]));
    await page.getByTestId("button-review-next").click();
    await expect(page.getByTestId(`card-review-entry-${fixture.noLinkEntry.id}`)).toBeVisible();
    await expect(page.getByTestId("review-linked-photos")).toHaveCount(0);
    await expect(page.getByTestId("canvas-review-thumbnail")).toHaveAttribute("data-photo-url", fixture.otherParent.objectStorageKey);
    await page.getByTestId("button-flag").click();
    await page.getByTestId("input-flag-reason").fill("Supporting label is unreadable");
    await page.getByTestId("button-confirm-flag").click();
    await expect(page.getByTestId("text-existing-verdict")).toContainText("Flagged");
    await page.reload();
    await enterReview(page);
    if (!(await page.getByTestId(`card-review-entry-${fixture.noLinkEntry.id}`).isVisible())) {
      await page.getByTestId("button-review-prev").click();
    }
    const persistedFlags = await request.get(`/api/sessions/${fixture.session.id}/review-responses`);
    expect(await persistedFlags.json()).toEqual(expect.arrayContaining([
      expect.objectContaining({ entryId: fixture.noLinkEntry.id, verdict: "flagged", flagReason: "Supporting label is unreadable" }),
    ]));
    await expect(page.getByTestId("text-review-entry-counter")).toContainText("Entry 2 of 3");
    await expect(page.getByTestId("review-linked-photos")).toHaveCount(0);
    await page.getByTestId("button-review-next").click();
    await expect(page.getByTestId(`card-review-entry-${fixture.noPhotoEntry.id}`)).toBeVisible();
    await page.clock.fastForward(61_000);
    await expect(page.getByText("No photo available", { exact: true })).toBeVisible();
    await expect(page.getByTestId("review-linked-photos")).toHaveCount(0);
    await expect(page.getByTestId("button-approve")).toBeEnabled();
  });
});
