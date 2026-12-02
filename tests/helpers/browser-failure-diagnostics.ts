import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page, Request, Response, TestInfo } from "@playwright/test";
import type { observeUploadAttempts } from "./upload-attempts";

const MAX_EVENTS = 32;
const finiteNumber = (value: number | undefined) =>
  value !== undefined && Number.isFinite(value) ? Math.max(0, Math.min(3_600_000, value)) : null;

async function retain(testInfo: TestInfo, kind: "upload" | "sign-in", data: object) {
  // Filtered reporters omit attachments; this bounded copy survives the next
  // Playwright output cleanup. Never pass raw errors, bodies or URLs here.
  const directory = "generated-artifacts/browser-failure-diagnostics";
  mkdirSync(directory, { recursive: true });
  const body = JSON.stringify({ schemaVersion: 1, kind, ...data }, null, 2);
  writeFileSync(join(directory, `${randomUUID()}.json`), body, { mode: 0o600 });
  await testInfo.attach(`safe-${kind}-failure`, {
    body,
    contentType: "application/json",
  });
}

export async function retainUploadFailure(
  testInfo: TestInfo,
  evidence: ReturnType<typeof observeUploadAttempts>[],
  registrationTimeoutMs: number,
) {
  const summarize = (records: ReturnType<typeof observeUploadAttempts>["records"]) => ({
    total: records.length,
    recent: records.slice(-MAX_EVENTS).map(record => ({
      attempt: finiteNumber(record.attempt),
      startedMs: finiteNumber(record.startedMs),
      respondedMs: finiteNumber(record.respondedMs),
      status: record.status === undefined ? null : Math.max(0, Math.min(599, record.status)),
      transportFailed: record.transportFailed === true,
      pending: record.outcome === "pending",
    })),
  });
  await retain(testInfo, "upload", {
    registrationTimeoutMs,
    clients: evidence.slice(0, 2).map((client, index) => ({
      actor: index === 0 ? "owner" : "editor",
      uploads: summarize(client.records),
      registrations: summarize(client.registrations),
    })),
  });
}

export type SignInStage = "open-settings" | "open-sign-in" | "email" | "password"
  | "verification" | "await-session" | "await-settings" | "check-api";

export function observeSignInFailure(page: Page, testInfo: TestInfo) {
  const started = Date.now();
  let stage: SignInStage = "open-settings";
  const events: Array<{ operation: string; elapsedMs: number | null; status: number | null }> = [];
  let totalEvents = 0;
  const record = (request: Request, status: number | null) => {
    const pathname = new URL(request.url()).pathname;
    if (!pathname.startsWith("/v1/client/sign_ins")) return;
    const operation = pathname.endsWith("/attempt_first_factor") ? "first-factor"
      : pathname.endsWith("/attempt_second_factor") ? "second-factor"
      : pathname.endsWith("/prepare_first_factor") ? "prepare-first-factor"
      : pathname.endsWith("/prepare_second_factor") ? "prepare-second-factor"
      : "sign-in";
    totalEvents++;
    events.push({ operation, status, elapsedMs: finiteNumber(Date.now() - started) });
    if (events.length > MAX_EVENTS) events.shift();
  };
  const onResponse = (response: Response) => record(response.request(), response.status());
  const onFailed = (request: Request) => record(request, null);
  page.on("response", onResponse);
  page.on("requestfailed", onFailed);
  return {
    stage(value: SignInStage) { stage = value; },
    stop() {
      page.off("response", onResponse);
      page.off("requestfailed", onFailed);
    },
    async capture() {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const unavailable = { available: false };
      const state = await Promise.race([
        page.evaluate(() => {
          const clerk = (window as typeof window & {
            Clerk?: { loaded?: boolean; session?: unknown; client?: { signIn?: { status?: unknown } } };
          }).Clerk;
          const status = clerk?.client?.signIn?.status;
          const statuses = [
            "needs_identifier", "needs_first_factor", "needs_second_factor",
            "needs_new_password", "needs_client_trust", "complete",
          ];
          const rendered = (selector: string) =>
            Array.from(document.querySelectorAll(selector)).some(element => element.getClientRects().length > 0);
          const alertCategories = Array.from(document.querySelectorAll(".cl-alertText"))
            .slice(0, 4).map(element => {
              const text = (element.textContent ?? "").slice(0, 1_000).toLowerCase();
              return /too many|rate limit/.test(text) ? "rate-limited"
                : /expired/.test(text) ? "expired"
                : /incorrect|invalid/.test(text) ? "invalid"
                : /verif/.test(text) ? "verification"
                : /network|connection/.test(text) ? "network" : "other";
            });
          return {
            available: true,
            loaded: clerk?.loaded === true,
            hasSession: Boolean(clerk?.session),
            signInStatus: typeof status === "string" && statuses.includes(status) ? status : "unknown",
            signInRendered: rendered(".cl-signIn-root"),
            verificationRendered: rendered('input[autocomplete="one-time-code"]'),
            passwordRendered: rendered('input[type="password"]'),
            alertCategories,
          };
        }).catch(() => unavailable),
        new Promise<typeof unavailable>(resolve => {
          timer = setTimeout(() => resolve(unavailable), 2_000);
        }),
      ]).finally(() => { if (timer) clearTimeout(timer); });
      await retain(testInfo, "sign-in", {
        stage, elapsedMs: finiteNumber(Date.now() - started), totalEvents,
        events: [...events], state,
      });
    },
  };
}
