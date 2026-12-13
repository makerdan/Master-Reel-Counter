import { expect, test, createSessionViaApi } from "./fixtures";
import { clerk as clerkTesting, setupClerkTestingToken } from "@clerk/testing/playwright";
import { parsePublishableKey } from "@clerk/shared/keys";

test.describe("support help", () => {
  test.beforeEach(async ({ page, request }) => {
    const resetRes = await request.patch("/api/help-guide-state", {
      data: { helpGuideVersion: 0, helpGuideCompletedAt: null },
    });
    expect(resetRes.ok()).toBeTruthy();
    await page.evaluate(() => {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith("help-guide-state-")) {
          localStorage.removeItem(key);
        }
      }
    });
  });

  test.afterEach(async ({ request }) => {
    const resetRes = await request.patch("/api/help-guide-state", {
      data: { helpGuideVersion: 0, helpGuideCompletedAt: null },
    });
    expect(resetRes.ok()).toBeTruthy();
  });

  test("welcome onboarding describes the requested workflow in order", async ({ page }) => {
    await page.goto("/");

    const dialog = page.getByTestId("dialog-help-onboarding");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Welcome to Master Reel Counter" })).toBeVisible();
    await expect(dialog.getByText(
      "Start on the Sessions Dashboard, create a Session, capture photos in Mobile Flow, then use Full Mode to place pins, enter reel details, review work, and check Final Results.",
      { exact: true },
    )).toBeVisible();
    await expect(dialog.getByLabel("Getting started steps").locator(":scope > div")).toHaveText([
      "1.Use the Sessions Dashboard: Create, find, organize, and manage Sessions.",
      "2.Capture with Mobile Flow: Capture and review warehouse photos from a phone.",
      "3.Count Reels in Full Mode: Annotate photos, place pins, enter reel details, review results, and export.",
    ]);
  });

  test("searchable help guide is available without hover-only controls", async ({ page }) => {
    await page.goto("/help");
    const search = page.getByTestId("input-help-search");
    await expect(search).toBeVisible();
    await search.fill("mobile");
    await expect(page.getByRole("heading", { name: "Capture with Mobile Flow" })).toBeVisible();
    await expect(search).toHaveAttribute("placeholder", /Search Trash, inventory/);
  });

  test("search reaches current Trash and inventory guidance on a phone-sized screen", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/help");
    const search = page.getByTestId("input-help-search");

    await search.fill("trash");
    await expect(page.getByRole("heading", { name: "Restore Sessions from Trash" })).toBeVisible();
    await expect(page.getByTestId("link-help-topic-dashboard-trash")).toBeVisible();
    await expect(page.getByText(/automatically purged after 30 days/)).toBeVisible();
    await page.getByTestId("link-help-topic-dashboard-trash").focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#help-section-dash-trash$/);
    await page.locator("#help-section-dash-trash").getByRole("button").click();
    await expect(page.locator("#help-section-dash-trash")).toContainText("Restore");

    await search.fill("stock");
    await expect(page.getByRole("heading", { name: "Compare a Session with Inventory" })).toBeVisible();
    await expect(page.getByTestId("link-help-topic-inventory-comparison")).toBeVisible();
    await expect(page.getByText(/\.xlsx, \.ods, \.csv, \.tsv, or \.txt/)).toBeVisible();
    await expect(page.getByText(/Reel Count is optional/)).toBeVisible();
    await page.getByTestId("link-help-topic-inventory-comparison").click();
    await expect(page).toHaveURL(/#help-section-session-final-results$/);
  });

  test("no-match search offers a keyboard-usable way to browse the full guide", async ({ page }) => {
    await page.goto("/help");
    const search = page.getByTestId("input-help-search");
    await search.fill("unsupported imaginary workflow");

    await expect(page.getByTestId("text-help-no-results")).toContainText(
      "clear your search to browse the full guide",
    );
    const browseButton = page.getByTestId("button-help-search-clear-browse");
    await expect(browseButton).toBeVisible();
    await browseButton.focus();
    await page.keyboard.press("Enter");
    await expect(search).toHaveValue("");
    await expect(page.getByTestId("text-help-no-results")).not.toBeVisible();
  });

  test("returning users keep onboarding dismissed across navigation and a fresh browser login", async ({
    page,
    browser,
  }) => {
    const emailAddress = process.env.E2E_CLERK_EMAIL;
    const frontendApiUrl = parsePublishableKey(
      process.env.VITE_CLERK_PUBLISHABLE_KEY,
    )?.frontendApi;
    expect(emailAddress).toBeTruthy();
    expect(frontendApiUrl).toBeTruthy();

    await page.goto("/");
    const dialog = page.getByTestId("dialog-help-onboarding");
    await expect(dialog).toBeVisible();

    const dismissPersistPromise = page.waitForResponse(
      (res) => res.url().endsWith("/api/help-guide-state") && res.request().method() === "PATCH",
    );
    await dialog.getByTestId("button-dismiss-help-onboarding").click();
    await expect(dialog).not.toBeVisible();
    const dismissRes = await dismissPersistPromise;
    expect(dismissRes.status()).toBe(200);

    await page.goto("/help");
    await page.goto("/");
    await expect(dialog).not.toBeVisible();

    // Open a completely fresh browser context with empty storage to verify
    // persisted server dismissal prevents showing or flashing the popup.
    const freshContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    try {
      await setupClerkTestingToken({
        context: freshContext,
        options: { frontendApiUrl: frontendApiUrl! },
      });
      const freshPage = await freshContext.newPage();
      await freshPage.addInitScript(() => {
        (globalThis as unknown as { __helpDialogEverMounted?: boolean }).__helpDialogEverMounted = false;
        const observer = new MutationObserver(() => {
          if (document.querySelector('[data-testid="dialog-help-onboarding"]')) {
            (globalThis as unknown as { __helpDialogEverMounted?: boolean }).__helpDialogEverMounted = true;
          }
        });
        observer.observe(document.documentElement, { childList: true, subtree: true });
      });

      await freshPage.goto("/sign-in");
      await clerkTesting.signIn({ page: freshPage, emailAddress: emailAddress! });
      const stateLoadPromise = freshPage.waitForResponse(
        (res) => res.url().endsWith("/api/help-guide-state") && res.request().method() === "GET",
      );
      await freshPage.goto("/");
      const stateRes = await stateLoadPromise;
      expect(stateRes.status()).toBe(200);
      await expect(freshPage.getByTestId("button-help-menu")).toBeVisible();
      await expect(freshPage.getByTestId("dialog-help-onboarding")).not.toBeVisible();

      const everMounted = await freshPage.evaluate(
        () => (globalThis as unknown as { __helpDialogEverMounted?: boolean }).__helpDialogEverMounted,
      );
      expect(everMounted).toBe(false);

      const backfilled = await freshPage.evaluate(() =>
        Object.entries(localStorage).some(
          ([key, value]) => key.startsWith("help-guide-state-") && value === "dismissed:1",
        ),
      );
      expect(backfilled).toBe(true);
    } finally {
      await freshContext.close();
    }
  });

  test("Replay guide in Settings resets persisted dismissal until dismissed again", async ({
    page,
  }) => {
    await page.goto("/");
    const dialog = page.getByTestId("dialog-help-onboarding");
    await expect(dialog).toBeVisible();

    const dismissPersist = page.waitForResponse(
      (res) => res.url().endsWith("/api/help-guide-state") && res.request().method() === "PATCH",
    );
    await dialog.getByTestId("button-dismiss-help-onboarding").click();
    await expect(dialog).not.toBeVisible();
    expect((await dismissPersist).status()).toBe(200);

    await page.goto("/settings");
    const replayPersist = page.waitForResponse(
      (res) => res.url().endsWith("/api/help-guide-state") && res.request().method() === "PATCH",
    );
    await page.getByTestId("button-replay-help-guide").click();
    expect((await replayPersist).status()).toBe(200);
    await expect(dialog).toBeVisible();

    // Reloading without dismissing keeps the Welcome popup repeatable from server state.
    await page.reload();
    await expect(dialog).toBeVisible();

    const secondDismiss = page.waitForResponse(
      (res) => res.url().endsWith("/api/help-guide-state") && res.request().method() === "PATCH",
    );
    await dialog.getByTestId("button-dismiss-help-onboarding").click();
    await expect(dialog).not.toBeVisible();
    expect((await secondDismiss).status()).toBe(200);

    await page.reload();
    await expect(page.getByTestId("button-replay-help-guide")).toBeVisible();
    await expect(dialog).not.toBeVisible();
  });

  test("approved identities keep separate onboarding dismissal state when switching accounts", async ({
    page,
    secondApprovedIdentity,
  }) => {
    const firstApprovedEmail = process.env.E2E_CLERK_EMAIL;
    expect(firstApprovedEmail).toBeTruthy();

    await page.goto("/");
    const dialog = page.getByTestId("dialog-help-onboarding");
    await expect(dialog).toBeVisible();
    const firstDismiss = page.waitForResponse(
      (res) => res.url().endsWith("/api/help-guide-state") && res.request().method() === "PATCH",
    );
    await dialog.getByTestId("button-dismiss-help-onboarding").click();
    await expect(dialog).not.toBeVisible();
    expect((await firstDismiss).status()).toBe(200);

    await clerkTesting.signOut({ page });
    await page.goto("/sign-in");
    await clerkTesting.signIn({
      page,
      emailAddress: secondApprovedIdentity.email,
    });
    await page.goto("/");

    await expect(dialog).toBeVisible();
    const secondDismiss = page.waitForResponse(
      (res) => res.url().endsWith("/api/help-guide-state") && res.request().method() === "PATCH",
    );
    await dialog.getByTestId("button-dismiss-help-onboarding").click();
    await expect(dialog).not.toBeVisible();
    expect((await secondDismiss).status()).toBe(200);

    // Clear localStorage before switching back to prove server state keeps both dismissed.
    await page.evaluate(() => localStorage.clear());
    await clerkTesting.signOut({ page });
    await page.goto("/sign-in");
    await clerkTesting.signIn({
      page,
      emailAddress: firstApprovedEmail!,
    });
    await page.goto("/");
    await expect(page.getByTestId("button-help-menu")).toBeVisible();
    await expect(dialog).not.toBeVisible();

    await page.evaluate(() => localStorage.clear());
    await clerkTesting.signOut({ page });
    await page.goto("/sign-in");
    await clerkTesting.signIn({
      page,
      emailAddress: secondApprovedIdentity.email,
    });
    await page.goto("/");
    await expect(page.getByTestId("button-help-menu")).toBeVisible();
    await expect(dialog).not.toBeVisible();
  });

  test("dashboard, session, and Mobile Flow Help expose their matching topics", async ({
    page,
    request,
  }) => {
    const session = await createSessionViaApi(request, `Help Context ${Date.now()}`);
    await page.goto("/");
    const onboarding = page.getByTestId("dialog-help-onboarding");
    await expect(onboarding).toBeVisible();
    await onboarding.getByTestId("button-dismiss-help-onboarding").click();
    await expect(onboarding).not.toBeVisible();

    await page.getByTestId("button-help-menu").click();
    const dashboardHelp = page.getByRole("dialog", { name: "Dashboard Help" });
    await expect(dashboardHelp).toBeVisible();
    await expect(dashboardHelp.getByRole("button", { name: "Trash" })).toBeVisible();
    await expect(dashboardHelp.getByRole("button", { name: "Bulk Actions" })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.goto(`/session/${session.id}`);
    await expect(page.getByTestId("button-help-menu")).toBeVisible();
    await expect(onboarding).not.toBeVisible();
    await page.getByTestId("button-help-menu").click();
    const sessionHelp = page.getByRole("dialog", { name: "Session Help" });
    await expect(sessionHelp).toBeVisible();
    await expect(sessionHelp.getByRole("button", { name: "Comments" })).toBeVisible();
    await expect(sessionHelp.getByRole("button", { name: "Export & Sharing" })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.getByTestId("button-toggle-mobile").click();
    await page.getByTestId("button-help-menu").click();
    const mobileHelp = page.getByRole("dialog", { name: "Mobile Flow Help" });
    await expect(mobileHelp).toBeVisible();
    await expect(mobileHelp.getByRole("button", { name: "Capturing Photos" })).toBeVisible();
    await expect(mobileHelp.getByRole("button", { name: "Upload Queue & Offline" })).toBeVisible();
  });

  test("help chat renders a streamed answer in the Ask AI panel", async ({ page }) => {
    await page.route("**/api/help-chat", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: [
          'data: {"content":"Pins are placed from the Reel IDs tab."}',
          "",
          'data: {"done":true}',
          "",
        ].join("\n"),
      }),
    );

    await page.goto("/help");
    await expect(page.getByTestId("text-help-chat-scope")).toContainText(
      "Ask about a Master Reel Counter workflow",
    );
    await expect(page.getByTestId("text-help-chat-grounding")).toContainText(
      "Answers use approved Help topics and may not cover every question. If a topic is not covered, open the Full Help Guide.",
    );
    await expect(page.getByText(/I know about all features, workflows, and tips/)).not.toBeVisible();
    await page.getByTestId("input-help-chat").fill("How do I place pins?");
    await page.getByTestId("button-send-help-chat").click();

    await expect(page.getByTestId("chat-message-assistant-1")).toContainText(
      "Pins are placed from the Reel IDs tab.",
    );
  });

  test("help chat preserves the active identity transcript across navigation", async ({ page }) => {
    await page.route("**/api/help-chat", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: [
          'data: {"content":"This stays with the current identity."}',
          "",
          'data: {"done":true}',
          "",
        ].join("\n"),
      }),
    );

    await page.goto("/help");
    await page.getByTestId("input-help-chat").fill("Keep this for me");
    await page.getByTestId("button-send-help-chat").click();
    await expect(page.getByTestId("chat-message-assistant-1")).toContainText(
      "This stays with the current identity.",
    );

    await page.goto("/");
    await page.goto("/help");
    await expect(page.getByTestId("chat-message-user-0")).toContainText("Keep this for me");
    await expect(page.getByTestId("chat-message-assistant-1")).toContainText(
      "This stays with the current identity.",
    );
  });

  test("help chat trims oversized transcripts while restoring and streaming", async ({ page }) => {
    await page.route("**/api/help-chat", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: [
          'data: {"content":"The newest answer is retained."}',
          "",
          'data: {"done":true}',
          "",
        ].join("\n"),
      }),
    );

    await page.goto("/help");
    await page.getByTestId("input-help-chat").fill("Create a storage key");
    await page.getByTestId("button-send-help-chat").click();
    await expect(page.getByTestId("chat-message-assistant-1")).toContainText(
      "The newest answer is retained.",
    );

    const storageKey = await page.evaluate(() =>
      Object.keys(sessionStorage).find((key) => key.startsWith("help-chat-state-")),
    );
    expect(storageKey).toBeTruthy();

    const oversizedTranscript = Array.from({ length: 60 }, (_, index) => ({
      role: index % 2 === 0 ? "user" : "assistant",
      content: index % 2 === 0 ? `Older question ${index}` : `Older answer ${index}`,
    }));
    await page.evaluate(
      ({ key, transcript }) => sessionStorage.setItem(key!, JSON.stringify(transcript)),
      { key: storageKey, transcript: oversizedTranscript },
    );
    await page.reload();

    await expect(page.getByText("Older question 0")).not.toBeVisible();
    await expect(page.getByText("Older question 10")).toBeVisible();
    await expect(page.getByText("Older answer 59")).toBeVisible();
    await expect(page.locator('[data-testid^="chat-message-"]')).toHaveCount(50);

    await page.getByTestId("input-help-chat").fill("What is newest?");
    await page.getByTestId("button-send-help-chat").click();
    await expect(page.getByText("The newest answer is retained.")).toBeVisible();
    await expect(page.getByText("Older question 0")).not.toBeVisible();
    await expect(page.locator('[data-testid^="chat-message-"]')).toHaveCount(50);

    const persistedCount = await page.evaluate((key) => {
      const stored = sessionStorage.getItem(key!);
      return stored ? JSON.parse(stored).length : 0;
    }, storageKey);
    expect(persistedCount).toBe(50);
  });

  test("help chat does not expose one approved identity transcript to another", async ({
    page,
    secondApprovedIdentity,
  }) => {
    await page.route("**/api/help-chat", (route) =>
      route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: [
          'data: {"content":"Only the first identity should see this."}',
          "",
          'data: {"done":true}',
          "",
        ].join("\n"),
      }),
    );

    await page.goto("/help");
    await page.getByTestId("input-help-chat").fill("Private first identity question");
    await page.getByTestId("button-send-help-chat").click();
    await expect(page.getByTestId("chat-message-user-0")).toContainText(
      "Private first identity question",
    );

    await clerkTesting.signOut({ page });
    await page.goto("/sign-in");
    await clerkTesting.signIn({
      page,
      emailAddress: secondApprovedIdentity.email,
    });
    await page.goto("/help");

    await expect(page.getByTestId("input-help-chat")).toBeVisible();
    await expect(page.getByText("Private first identity question")).not.toBeVisible();
    await expect(page.getByText("Only the first identity should see this.")).not.toBeVisible();
  });

  test("help chat shows a recovery message when the route returns an error", async ({ page }) => {
    await page.route("**/api/help-chat", (route) =>
      route.fulfill({
        status: 502,
        contentType: "application/json",
        body: JSON.stringify({ error: "Failed to get response" }),
      }),
    );

    await page.goto("/help");
    await page.getByTestId("input-help-chat").fill("Will this fail?");
    await page.getByTestId("button-send-help-chat").click();

    await expect(page.getByTestId("chat-message-assistant-1")).toContainText(
      "Sorry, I couldn't get a response. Please try again.",
    );
  });
});