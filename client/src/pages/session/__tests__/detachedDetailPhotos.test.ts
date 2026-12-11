import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Photo } from "@shared/schema";
import { buildDetachedDetailPhotoSummaries } from "../detachedDetailPhotos";

function photo(id: number, parentPhotoId: number | null, aisle: string | null, section: string | null): Photo {
  return {
    id,
    parentPhotoId,
    aisle,
    section,
    isDetailShot: parentPhotoId !== null,
  } as Photo;
}

describe("detached detail photo summaries", () => {
  it("warns about one linked detail photo and names its aisle and section", () => {
    const summaries = buildDetachedDetailPhotoSummaries([
      photo(2, 1, "4", "12"),
    ]);
    const summary = summaries.get(1);

    assert.ok(summary);
    assert.equal(summary.count, 1);
    assert.match(summary.warning, /1 linked detail photo/);
    assert.match(summary.warning, /will not be deleted/);
    assert.match(summary.warning, /detached as a standalone photo/);
    assert.match(summary.warning, /Aisle 4, Section 12/);
    assert.match(summary.movedNotice, /1 linked detail photo was detached/);
    assert.match(summary.movedNotice, /Aisle 4, Section 12/);
  });

  it("lists multiple destinations, including unassigned detail photos", () => {
    const summaries = buildDetachedDetailPhotoSummaries([
      photo(2, 1, "4", "12"),
      photo(3, 1, "4", "13"),
      photo(4, 1, null, null),
    ]);
    const summary = summaries.get(1);

    assert.ok(summary);
    assert.equal(summary.count, 3);
    for (const message of [summary.warning, summary.movedNotice]) {
      assert.match(message, /3 linked detail photos/);
      assert.match(message, /Aisle 4, Section 12/);
      assert.match(message, /Aisle 4, Section 13/);
      assert.match(message, /Unassigned/);
    }
  });

  it("does not create a warning or moved notice when no linked details exist", () => {
    const summaries = buildDetachedDetailPhotoSummaries([
      photo(1, null, "4", "12"),
      photo(2, 99, "4", "13"),
    ]);

    assert.equal(summaries.has(1), false);
  });
});
