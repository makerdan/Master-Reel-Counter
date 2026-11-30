import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserContext, Request, Response, TestInfo } from "@playwright/test";

/** Test-only, identity-safe evidence. Never retain bodies, URLs, cookies or object grants. */
export function observeUploadAttempts(context: BrowserContext, actor: string, testInfo: TestInfo) {
  const started = Date.now();
  const records: Array<{
    attempt: number;
    startedMs: number;
    respondedMs?: number;
    status?: number;
    retryAfter?: string | null;
    fileSha256?: string;
    fileBytes?: number;
    transportFailed?: boolean;
    outcome: "pending" | "successful" | "rejected" | "failed";
  }> = [];
  const registrations: typeof records = [];
  const requests = new Map<Request, (typeof records)[number]>();
  const onRequest = (request: Request) => {
    if (request.method() !== "POST") return;
    const pathname = new URL(request.url()).pathname;
    const attempts = pathname === "/api/uploads/direct" ? records
      : /^\/api\/sessions\/\d+\/photos$/.test(pathname) ? registrations : undefined;
    if (!attempts) return;
    const record: (typeof records)[number] = {
      attempt: attempts.length + 1, startedMs: Date.now() - started, outcome: "pending",
    };
    if (attempts === records) {
      const body = request.postDataBuffer();
      const boundary = request.headers()["content-type"]?.match(/boundary=(?:"([^"]+)"|([^;]+))/);
      if (body && boundary) {
        const headerEnd = body.indexOf("\r\n\r\n");
        const fileEnd = body.indexOf(`\r\n--${boundary[1] ?? boundary[2]}`, headerEnd + 4);
        if (headerEnd >= 0 && fileEnd > headerEnd + 4 &&
          body.subarray(0, headerEnd).toString().includes('name="file"')) {
          const file = body.subarray(headerEnd + 4, fileEnd);
          record.fileSha256 = createHash("sha256").update(file).digest("hex");
          record.fileBytes = file.length;
        }
      }
    }
    requests.set(request, record);
    attempts.push(record);
  };
  const onResponse = (response: Response) => {
    const record = requests.get(response.request());
    if (!record) return;
    record.respondedMs = Date.now() - started;
    record.status = response.status();
    record.retryAfter = response.headers()["retry-after"] ?? null;
    record.outcome = response.ok() ? "successful" : "rejected";
  };
  const onFailed = (request: Request) => {
    const record = requests.get(request);
    if (record) {
      record.transportFailed = true;
      // A later body/transport failure cannot erase an observed rejection.
      // Conversely, failed transport after 2xx is not proof of upload success.
      record.outcome = record.status !== undefined && record.status >= 400 ? "rejected" : "failed";
    }
  };
  context.on("request", onRequest);
  context.on("response", onResponse);
  context.on("requestfailed", onFailed);
  return {
    records,
    registrations,
    finish() {
      context.off("request", onRequest);
      context.off("response", onResponse);
      context.off("requestfailed", onFailed);
      // The isolated reporter drops attachments AND test stdout. Keep bounded,
      // test-owned evidence outside Playwright's next-run output cleanup.
      const directory = "generated-artifacts/photo-upload-attempts";
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, `${randomUUID()}.json`), JSON.stringify({
        case: testInfo.title, project: testInfo.project.name, actor, records, registrations,
      }, null, 2));
    },
  };
}
