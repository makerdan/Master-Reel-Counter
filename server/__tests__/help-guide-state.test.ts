import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { UserSettings } from "@shared/schema";
import {
  createHelpGuideStateGetHandler,
  createHelpGuideStatePatchHandler,
  parseHelpGuideStateUpdate,
} from "../routes/account-settings";
import { accountCapabilityMiddleware } from "../routes/context";
import { guestOperationSession } from "../guest-sessions";

function createMemorySettingsStore() {
  const rows = new Map<string, UserSettings>();
  return {
    rows,
    async getUserSettings(userId: string): Promise<UserSettings | undefined> {
      return rows.get(userId);
    },
    async upsertUserSettings(userId: string, data: Partial<UserSettings>): Promise<UserSettings> {
      const existing = rows.get(userId);
      const next: UserSettings = {
        id: existing?.id ?? rows.size + 1,
        userId,
        encodingEnabled: existing?.encodingEnabled ?? false,
        encryptionKey: existing?.encryptionKey ?? null,
        encryptionSalt: existing?.encryptionSalt ?? null,
        defaultExportFormat: existing?.defaultExportFormat ?? "pdf",
        companyName: existing?.companyName ?? null,
        companyLogoKey: existing?.companyLogoKey ?? null,
        exportFooterText: existing?.exportFooterText ?? null,
        photoQuality: existing?.photoQuality ?? 95,
        useReceivingQuality: existing?.useReceivingQuality ?? true,
        receivingPhotoQuality: existing?.receivingPhotoQuality ?? 40,
        useOnFloorQuality: existing?.useOnFloorQuality ?? true,
        onFloorPhotoQuality: existing?.onFloorPhotoQuality ?? 40,
        defaultAislePrefix: existing?.defaultAislePrefix ?? null,
        sectionAdvanceStep: existing?.sectionAdvanceStep ?? 1,
        defaultUnit: existing?.defaultUnit ?? "feet",
        defaultTheme: existing?.defaultTheme ?? "system",
        thumbnailSize: existing?.thumbnailSize ?? "medium",
        largerTouchTargets: existing?.largerTouchTargets ?? false,
        textSize: existing?.textSize ?? "default",
        timezone: existing?.timezone ?? "America/Chicago",
        customVendorCodes: existing?.customVendorCodes ?? [],
        helpGuideVersion: existing?.helpGuideVersion ?? 0,
        helpGuideCompletedAt: existing?.helpGuideCompletedAt ?? null,
        updatedAt: new Date(),
        ...data,
      };
      rows.set(userId, next);
      return next;
    },
  };
}

async function invokeHandler(
  handler: ReturnType<typeof createHelpGuideStateGetHandler>,
  reqOverrides: Record<string, unknown>,
) {
  let statusCode = 200;
  let body: unknown;
  const res = {
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      body = payload;
      return this;
    },
  };
  await handler(reqOverrides as any, res as any, () => {
    throw new Error("unexpected next()");
  });
  return { statusCode, body };
}

test("parseHelpGuideStateUpdate validates version and ISO timestamps and stamps completion server-side", () => {
  const fixedNow = new Date("2026-12-13T15:30:00.000Z");

  const dismissed = parseHelpGuideStateUpdate({ helpGuideVersion: 1 }, () => fixedNow);
  assert.equal(dismissed.ok, true);
  if (dismissed.ok) {
    assert.equal(dismissed.updates.helpGuideVersion, 1);
    assert.ok(dismissed.updates.helpGuideCompletedAt instanceof Date);
    assert.equal(dismissed.updates.helpGuideCompletedAt.toISOString(), fixedNow.toISOString());
  }

  const reset = parseHelpGuideStateUpdate({ helpGuideVersion: 0 }, () => fixedNow);
  assert.equal(reset.ok, true);
  if (reset.ok) {
    assert.equal(reset.updates.helpGuideVersion, 0);
    assert.equal(reset.updates.helpGuideCompletedAt, null);
  }

  const explicitIso = parseHelpGuideStateUpdate({
    helpGuideVersion: 2,
    helpGuideCompletedAt: "2026-12-13T10:00:00.000Z",
  });
  assert.equal(explicitIso.ok, true);
  if (explicitIso.ok) {
    assert.equal(explicitIso.updates.helpGuideVersion, 2);
    assert.ok(explicitIso.updates.helpGuideCompletedAt instanceof Date);
    assert.equal(explicitIso.updates.helpGuideCompletedAt.toISOString(), "2026-12-13T10:00:00.000Z");
  }

  const explicitOffsetIso = parseHelpGuideStateUpdate({
    helpGuideCompletedAt: "2026-12-13T12:00:00+02:00",
  });
  assert.equal(explicitOffsetIso.ok, true);
  if (explicitOffsetIso.ok) {
    assert.ok(explicitOffsetIso.updates.helpGuideCompletedAt instanceof Date);
    assert.equal(explicitOffsetIso.updates.helpGuideCompletedAt.toISOString(), "2026-12-13T10:00:00.000Z");
  }

  const explicitNull = parseHelpGuideStateUpdate({
    helpGuideVersion: 1,
    helpGuideCompletedAt: null,
  });
  assert.equal(explicitNull.ok, true);
  if (explicitNull.ok) {
    assert.equal(explicitNull.updates.helpGuideVersion, 1);
    assert.equal(explicitNull.updates.helpGuideCompletedAt, null);
  }
});

test("parseHelpGuideStateUpdate rejects malformed versions and timestamps", () => {
  for (const invalidVersion of [-1, 1.5, "1", true, null, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648]) {
    const result = parseHelpGuideStateUpdate({ helpGuideVersion: invalidVersion });
    assert.equal(result.ok, false, `expected version ${String(invalidVersion)} to fail`);
  }

  for (const invalidTimestamp of [
    "",
    "not-a-date",
    "2026-12-13",
    "2026-02-31T00:00:00Z",
    1700000000000,
    true,
    {},
    [],
  ]) {
    const result = parseHelpGuideStateUpdate({ helpGuideCompletedAt: invalidTimestamp });
    assert.equal(result.ok, false, `expected timestamp ${String(invalidTimestamp)} to fail`);
  }
});

test("GET and PATCH /api/help-guide-state persist per account and isolate cross-account writes", async () => {
  const store = createMemorySettingsStore();
  const fixedNow = new Date("2026-12-13T18:00:00.000Z");
  const getHandler = createHelpGuideStateGetHandler(store);
  const patchHandler = createHelpGuideStatePatchHandler({ ...store, now: () => fixedNow });

  const initialA = await invokeHandler(getHandler, { user: { claims: { sub: "user-a" } } });
  assert.equal(initialA.statusCode, 200);
  assert.deepEqual(initialA.body, { helpGuideVersion: 0, helpGuideCompletedAt: null });

  const dismissA = await invokeHandler(patchHandler, {
    user: { claims: { sub: "user-a" } },
    body: { helpGuideVersion: 1, userId: "user-b" },
  });
  assert.equal(dismissA.statusCode, 200);
  assert.deepEqual(dismissA.body, { helpGuideVersion: 1, helpGuideCompletedAt: fixedNow });

  const afterA = await invokeHandler(getHandler, { user: { claims: { sub: "user-a" } } });
  assert.equal(afterA.statusCode, 200);
  assert.deepEqual(afterA.body, { helpGuideVersion: 1, helpGuideCompletedAt: fixedNow });

  const afterB = await invokeHandler(getHandler, { user: { claims: { sub: "user-b" } } });
  assert.equal(afterB.statusCode, 200);
  assert.deepEqual(afterB.body, { helpGuideVersion: 0, helpGuideCompletedAt: null });

  const resetA = await invokeHandler(patchHandler, {
    user: { claims: { sub: "user-a" } },
    body: { helpGuideVersion: 0, helpGuideCompletedAt: null },
  });
  assert.equal(resetA.statusCode, 200);
  assert.deepEqual(resetA.body, { helpGuideVersion: 0, helpGuideCompletedAt: null });

  const emptyPatch = await invokeHandler(patchHandler, {
    user: { claims: { sub: "user-a" } },
    body: {},
  });
  assert.equal(emptyPatch.statusCode, 400);

  const invalidPatch = await invokeHandler(patchHandler, {
    user: { claims: { sub: "user-a" } },
    body: { helpGuideVersion: -2 },
  });
  assert.equal(invalidPatch.statusCode, 400);
});

test("restricted approved accounts can access /api/help-guide-state without account_settings capability", async () => {
  for (const method of ["GET", "PATCH"]) {
    let nextCalled = false;
    await accountCapabilityMiddleware(
      {
        method,
        originalUrl: "/api/help-guide-state",
        user: { claims: { sub: "restricted-user" } },
      } as any,
      {
        status() {
          throw new Error("should not deny /api/help-guide-state for capability checks");
        },
        json() {
          throw new Error("should not send error response");
        },
      } as any,
      () => {
        nextCalled = true;
      },
    );
    assert.equal(nextCalled, true, `${method} /api/help-guide-state must not require account_settings`);
  }
});

test("guest requests are denied by both guestOperationSession and help-guide handlers", async () => {
  assert.equal(
    await guestOperationSession({ method: "GET", originalUrl: "/api/help-guide-state" } as any),
    undefined,
  );
  assert.equal(
    await guestOperationSession({ method: "PATCH", originalUrl: "/api/help-guide-state" } as any),
    undefined,
  );

  const store = createMemorySettingsStore();
  const getRes = await invokeHandler(createHelpGuideStateGetHandler(store), {
    guest: { id: "guest_1", sessionId: 10 },
    user: { claims: { sub: "guest_1" } },
  });
  assert.equal(getRes.statusCode, 403);

  const patchRes = await invokeHandler(createHelpGuideStatePatchHandler(store), {
    guest: { id: "guest_1", sessionId: 10 },
    user: { claims: { sub: "guest_1" } },
    body: { helpGuideVersion: 1 },
  });
  assert.equal(patchRes.statusCode, 403);
  assert.equal(store.rows.size, 0);
});

test("/api/help-guide-state stays behind global isAuthenticated + isApproved middleware and PATCH /api/settings validates help guide fields", () => {
  const middlewareSource = readFileSync(new URL("../routes/middleware.ts", import.meta.url), "utf8");
  assert.doesNotMatch(middlewareSource, /\/api\/help-guide-state/);

  const settingsSource = readFileSync(new URL("../routes/account-settings.ts", import.meta.url), "utf8");
  assert.match(settingsSource, /app\.get\("\/api\/help-guide-state", isAuthenticated, createHelpGuideStateGetHandler\(\)\)/);
  assert.match(settingsSource, /app\.patch\("\/api\/help-guide-state", isAuthenticated, createHelpGuideStatePatchHandler\(\)\)/);
  assert.match(settingsSource, /const parsedHelpGuide = parseHelpGuideStateUpdate\(settingsBody\)/);
});
