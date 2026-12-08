import { test, expect, createSessionViaApi, createEntryViaApi } from "./fixtures";
import { dismissWelcome } from "./footage-helpers";

test("collapses Table View sections on first Final Results visit per session without re-collapsing later visits", async ({ page, request }) => {
  test.setTimeout(90_000);

  const session1 = await createSessionViaApi(request, `Final Results Collapse S1 ${Date.now()}`);
  const s1EntryA = await createEntryViaApi(request, session1.id, {
    aisle: "A",
    section: "1",
    reelTag: "S1-A1",
    footage: 250,
  });
  const s1EntryB = await createEntryViaApi(request, session1.id, {
    aisle: "B",
    section: "1",
    reelTag: "S1-B1",
    footage: 300,
  });

  const session2 = await createSessionViaApi(request, `Final Results Collapse S2 ${Date.now()}`);
  const s2EntryA = await createEntryViaApi(request, session2.id, {
    aisle: "A",
    section: "1",
    reelTag: "S2-A1",
    footage: 400,
  });
  const s2EntryB = await createEntryViaApi(request, session2.id, {
    aisle: "B",
    section: "1",
    reelTag: "S2-B1",
    footage: 450,
  });

  // Session 1: expand both sections manually before first Final Results visit
  await page.goto(`/session/${session1.id}`);
  await dismissWelcome(page);

  const s1ToggleA = page.getByTestId("section-toggle-A-1");
  const s1ToggleB = page.getByTestId("section-toggle-B-1");
  await expect(s1ToggleA).toHaveAttribute("aria-expanded", "false");
  await expect(s1ToggleB).toHaveAttribute("aria-expanded", "false");

  await s1ToggleA.click();
  await s1ToggleB.click();
  await expect(s1ToggleA).toHaveAttribute("aria-expanded", "true");
  await expect(s1ToggleB).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId(`button-edit-entry-${s1EntryA.id}`)).toBeVisible();
  await expect(page.getByTestId(`button-edit-entry-${s1EntryB.id}`)).toBeVisible();

  // First Final Results visit collapses all sections
  await page.getByTestId("tab-results-mode").click();
  await expect(s1ToggleA).toHaveAttribute("aria-expanded", "false");
  await expect(s1ToggleB).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByTestId(`button-edit-entry-${s1EntryA.id}`)).not.toBeVisible();
  await expect(page.getByTestId(`button-edit-entry-${s1EntryB.id}`)).not.toBeVisible();

  // Manually expand A-1 on Final Results, leave and return: A-1 must stay expanded
  await s1ToggleA.click();
  await expect(s1ToggleA).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId(`button-edit-entry-${s1EntryA.id}`)).toBeVisible();

  await page.getByTestId("tab-strip-mode").click();
  await page.getByTestId("tab-results-mode").click();
  await expect(s1ToggleA).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId(`button-edit-entry-${s1EntryA.id}`)).toBeVisible();
  await expect(s1ToggleB).toHaveAttribute("aria-expanded", "false");

  // Session 2: tracks its own first Final Results visit independently
  await page.goto(`/session/${session2.id}`);
  await dismissWelcome(page);

  const s2ToggleA = page.getByTestId("section-toggle-A-1");
  const s2ToggleB = page.getByTestId("section-toggle-B-1");
  await s2ToggleA.click();
  await s2ToggleB.click();
  await expect(s2ToggleA).toHaveAttribute("aria-expanded", "true");
  await expect(s2ToggleB).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId(`button-edit-entry-${s2EntryA.id}`)).toBeVisible();
  await expect(page.getByTestId(`button-edit-entry-${s2EntryB.id}`)).toBeVisible();

  await page.getByTestId("tab-results-mode").click();
  await expect(s2ToggleA).toHaveAttribute("aria-expanded", "false");
  await expect(s2ToggleB).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByTestId(`button-edit-entry-${s2EntryA.id}`)).not.toBeVisible();
  await expect(page.getByTestId(`button-edit-entry-${s2EntryB.id}`)).not.toBeVisible();
});

test("collapses filter-expanded Table View sections on first Final Results visit while allowing manual re-expand", async ({ page, request }) => {
  test.setTimeout(90_000);

  const session = await createSessionViaApi(request, `Final Results Filter Collapse ${Date.now()}`);
  const entryA = await createEntryViaApi(request, session.id, {
    aisle: "A",
    section: "1",
    reelTag: "FILT-A1",
    footage: 200,
  });
  const entryB = await createEntryViaApi(request, session.id, {
    aisle: "B",
    section: "1",
    reelTag: "FILT-B1",
    footage: 300,
  });

  await page.goto(`/session/${session.id}`);
  await dismissWelcome(page);

  const toggleA = page.getByTestId("section-toggle-A-1");
  const toggleB = page.getByTestId("section-toggle-B-1");

  // Activate the "No photo" filter chip, which auto-expands matching sections
  await page.getByTestId("chip-no-photo").click();
  await expect(toggleA).toHaveAttribute("aria-expanded", "true");
  await expect(toggleB).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId(`button-edit-entry-${entryA.id}`)).toBeVisible();
  await expect(page.getByTestId(`button-edit-entry-${entryB.id}`)).toBeVisible();

  // First Final Results visit collapses even filter-auto-expanded sections
  await page.getByTestId("tab-results-mode").click();
  await expect(toggleA).toHaveAttribute("aria-expanded", "false");
  await expect(toggleB).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByTestId(`button-edit-entry-${entryA.id}`)).not.toBeVisible();
  await expect(page.getByTestId(`button-edit-entry-${entryB.id}`)).not.toBeVisible();

  // User can manually expand a section afterward, and a second Final Results visit preserves it
  await toggleA.click();
  await expect(toggleA).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId(`button-edit-entry-${entryA.id}`)).toBeVisible();
  await expect(toggleB).toHaveAttribute("aria-expanded", "false");

  await page.getByTestId("tab-strip-mode").click();
  await page.getByTestId("tab-results-mode").click();
  await expect(toggleA).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByTestId(`button-edit-entry-${entryA.id}`)).toBeVisible();
  await expect(toggleB).toHaveAttribute("aria-expanded", "false");
});
