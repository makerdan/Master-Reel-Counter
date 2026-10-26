import type { APIRequestContext, Page } from "@playwright/test";
import { expect, uploadTestPhoto } from "./fixtures";
import { randomUUID } from "node:crypto";

export async function createLinkedFootageEntry(request: APIRequestContext, sessionId: number, total: number | null = 100) {
  const photo = await uploadTestPhoto(request, sessionId);
  const response = await request.post(`/api/sessions/${sessionId}/entries`, {
    headers: { "Idempotency-Key": randomUUID() },
    data: { aisle: "A", section: "1",
    reelTag: "FOOTAGE-CHECK", footage: total, reelCount: 2, photoId: photo.id,
    pinCommit: {
      photoId: photo.id, draftClientId: `footage-${photo.id}`, xPercent: 50, yPercent: 50,
      label: "1", reelCount: 2, wireDetails: "FOOTAGE-CHECK",
      footage: total == null ? null : total / 2,
    },
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json() as Promise<{ id: number }>;
}

export async function readFootagePair(request: APIRequestContext, sessionId: number, entryId: number) {
  const entries = await request.get(`/api/sessions/${sessionId}/entries`);
  expect(entries.ok()).toBe(true);
  const entry = (await entries.json()).find((e: { id: number }) => e.id === entryId);
  const pin = await request.get(`/api/entries/${entryId}/pin`);
  expect(pin.ok()).toBe(true);
  return { entry, pin: await pin.json() };
}

export async function dismissWelcome(page: Page) {
  // Wait for the page's data before deciding whether onboarding is present.
  await expect(page.getByTestId("button-export")).toBeVisible();
  const welcome = page.getByRole("dialog", { name: "Welcome to Master Reel Counter" });
  if (await welcome.isVisible()) await welcome.getByRole("button", { name: "Not now" }).click();
}

export async function openFootageEdit(page: Page, sessionId: number, entryId: number) {
  await page.goto(`/session/${sessionId}`);
  await dismissWelcome(page);
  await page.getByRole("button", { name: "Aisle A - Section 1, 1 entry, collapsed", exact: true }).click();
  await page.getByTestId(`button-edit-entry-${entryId}`).click();
  return page.getByRole("dialog", { name: `Edit Entry #${entryId}`, exact: true });
}
