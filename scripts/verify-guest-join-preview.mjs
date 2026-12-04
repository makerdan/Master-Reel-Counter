// Manual, task-owned HTTPS preview probe. Never prints invitation/identity data.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { chromium } from "@playwright/test";
import pg from "pg";

assert.equal(process.env.NODE_ENV === "production", false, "Development preview only");
const host = process.env.REPLIT_DEV_DOMAIN;
assert.ok(host && /^[a-zA-Z0-9.-]+\.replit\.dev$/.test(host), "Exact development preview host required");
const origin = `https://${host}`;
const database = new pg.Client({ connectionString: process.env.DATABASE_URL, statement_timeout: 10_000 });
const owner = `guest-join-probe-${randomUUID()}`;
const token = randomBytes(24).toString("base64url");
let sessionId;
let browser;
const evidence = { https: true, stages: [], cleanup: false };
await database.connect();
try {
  // Inspect prerequisites before creating any fixture; never apply migrations.
  await database.query("SELECT credential_hash FROM session_guests LIMIT 0");
  sessionId = (await database.query(
    "INSERT INTO counting_sessions (user_id,name) VALUES ($1,$2) RETURNING id",
    [owner, "Disposable invitation check"],
  )).rows[0].id;
  await database.query(
    "INSERT INTO session_invite_links (session_id,token,created_by,expires_at) VALUES ($1,$2,$3,now()+interval '15 minutes')",
    [sessionId, token, owner],
  );
  browser = await chromium.launch({ executablePath: execFileSync("which", ["chromium"], { encoding: "utf8" }).trim() });
  const context = await browser.newContext({ baseURL: origin, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  page.on("response", response => {
    const path = new URL(response.url()).pathname;
    const stage = path === "/api/guest/browser" ? "browser-cookie" :
      path.startsWith("/api/guest/invites/") ? (response.request().method() === "POST" ? "redemption" : "preview") : null;
    if (stage) evidence.stages.push({ stage, status: response.status() });
    if (stage === "browser-cookie") void response.headerValue("set-cookie").then(value => {
      evidence.cookieResponseFlags = {
        httpOnly: /;\s*HttpOnly/i.test(value ?? ""),
        secure: /;\s*Secure/i.test(value ?? ""),
        sameSiteStrict: /;\s*SameSite=Strict/i.test(value ?? ""),
      };
    });
  });
  await page.goto(`/j/${token}`);
  await page.getByLabel("Display name").waitFor();
  evidence.webLocks = await page.evaluate(() => !!navigator.locks);
  await page.getByLabel("Display name").fill("Preview Guest");
  await page.getByRole("button", { name: "Join as guest", exact: true }).click();
  await page.waitForFunction(() => /^\/session\/\d+$/.test(location.pathname) || !!document.querySelector('[data-testid="text-join-error"]'));
  evidence.reachedSession = new URL(page.url()).pathname === `/session/${sessionId}`;
  if (evidence.reachedSession) {
    await page.getByText("Guest: Preview Guest", { exact: true }).waitFor();
    const first = await (await context.request.get("/api/guest/identity")).json();
    await page.reload();
    await page.getByText("Guest: Preview Guest", { exact: true }).waitFor();
    const next = await (await context.request.get("/api/guest/identity")).json();
    evidence.identityPersisted = first.id === next.id && next.sessionId === sessionId && next.displayName === "Preview Guest";
    evidence.sessionContent = await page.getByTestId("text-session-name").textContent() === "Disposable invitation check";
    const cookie = (await context.cookies()).find(cookie => cookie.name === "reel_guest");
    evidence.browserCookieFlags = { httpOnly: !!cookie?.httpOnly, secure: !!cookie?.secure, sameSite: cookie?.sameSite };
    evidence.previewCookieHttpOnlySecure = !!cookie?.httpOnly && !!cookie?.secure;
    // Preview may rewrite SameSite for its iframe. Report the observed attribute
    // separately; do not claim Strict survived the platform proxy.
  } else {
    const message = await page.getByTestId("text-join-error").innerText();
    evidence.safeError = message.includes("Open the invitation in the app.") ? "Open the invitation in the app." : "Other error (content withheld)";
  }
  const counts = (await database.query(
    `SELECT (SELECT count(*)::int FROM session_guests WHERE session_id=$1) AS guests,
      (SELECT count(*)::int FROM session_collaborators WHERE session_id=$1) AS memberships,
      (SELECT used_count FROM session_invite_links WHERE session_id=$1) AS uses`, [sessionId],
  )).rows[0];
  evidence.counts = counts;
} catch {
  evidence.probeFailed = true;
  process.exitCode = 1; // Do not print errors that may contain bearer URLs.
} finally {
  await browser?.close();
  if (sessionId) {
    await database.query("DELETE FROM counting_sessions WHERE id=$1 AND user_id=$2", [sessionId, owner]);
    evidence.cleanup = (await database.query("SELECT id FROM counting_sessions WHERE id=$1", [sessionId])).rowCount === 0;
  }
  await database.end();
  console.log(JSON.stringify(evidence, null, 2));
}
