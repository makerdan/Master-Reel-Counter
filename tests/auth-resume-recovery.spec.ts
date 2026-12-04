import { expect, test, type Page } from "@playwright/test";

const approved = {
  id: "resume-owner", firstName: "Resume", approved: true, rejected: false,
  role: "User", identityAliases: ["user_resume"], capabilities: {},
};

// Only the provider boundary and protected page are fixtures. App, router,
// useAuth, query lifecycle, recovery card and browser storage are real.
async function installFixture(page: Page) {
  await page.route("**/node_modules/.vite/deps/@clerk_react.js*", route => route.fulfill({
    contentType: "application/javascript",
    body: `
      import React from "/@id/react";
      const listeners = new Set();
      let identity = "user_resume";
      let sessionId = "session_resume";
      let revision = 0;
      const session = { id: sessionId, touch: async () => {
        window.resumeFixture.touches++;
        if (window.resumeFixture.hangTouch) await new Promise(() => {});
      }};
      const clerk = {
        get user() { return identity ? { id: identity } : null; },
        get session() { return identity ? session : null; },
        addListener(fn) { listeners.add(fn); return () => listeners.delete(fn); },
        signOut: async (options) => {
          window.resumeFixture.redirect = options?.redirectUrl;
          window.resumeFixture.switchIdentity(null);
        }
      };
      window.resumeFixture = {
        touches: 0, hangTouch: false, redirect: null,
        switchIdentity(id) {
          identity = id; session.id = "session_" + id; revision++;
          listeners.forEach(fn => fn({ user: clerk.user }));
        },
      };
      function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
      function observe() { React.useSyncExternalStore(subscribe, () => revision); }
      export function useAuth() { observe(); return { isLoaded: true, isSignedIn: !!identity }; }
      export function useUser() { observe(); return { user: clerk.user }; }
      export function useClerk() { observe(); return clerk; }
      export const ClerkProvider = ({children}) => children;
      export const ClerkLoaded = ({children}) => children;
      export const ClerkLoading = () => null;
      export const ClerkFailed = () => null;
      export const SignIn = () => React.createElement("div", {id:"sign-in-fixture"}, "Sign in");
      export const SignUp = SignIn;
    `,
  }));
  await page.route("**/src/pages/settings.tsx*", route => route.fulfill({
    contentType: "application/javascript",
    body: `
      import React from "/@id/react";
      import { useAuth } from "/src/hooks/use-auth.ts";
      export default function Settings() {
        const auth = useAuth();
        return React.createElement("div", { "data-testid": "protected-settings" }, auth.user.id);
      }
    `,
  }));
  await page.route("**/api/**", route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/auth/user") return route.fallback();
    // These fixtures model signed-in accounts, including restricted accounts.
    // Guest detection must report account precedence, not the generic [] stub.
    if (path === "/api/guest/identity") return route.fulfill({ status: 409, json: { message: "Account fixture" } });
    return route.fulfill({ json: path === "/api/settings" ? {} : [] });
  });
}

async function foreground(page: Page) {
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    window.dispatchEvent(new Event("focus"));
  });
}

async function settledAccount(page: Page) {
  await expect.poll(() => page.evaluate(async () => {
    const { queryClient } = await import("/src/lib/queryClient.ts" as string);
    return queryClient.isFetching({ queryKey: ["/api/auth/user"] });
  })).toBe(0);
}

test("R1 transient foreground 401 recovers without rejection or same-owner storage loss", async ({ page }) => {
  await installFixture(page);
  let requests = 0;
  let failuresRemaining = 0;
  const statuses: number[] = [];
  await page.route("**/api/auth/user", route => {
    requests++;
    const unauthorized = failuresRemaining-- > 0;
    statuses.push(unauthorized ? 401 : 200);
    return route.fulfill(unauthorized
      ? { status: 401, json: { message: "Unauthorized" } }
      : { json: approved });
  });
  await page.goto("/settings");
  await expect(page.getByTestId("protected-settings")).toHaveText(approved.id);
  await settledAccount(page);
  await page.evaluate(async () => {
    sessionStorage.setItem("dash:resume-owner:fixture", "keep");
    const queue = await import("/src/lib/offlineQueue.ts" as string);
    await queue.saveEntryToQueue({
      id: "resume-offline", userId: "resume-owner", sessionId: 42,
      data: { label: "saved offline" }, createdAt: Date.now(),
      permanentlyFailed: true, failureReason: "Fixture retained offline work",
    });
    const seen: string[] = [];
    (window as any).resumeCards = seen;
    new MutationObserver(() => {
      if (document.querySelector('[data-testid="card-identity-rejected"]')) seen.push("rejected");
    }).observe(document.body, { childList: true, subtree: true });
  });
  failuresRemaining = 1;
  await foreground(page);
  await expect.poll(() => statuses).toContain(401);
  await expect.poll(() => statuses.slice(statuses.indexOf(401), statuses.indexOf(401) + 2))
    .toEqual([401, 200]);
  await settledAccount(page);
  await expect(page.getByTestId("protected-settings")).toHaveText(approved.id);
  expect(await page.evaluate(() => (window as any).resumeCards)).toEqual([]);
  expect(statuses.slice(statuses.indexOf(401), statuses.indexOf(401) + 2)).toEqual([401, 200]);
  await expect(page).toHaveURL(/\/settings$/);
  expect(await page.evaluate(() => (window as any).resumeCards)).toEqual([]);
  expect(await page.evaluate(() => sessionStorage.getItem("dash:resume-owner:fixture"))).toBe("keep");
  expect(await page.evaluate(async () => {
    const queue = await import("/src/lib/offlineQueue.ts" as string);
    return (await queue.getQueuedEntries(42, "resume-owner")).map((entry: any) => entry.id);
  })).toEqual(["resume-offline"]);
  expect(await page.evaluate(() => (window as any).resumeFixture.touches)).toBe(1);
});

test("R2 persistent 401 stops automatically and manual retry preserves the route", async ({ page }) => {
  await installFixture(page);
  let fail = false;
  let requests = 0;
  await page.route("**/api/auth/user", route => {
    requests++;
    return route.fulfill(fail ? { status: 401, json: {} } : { json: approved });
  });
  await page.goto("/settings?tab=profile");
  await expect(page.getByTestId("protected-settings")).toBeVisible();
  await settledAccount(page);
  const before = requests;
  fail = true;
  await foreground(page);
  await expect(page.getByText("Session could not be confirmed", { exact: true })).toBeVisible();
  await expect(page.getByTestId("button-refresh-identity")).toBeEnabled();
  await expect(page.getByTestId("button-sign-in-again")).toBeEnabled();
  await expect(page.getByTestId("protected-settings")).not.toBeVisible();
  await expect(page.getByTestId("card-identity-rejected")).not.toBeVisible();
  expect(requests).toBe(before + 2);
  for (let i = 0; i < 8; i++) await foreground(page);
  await page.waitForTimeout(500); // observe that events do not restart exhausted recovery
  expect(requests).toBe(before + 2);
  fail = false;
  await page.getByTestId("button-refresh-identity").click();
  await expect(page.getByTestId("protected-settings")).toHaveText(approved.id);
  await expect(page).toHaveURL(/\/settings\?tab=profile$/);
});

test("R2 sign-in again retains the return path and genuine logout clears protected hints", async ({ page }) => {
  await installFixture(page);
  await page.route("**/api/auth/user", route => route.fulfill({ status: 401, json: {} }));
  await page.goto("/settings?tab=profile");
  await expect(page.getByText("Session could not be confirmed", { exact: true })).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem("dash:resume-owner:fixture", "private"));
  await page.getByTestId("button-sign-in-again").click();
  await expect.poll(() => page.evaluate(() => (window as any).resumeFixture.redirect))
    .toBe("/sign-in?redirect_url=%2Fsettings%3Ftab%3Dprofile");
  expect(await page.evaluate(() => sessionStorage.getItem("dash:resume-owner:fixture"))).toBeNull();
  await expect(page.getByTestId("protected-settings")).not.toBeVisible();
});

for (const scenario of [
  { title: "rejected", status: 200, body: { ...approved, approved: false, rejected: true }, card: "rejected", heading: "Access Denied" },
  { title: "pending", status: 200, body: { ...approved, approved: false }, card: "pending", heading: "Pending Approval" },
  { title: "not provisioned", status: 404, body: { message: "not_provisioned" }, card: "not-provisioned", heading: "Account not provisioned" },
  { title: "service error", status: 503, body: {}, card: "service-error", heading: "Service temporarily unavailable" },
]) {
  test(`R2 authoritative ${scenario.title} retains its restrictions`, async ({ page }) => {
    await installFixture(page);
    await page.route("**/api/auth/user", route => route.fulfill({ status: scenario.status, json: scenario.body }));
    await page.goto("/settings");
    await expect(page.getByTestId(`card-identity-${scenario.card}`)).toBeVisible();
    await expect(page.getByRole("heading", { name: scenario.heading, exact: true })).toBeVisible();
    await expect(page.getByTestId("protected-settings")).not.toBeVisible();
    expect(await page.evaluate(() => (window as any).resumeFixture.touches)).toBe(0);
    if (scenario.card === "rejected") {
      await expect(page.getByTestId("button-refresh-identity")).not.toBeVisible();
    } else {
      await expect(page.getByTestId("button-refresh-identity")).toBeVisible();
    }
  });
}

test("R3 repeated foreground events share one recovery and late old-account responses cannot authorize", async ({ page }) => {
  await installFixture(page);
  let phase: "initial" | "recovering" | "switched" = "initial";
  let recoveryRequests = 0;
  let releaseOld: (() => Promise<void>) | undefined;
  await page.route("**/api/auth/user", async route => {
    if (phase === "initial") return route.fulfill({ json: approved });
    if (phase === "switched") return route.fulfill({ json: {
      ...approved, id: "new-owner", identityAliases: ["user_new"],
    } });
    recoveryRequests++;
    if (recoveryRequests === 1) return route.fulfill({ status: 401, json: {} });
    await new Promise<void>(resolve => {
      releaseOld = async () => {
        await route.fulfill({ json: approved }).catch(() => {});
        resolve();
      };
    });
  });
  await page.goto("/settings");
  await expect(page.getByTestId("protected-settings")).toHaveText(approved.id);
  await settledAccount(page);
  await page.evaluate(async () => {
    sessionStorage.setItem("dash:resume-owner:fixture", "private");
    const { queryClient } = await import("/src/lib/queryClient.ts" as string);
    queryClient.setQueryData(["/api/owner-data"], { private: "old-owner" });
  });
  phase = "recovering";
  await foreground(page);
  await expect.poll(() => !!releaseOld).toBe(true);
  await expect(page.getByTestId("card-identity-session-unconfirmed")).toBeVisible();
  await expect(page.getByTestId("protected-settings")).not.toBeVisible();
  for (let i = 0; i < 10; i++) await foreground(page);
  expect(recoveryRequests).toBe(2);
  expect(await page.evaluate(() => (window as any).resumeFixture.touches)).toBe(1);
  phase = "switched";
  await page.evaluate(() => (window as any).resumeFixture.switchIdentity("user_new"));
  await expect(page.getByTestId("protected-settings")).toHaveText("new-owner");
  await releaseOld!();
  await settledAccount(page);
  await expect(page.getByTestId("protected-settings")).toHaveText("new-owner");
  expect(await page.evaluate(() => sessionStorage.getItem("dash:resume-owner:fixture"))).toBeNull();
  expect(await page.evaluate(async () => {
    const { queryClient } = await import("/src/lib/queryClient.ts" as string);
    return queryClient.getQueryData(["/api/owner-data"]) ?? null;
  })).toBeNull();
});

test("R3 a stalled Clerk readiness call has a finite deadline", async ({ page }) => {
  await installFixture(page);
  let fail = false;
  let requests = 0;
  await page.route("**/api/auth/user", route => {
    requests++;
    return route.fulfill(fail ? { status: 401, json: {} } : { json: approved });
  });
  await page.goto("/settings");
  await expect(page.getByTestId("protected-settings")).toBeVisible();
  await settledAccount(page);
  await page.evaluate(() => { (window as any).resumeFixture.hangTouch = true; });
  const before = requests;
  fail = true;
  await foreground(page);
  await expect(page.getByText("Session could not be confirmed", { exact: true })).toBeVisible({ timeout: 7_000 });
  await expect(page.getByTestId("button-refresh-identity")).toBeEnabled();
  expect(requests).toBe(before + 1);
  await expect(page.getByTestId("protected-settings")).not.toBeVisible();
});

for (const status of ["rejected", "pending"] as const) {
  test(`R2 fresh ${status} cannot reuse cached approval`, async ({ page }) => {
    await installFixture(page);
    let restricted = false;
    await page.route("**/api/auth/user", route => route.fulfill({ json: restricted
      ? { ...approved, approved: false, rejected: status === "rejected" }
      : approved }));
    await page.goto("/settings");
    await expect(page.getByTestId("protected-settings")).toBeVisible();
    await settledAccount(page);
    await page.evaluate(() => sessionStorage.setItem("dash:resume-owner:fixture", "private"));
    restricted = true;
    await foreground(page);
    await expect(page.getByTestId(`card-identity-${status}`)).toBeVisible();
    await expect(page.getByTestId("protected-settings")).not.toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem("dash:resume-owner:fixture"))).toBeNull();
  });
}

test("R2 an account request that never responds cannot leave an endless spinner", async ({ page }) => {
  await installFixture(page);
  await page.route("**/api/auth/user", () => {});
  await page.goto("/settings");
  await expect(page.getByTestId("card-identity-service-error")).toBeVisible({ timeout: 12_000 });
  await expect(page.getByTestId("button-refresh-identity")).toBeEnabled();
  await expect(page.getByTestId("protected-settings")).not.toBeVisible();
});
