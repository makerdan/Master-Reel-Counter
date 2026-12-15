import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatPhotoStripSectionLabel } from "../photoStripSectionLabel";

describe("formatPhotoStripSectionLabel", () => {
  it("formats zero-padded numeric aisles with a section", () => {
    assert.equal(formatPhotoStripSectionLabel("04", "001"), "Aisle 04 | Section 001");
  });

  it("formats alphanumeric and named aisles with a section", () => {
    assert.equal(formatPhotoStripSectionLabel("A1", "002"), "Aisle A1 | Section 002");
    assert.equal(formatPhotoStripSectionLabel("Receiving", "10"), "Aisle Receiving | Section 10");
  });

  it("formats an aisle with no section set", () => {
    assert.equal(formatPhotoStripSectionLabel("04", ""), "Aisle 04 | No Section Set");
    assert.equal(formatPhotoStripSectionLabel("Receiving", null), "Aisle Receiving | No Section Set");
    assert.equal(formatPhotoStripSectionLabel("A1", "   "), "Aisle A1 | No Section Set");
  });

  it("omits the aisle prefix when no aisle is set", () => {
    assert.equal(formatPhotoStripSectionLabel("", "001"), "Section 001");
    assert.equal(formatPhotoStripSectionLabel(null, "002"), "Section 002");
    assert.equal(formatPhotoStripSectionLabel("   ", "003"), "Section 003");
    assert.equal(formatPhotoStripSectionLabel("", ""), "No Section Set");
    assert.equal(formatPhotoStripSectionLabel(undefined, undefined), "No Section Set");
  });

  it("trims surrounding whitespace on aisle and section values", () => {
    assert.equal(formatPhotoStripSectionLabel(" 04 ", " 001 "), "Aisle 04 | Section 001");
  });
});
