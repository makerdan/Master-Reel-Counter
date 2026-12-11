import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getNextAutoSection,
  getQuickEntryDefaultSection,
  isAutoNumberedAisle,
  reserveAutoSectionRange,
  shouldUpdateQuickEntrySection,
} from "../autoSection";

describe("auto section numbering", () => {
  it("recognizes Receiving and Damages without case or surrounding whitespace", () => {
    assert.equal(isAutoNumberedAisle("Receiving"), true);
    assert.equal(isAutoNumberedAisle(" DAMAGES "), true);
    assert.equal(isAutoNumberedAisle("Damages Area"), false);
    assert.equal(isAutoNumberedAisle(""), false);
    assert.equal(isAutoNumberedAisle(undefined), false);
  });

  it("starts at 001 and advances by the configured step", () => {
    assert.equal(getNextAutoSection("Damages", []), "001");
    assert.equal(getNextAutoSection("DAMAGES", [{ aisle: "damages", section: "004" }], 3), "007");
  });

  it("uses the highest matching section across photos, entries, and queued uploads", () => {
    const existingPhotos = [{ aisle: "Damages", section: "006" }];
    const existingEntries = [{ aisle: " damages ", section: "011" }];
    const queuedUploads = [{ aisle: "DAMAGES", section: "009" }];

    assert.equal(
      getNextAutoSection("Damages", [...existingPhotos, ...existingEntries, ...queuedUploads]),
      "012",
    );
  });

  it("suggests the next Damages section for Quick Entry regardless of case", () => {
    const nextSection = (aisle: string) => getNextAutoSection(aisle, [
      { aisle: "Damages", section: "004" },
      { aisle: "damages", section: "008" },
    ]);

    assert.equal(getQuickEntryDefaultSection("dAmAgEs", "002", nextSection), "009");
  });

  it("keeps manually entered Quick Entry sections when defaults refresh", () => {
    assert.equal(shouldUpdateQuickEntrySection("023", "009"), false);
    assert.equal(shouldUpdateQuickEntrySection("009", "009", true), false);
    assert.equal(shouldUpdateQuickEntrySection("009", "009"), true);
    assert.equal(shouldUpdateQuickEntrySection("", "009"), true);
  });

  it("advances after each saved Quick Entry and preserves Receiving defaults", () => {
    const existingRecords = [
      { aisle: "Damages", section: "004" },
      { aisle: "Damages", section: "007" },
    ];
    const nextDamagesSection = (aisle: string, additional: typeof existingRecords = []) =>
      getNextAutoSection(aisle, [...existingRecords, ...additional]);
    const firstSuggestion = getQuickEntryDefaultSection("Damages", "", nextDamagesSection);
    const secondSuggestion = getQuickEntryDefaultSection(
      "Damages",
      "",
      aisle => nextDamagesSection(aisle, [{ aisle: "Damages", section: firstSuggestion }]),
    );

    assert.equal(firstSuggestion, "008");
    assert.equal(secondSuggestion, "009");
    assert.equal(getQuickEntryDefaultSection(
      "Receiving",
      "015",
      aisle => getNextAutoSection(aisle, [{ aisle: "Receiving", section: "003" }]),
    ), "015");
    assert.equal(getQuickEntryDefaultSection(
      "Receiving",
      "",
      aisle => getNextAutoSection(aisle, [{ aisle: "Receiving", section: "003" }]),
    ), "004");
  });

  it("advances offline Photo Mode Damages Quick Entries before entries refresh and preserves manual sections", () => {
    const photos = [{ aisle: "DAMAGES", section: "006" }];
    const sessionEntries = [{ aisle: "Damages", section: "011" }];
    const queuedPhotos = [{ aisle: " damages ", section: "009" }];
    const sessionEntriesBeforeOfflineSaves = [...sessionEntries];
    const queuedQuickEntries: Array<{ aisle: string; section: string }> = [];
    const nextSection = (aisle: string) => getNextAutoSection(aisle, [
      ...photos,
      ...sessionEntries,
      ...queuedPhotos,
      ...queuedQuickEntries,
    ]);

    const firstDefault = getQuickEntryDefaultSection("dAmAgEs", "003", nextSection);
    assert.equal(firstDefault, "012");

    // An offline save is in the local queued records, while the session query is still stale.
    queuedQuickEntries.push({ aisle: "Damages", section: firstDefault });
    const secondDefault = getQuickEntryDefaultSection("Damages", "", nextSection);
    assert.equal(secondDefault, "013");

    queuedQuickEntries.push({ aisle: "Damages", section: secondDefault });
    const refreshedDefault = getQuickEntryDefaultSection("Damages", "", nextSection);
    assert.equal(refreshedDefault, "014");
    assert.deepEqual(sessionEntries, sessionEntriesBeforeOfflineSaves);

    const manualSection = "023";
    const sectionAfterDefaultRefresh = shouldUpdateQuickEntrySection(
      manualSection,
      refreshedDefault,
      true,
    )
      ? refreshedDefault
      : manualSection;
    assert.equal(sectionAfterDefaultRefresh, manualSection);
  });

  it("does not include sections from another aisle", () => {
    assert.equal(
      getNextAutoSection("Damages", [
        { aisle: "Receiving", section: "037" },
        { aisle: "Damages Area", section: "052" },
      ]),
      "001",
    );
    assert.equal(getNextAutoSection("Receiving", [{ aisle: "receiving", section: "008" }]), "009");
  });

  it("reserves disjoint ranges for overlapping transactions in Receiving and Damages", async () => {
    for (const aisle of ["Receiving", "Damages"]) {
      let storedNextSection: number | undefined;
      let transactionTail = Promise.resolve();
      const reserve = (minimumNextSection: number, count: number) => {
        const pending = transactionTail.then(() => {
          const range = reserveAutoSectionRange(storedNextSection, minimumNextSection, count);
          storedNextSection = range.nextSection;
          return range.sections;
        });
        transactionTail = pending.then(() => undefined);
        return pending;
      };

      const [firstBatch, secondBatch] = await Promise.all([
        reserve(1, 2),
        reserve(1, 2),
      ]);

      assert.deepEqual(firstBatch, ["001", "002"], `${aisle} first overlapping batch`);
      assert.deepEqual(secondBatch, ["003", "004"], `${aisle} second overlapping batch`);
      assert.equal(new Set([...firstBatch, ...secondBatch]).size, 4, `${aisle} reservations are unique`);
    }
  });

  it("starts ranges above both persisted counters and current server records", () => {
    assert.deepEqual(reserveAutoSectionRange(8, 6, 2, 3), {
      sections: ["008", "011"],
      nextSection: 14,
    });
  });
});
