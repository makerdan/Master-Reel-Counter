import { expect, test } from "./fixtures";

const ownerUser = {
  id: "owner-account-management",
  email: "owner@example.com",
  firstName: "Owner",
  lastName: "Account",
  approved: true,
  rejected: false,
  role: "Admin",
};

async function fulfillJson(
  route: import("@playwright/test").Route,
  body: unknown,
  status = 200,
): Promise<void> {
  await route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  });
}

async function mockOwnerAuth(page: import("@playwright/test").Page): Promise<void> {
  await page.route("**/api/auth/user", async (route) => {
    await fulfillJson(route, ownerUser);
  });
}

test.describe("owner account-management loading", () => {
  test("shows loading and a retryable owner error before succeeding", async ({ page }) => {
    await mockOwnerAuth(page);
    let requestCount = 0;
    await page.route("**/api/admin/users", async (route) => {
      requestCount += 1;
      if (requestCount === 1) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        await fulfillJson(route, { message: "temporary failure" }, 503);
        return;
      }
      await fulfillJson(route, [ownerUser]);
    });

    await page.goto("/settings#admin");
    await expect(page.getByTestId("tab-trigger-admin")).toBeVisible();
    await expect(page.getByTestId("admin-users-loading")).toBeVisible();
    await expect(page.getByTestId("admin-users-error")).toBeVisible();
    await expect(page.getByText("Check your connection and try again.")).toBeVisible();

    await page.getByTestId("button-retry-admin-users").click();
    await expect(page.getByTestId(`row-user-${ownerUser.id}`)).toBeVisible();
  });

  test("does not show a non-owner denial as an owner error", async ({ page }) => {
    await page.route("**/api/auth/user", async (route) => {
      await fulfillJson(route, {
        ...ownerUser,
        id: "non-owner-account-management",
        role: "User",
      });
    });
    await page.route("**/api/admin/users", async (route) => {
      await fulfillJson(route, { message: "Forbidden" }, 403);
    });

    await page.goto("/settings#admin");
    await expect(page.getByTestId("tab-trigger-admin")).toHaveCount(0);
    await expect(page.getByTestId("admin-users-error")).toHaveCount(0);
  });
});

test("shows analytics read failures and recovers each surface on retry", async ({ page }) => {
  await mockOwnerAuth(page);
  await page.route("**/api/admin/users", async (route) => {
    await fulfillJson(route, [ownerUser]);
  });
  await page.route("**/api/admin/rejected-users/count", async (route) => {
    await fulfillJson(route, { count: 0 });
  });
  await page.route("**/api/admin/ai-health", async (route) => {
    await fulfillJson(route, { configured: false, availability: "unknown", models: [] });
  });

  const responses: Record<string, unknown> = {
    "/api/admin/summary": {
      totalUsers: 4,
      newUsersWeek: 1,
      newUsersMonth: 2,
      totalSessions: 3,
      totalEntries: 8,
      totalPhotos: 5,
    },
    "/api/admin/ai-usage": {
      totalRequests: 2,
      totalPromptTokens: 11,
      totalCompletionTokens: 7,
      byFeature: [{ feature: "chat", requests: 2, promptTokens: 11, completionTokens: 7 }],
      byUser: [{ userId: "admin-user", displayName: "Admin User", requests: 2, tokens: 18 }],
      dailyTrend: [],
    },
    "/api/admin/page-views": {
      totalViews: 6,
      uniqueVisitorsToday: 3,
      byPath: [{ path: "/settings", views: 6 }],
      dailyTrend: [],
    },
    "/api/admin/feedback": [{
      id: 1,
      topic: "bug_report",
      message: "Feedback loaded after retry",
      page: "/settings",
      status: "new",
      createdAt: "2026-01-01T00:00:00.000Z",
    }],
  };
  const surfaces = [
    { path: "/api/admin/summary", testId: "admin-summary", buttonId: "button-retry-admin-summary" },
    { path: "/api/admin/ai-usage", testId: "admin-ai-usage", buttonId: "button-retry-admin-ai-usage" },
    { path: "/api/admin/page-views", testId: "admin-page-views", buttonId: "button-retry-admin-page-views" },
    { path: "/api/admin/feedback", testId: "admin-feedback", buttonId: "button-retry-admin-feedback" },
  ];
  let releaseInitialFailures!: () => void;
  const initialFailureGate = new Promise<void>((resolve) => {
    releaseInitialFailures = resolve;
  });
  const requestCounts = new Map<string, number>();
  for (const surface of surfaces) {
    await page.route(`**${surface.path}`, async (route) => {
      const requestCount = (requestCounts.get(surface.path) ?? 0) + 1;
      requestCounts.set(surface.path, requestCount);
      if (requestCount === 1) {
        await initialFailureGate;
        if (surface.path === "/api/admin/page-views") {
          await route.abort("failed");
        } else {
          await fulfillJson(route, { message: "temporary failure" }, 503);
        }
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
      await fulfillJson(route, responses[surface.path]);
    });
  }

  await page.goto("/settings#admin");
  await Promise.all(surfaces.map((surface) =>
    expect(page.getByTestId(`${surface.testId}-loading`)).toBeVisible(),
  ));
  releaseInitialFailures();
  await Promise.all(surfaces.map((surface) =>
    expect(page.getByTestId(`${surface.testId}-error`)).toBeVisible(),
  ));
  await expect(page.getByTestId("admin-feedback-empty")).toHaveCount(0);

  for (const surface of surfaces) {
    const retryButton = page.getByTestId(surface.buttonId);
    await retryButton.click();
    await expect(retryButton).toHaveText("Retrying…");
    await expect(page.getByTestId(`${surface.testId}-retrying`)).toBeVisible();
  }

  for (const surface of surfaces) {
    await expect(page.getByTestId(`${surface.testId}-error`)).toHaveCount(0);
    await expect(page.getByTestId(`${surface.testId}-retrying`)).toHaveCount(0);
  }
  await expect(page.getByTestId("admin-stat-total-users")).toHaveText("4");
  await expect(page.getByTestId("ai-stat-total-calls")).toHaveText("2");
  await expect(page.getByTestId("pv-stat-views-(30d)")).toHaveText("6");
  await expect(page.getByText("Feedback loaded after retry")).toBeVisible();
  await expect(page.getByTestId("admin-feedback-empty")).toHaveCount(0);
});

test("shows successful empty states for analytics and feedback reads", async ({ page }) => {
  await mockOwnerAuth(page);
  await page.route("**/api/admin/users", async (route) => {
    await fulfillJson(route, [ownerUser]);
  });
  await page.route("**/api/admin/rejected-users/count", async (route) => {
    await fulfillJson(route, { count: 0 });
  });
  await page.route("**/api/admin/ai-health", async (route) => {
    await fulfillJson(route, { configured: false, availability: "unknown", models: [] });
  });
  await page.route("**/api/admin/summary", async (route) => {
    await fulfillJson(route, {
      totalUsers: 0,
      newUsersWeek: 0,
      newUsersMonth: 0,
      totalSessions: 0,
      totalEntries: 0,
      totalPhotos: 0,
    });
  });
  await page.route("**/api/admin/ai-usage", async (route) => {
    await fulfillJson(route, {
      totalRequests: 0,
      totalPromptTokens: 0,
      totalCompletionTokens: 0,
      byFeature: [],
      byUser: [],
      dailyTrend: [],
    });
  });
  await page.route("**/api/admin/page-views", async (route) => {
    await fulfillJson(route, {
      totalViews: 0,
      uniqueVisitorsToday: 0,
      byPath: [],
      dailyTrend: [],
    });
  });
  await page.route("**/api/admin/feedback", async (route) => {
    await fulfillJson(route, []);
  });

  await page.goto("/settings#admin");
  for (const testId of [
    "admin-summary-empty",
    "admin-ai-usage-empty",
    "admin-page-views-empty",
    "admin-feedback-empty",
  ]) {
    await expect(page.getByTestId(testId)).toBeVisible();
  }
  for (const testId of ["admin-summary", "admin-ai-usage", "admin-page-views", "admin-feedback"]) {
    await expect(page.getByTestId(`${testId}-error`)).toHaveCount(0);
  }
  await expect(page.getByTestId("admin-stat-total-users")).toHaveText("0");
  await expect(page.getByTestId("ai-stat-total-calls")).toHaveText("0");
  await expect(page.getByTestId("pv-stat-views-(30d)")).toHaveText("0");
});

test("keeps block-list confirmation accurate when its count request fails", async ({ page }) => {
  await mockOwnerAuth(page);
  let countRequestCount = 0;
  await page.route("**/api/admin/users", async (route) => {
    await fulfillJson(route, [ownerUser]);
  });
  await page.route("**/api/admin/rejected-users/count", async (route) => {
    countRequestCount += 1;
    if (countRequestCount === 1) {
      await fulfillJson(route, { message: "temporary failure" }, 503);
      return;
    }
    await fulfillJson(route, { count: 2 });
  });

  const initialCountFailure = page.waitForResponse(
    (response) =>
      response.url().includes("/api/admin/rejected-users/count") &&
      response.status() === 503,
  );
  await page.goto("/settings#admin");
  await initialCountFailure;
  await expect(page.getByTestId("rejected-count-error")).toBeVisible();
  await expect(page.getByTestId("button-clear-rejected")).toBeDisabled();

  await page.getByTestId("button-retry-rejected-count").click();
  await expect(page.getByTestId("button-clear-rejected")).toBeEnabled();
  await page.getByTestId("button-clear-rejected").click();

  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("This will unblock 2 rejected users");
  await expect(page.getByTestId("button-confirm-clear-rejected")).toHaveText("Clear 2 blocked users");
});

test("shows the five selectable AI models with registry status and active Scan/Help Chat roles", async ({ page }) => {
  await mockOwnerAuth(page);
  await page.route("**/api/admin/users", async (route) => {
    await fulfillJson(route, [ownerUser]);
  });
  await page.route("**/api/admin/rejected-users/count", async (route) => {
    await fulfillJson(route, { count: 0 });
  });
  await page.route("**/api/admin/ai-models", async (route) => {
    await fulfillJson(route, {
      scanModelId: "GPT-4.1",
      helpChatModelId: "Gemini-3.1-Pro",
      updatedAt: "2026-12-10T00:00:00.000Z",
      defaults: { scanModelId: "Claude-Sonnet-4.6", helpChatModelId: "Claude-Sonnet-4.6" },
      features: {
        scan: {
          models: [
            { id: "Claude-Sonnet-4.6", label: "Claude-Sonnet-4.6", supported: true, disabledReason: null },
            { id: "Gemini-3-Flash", label: "Gemini-3-Flash", supported: true, disabledReason: null },
            { id: "GPT-4.1-mini", label: "GPT-4.1-mini", supported: true, disabledReason: null },
            { id: "GPT-4.1", label: "GPT-4.1", supported: true, disabledReason: null },
            {
              id: "Gemini-3.1-Pro",
              label: "Gemini-3.1-Pro",
              supported: false,
              disabledReason: "Image input is not verified in current Poe documentation for Scan.",
            },
          ],
        },
        helpChat: {
          models: [
            { id: "Claude-Sonnet-4.6", label: "Claude-Sonnet-4.6", supported: true, disabledReason: null },
            { id: "Gemini-3-Flash", label: "Gemini-3-Flash", supported: true, disabledReason: null },
            { id: "GPT-4.1-mini", label: "GPT-4.1-mini", supported: true, disabledReason: null },
            { id: "GPT-4.1", label: "GPT-4.1", supported: true, disabledReason: null },
            { id: "Gemini-3.1-Pro", label: "Gemini-3.1-Pro", supported: true, disabledReason: null },
          ],
        },
      },
    });
  });
  await page.route("**/api/admin/ai-health", async (route) => {
    await fulfillJson(route, {
      configured: true,
      availability: "unknown",
      models: [
        { id: "Claude-Sonnet-4.6", label: "Claude-Sonnet-4.6", enabled: true, availability: "unknown" },
        { id: "Gemini-3-Flash", label: "Gemini-3-Flash", enabled: true, availability: "unknown" },
        { id: "GPT-4.1-mini", label: "GPT-4.1-mini", enabled: false, availability: "unknown" },
        { id: "GPT-4.1", label: "GPT-4.1", enabled: true, availability: "unknown" },
        { id: "Gemini-3.1-Pro", label: "Gemini 3.1 Pro", enabled: true, availability: "unknown" },
        { id: "Claude-Sonnet-4.5", label: "Claude Sonnet 4.5", enabled: true, availability: "unknown" },
        { id: "unrelated-provider-model", label: "Unrelated model", enabled: true, availability: "unknown" },
      ],
    });
  });

  await page.goto("/settings#admin");
  await expect(page.getByTestId("section-ai-health")).toBeVisible();
  await expect(page.getByTestId("badge-ai-api-status")).toHaveText("Configured; availability unknown");
  await expect(page.getByTestId("badge-ai-api-status")).not.toHaveClass(/border-green|destructive/);
  await expect(page.getByTestId("text-ai-health-active-scan")).toHaveText("Scan: GPT-4.1");
  await expect(page.getByTestId("text-ai-health-active-help-chat")).toHaveText("Help Chat: Gemini-3.1-Pro");

  await expect(page.locator('[data-testid^="badge-ai-model-"]')).toHaveCount(5);

  await expect(page.getByTestId("badge-ai-model-Claude-Sonnet-4.6")).toHaveAttribute(
    "aria-label",
    "Claude-Sonnet-4.6: enabled; availability unknown",
  );
  await expect(page.getByTestId("badge-ai-model-Claude-Sonnet-4.6")).toContainText("Claude-Sonnet-4.6 · enabled");
  await expect(page.getByTestId("badge-ai-model-Claude-Sonnet-4.6")).not.toContainText("Active:");

  await expect(page.getByTestId("badge-ai-model-Gemini-3-Flash")).toHaveAttribute(
    "aria-label",
    "Gemini-3-Flash: enabled; availability unknown",
  );
  await expect(page.getByTestId("badge-ai-model-Gemini-3-Flash")).toContainText("Gemini-3-Flash · enabled");

  await expect(page.getByTestId("badge-ai-model-GPT-4.1-mini")).toHaveAttribute(
    "aria-label",
    "GPT-4.1-mini: disabled; availability unknown",
  );
  await expect(page.getByTestId("badge-ai-model-GPT-4.1-mini")).toContainText("GPT-4.1-mini · disabled");

  await expect(page.getByTestId("badge-ai-model-GPT-4.1")).toHaveAttribute(
    "aria-label",
    "GPT-4.1: enabled; active for Scan; availability unknown",
  );
  await expect(page.getByTestId("badge-ai-model-GPT-4.1")).toContainText("GPT-4.1 · enabled · Active: Scan");
  await expect(page.getByTestId("badge-ai-model-GPT-4.1")).not.toHaveClass(/border-green|destructive/);

  await expect(page.getByTestId("badge-ai-model-Gemini-3.1-Pro")).toHaveAttribute(
    "aria-label",
    "Gemini-3.1-Pro: enabled; active for Help Chat; availability unknown",
  );
  await expect(page.getByTestId("badge-ai-model-Gemini-3.1-Pro")).toContainText(
    "Gemini-3.1-Pro · enabled · Active: Help Chat",
  );

  await expect(page.getByTestId("badge-ai-model-Claude-Sonnet-4.5")).toHaveCount(0);
  await expect(page.getByText("Unrelated model")).toHaveCount(0);
});

test.describe("Admin AI Model Selection", () => {
  test("hides AI Model Selection controls from non-admin users", async ({ page }) => {
    await page.route("**/api/auth/user", async (route) => {
      await fulfillJson(route, {
        ...ownerUser,
        id: "non-admin-ai-models",
        role: "User",
      });
    });

    await page.goto("/settings#admin");
    await expect(page.getByTestId("tab-trigger-admin")).toHaveCount(0);
    await expect(page.getByTestId("card-ai-model-selection")).toHaveCount(0);
    await expect(page.getByTestId("select-ai-model-scan")).toHaveCount(0);
    await expect(page.getByTestId("select-ai-model-help-chat")).toHaveCount(0);
  });

  test("shows separate Scan and Help Chat selectors with disabled choices and persists across reload", async ({ page }) => {
    const requestedLabels = [
      "Claude-Sonnet-4.6",
      "Gemini-3-Flash",
      "GPT-4.1-mini",
      "GPT-4.1",
      "Gemini-3.1-Pro",
    ];

    try {
      await page.goto("/settings#admin");
      const card = page.getByTestId("card-ai-model-selection");
      await expect(card).toBeVisible({ timeout: 15_000 });

      const scanTrigger = page.getByTestId("select-ai-model-scan");
      const helpTrigger = page.getByTestId("select-ai-model-help-chat");
      await expect(scanTrigger).toBeVisible({ timeout: 15_000 });
      await expect(helpTrigger).toBeVisible();
      await expect(page.getByTestId("text-ai-model-scan-disabled-note")).toContainText("Gemini-3.1-Pro");

      // Open Scan selector: all 5 requested labels appear, and Gemini-3.1-Pro is disabled.
      await scanTrigger.click();
      for (const label of requestedLabels) {
        await expect(page.getByTestId(`option-ai-model-scan-${label}`)).toContainText(label);
      }
      await expect(page.getByTestId("option-ai-model-scan-Gemini-3.1-Pro")).toHaveAttribute("data-disabled", "");
      await page.getByTestId("option-ai-model-scan-GPT-4.1").click();

      // Open Help Chat selector: all 5 requested labels appear, and Gemini-3.1-Pro is selectable.
      await helpTrigger.click();
      for (const label of requestedLabels) {
        await expect(page.getByTestId(`option-ai-model-help-chat-${label}`)).toContainText(label);
      }
      await expect(page.getByTestId("option-ai-model-help-chat-Gemini-3.1-Pro")).not.toHaveAttribute("data-disabled", "");
      await page.getByTestId("option-ai-model-help-chat-Gemini-3.1-Pro").click();

      const saveButton = page.getByTestId("button-save-ai-models");
      await expect(saveButton).toBeEnabled();
      await saveButton.click();
      await expect(page.getByTestId("status-ai-models-saved")).toBeVisible();

      // System Health AI Services immediately reflects the saved Scan and Help Chat selections.
      await expect(page.getByTestId("text-ai-health-active-scan")).toHaveText("Scan: GPT-4.1");
      await expect(page.getByTestId("text-ai-health-active-help-chat")).toHaveText("Help Chat: Gemini-3.1-Pro");
      await expect(page.getByTestId("badge-ai-model-GPT-4.1")).toContainText("Active: Scan");
      await expect(page.getByTestId("badge-ai-model-Gemini-3.1-Pro")).toContainText("Active: Help Chat");
      await expect(page.getByTestId("badge-ai-model-Claude-Sonnet-4.6")).not.toContainText("Active:");

      // Reload and confirm both selections persisted app-wide and in System Health.
      await page.reload();
      await expect(page.getByTestId("select-ai-model-scan")).toContainText("GPT-4.1", { timeout: 15_000 });
      await expect(page.getByTestId("select-ai-model-help-chat")).toContainText("Gemini-3.1-Pro");
      await expect(page.getByTestId("text-ai-health-active-scan")).toHaveText("Scan: GPT-4.1");
      await expect(page.getByTestId("text-ai-health-active-help-chat")).toHaveText("Help Chat: Gemini-3.1-Pro");
      await expect(page.locator('[data-testid^="badge-ai-model-"]')).toHaveCount(5);
      await expect(page.getByTestId("badge-ai-model-GPT-4.1")).toContainText("Active: Scan");
      await expect(page.getByTestId("badge-ai-model-Gemini-3.1-Pro")).toContainText("Active: Help Chat");
    } finally {
      await page.request.patch("/api/admin/ai-models", {
        data: {
          scanModelId: "Claude-Sonnet-4.6",
          helpChatModelId: "Claude-Sonnet-4.6",
        },
      }).catch(() => {});
    }
  });
});