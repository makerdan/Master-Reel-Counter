import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getNextAutoSection, isAutoNumberedAisle } from "../autoSection";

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
});
