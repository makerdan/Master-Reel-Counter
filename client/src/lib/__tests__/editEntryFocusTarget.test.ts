import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  UNREADABLE_SENTINEL,
  getEditEntryInitialFocusField,
  type EditEntryFocusInput,
} from "../editEntryFocusTarget";

const completeEntry: EditEntryFocusInput = {
  aisle: "A",
  section: "1",
  reelTag: "THHN12BK",
  manufacturer: "COP",
  reelCount: 1,
  footage: 500,
  notes: "",
};

describe("getEditEntryInitialFocusField", () => {
  it("prioritizes missing core fields in top-to-bottom form order", () => {
    assert.equal(
      getEditEntryInitialFocusField({ ...completeEntry, aisle: "", section: "", reelTag: "" }),
      "aisle",
    );
    assert.equal(
      getEditEntryInitialFocusField({ ...completeEntry, aisle: "   " }),
      "aisle",
    );
    assert.equal(
      getEditEntryInitialFocusField({ ...completeEntry, section: "", reelTag: "" }),
      "section",
    );
    assert.equal(
      getEditEntryInitialFocusField({ ...completeEntry, reelTag: "", manufacturer: "", footage: null }),
      "reelTag",
    );
    assert.equal(
      getEditEntryInitialFocusField({ ...completeEntry, reelTag: null }),
      "reelTag",
    );
    assert.equal(
      getEditEntryInitialFocusField({ ...completeEntry, manufacturer: "", footage: null }),
      "manufacturer",
    );
    assert.equal(
      getEditEntryInitialFocusField({ ...completeEntry, manufacturer: "   " }),
      "manufacturer",
    );
    assert.equal(
      getEditEntryInitialFocusField({ ...completeEntry, reelCount: null, footage: null }),
      "reelCount",
    );
    assert.equal(
      getEditEntryInitialFocusField({ ...completeEntry, reelCount: 0 }),
      "reelCount",
    );
    assert.equal(
      getEditEntryInitialFocusField({ ...completeEntry, footage: null }),
      "footage",
    );
    assert.equal(
      getEditEntryInitialFocusField({ ...completeEntry, footage: undefined }),
      "footage",
    );
  });

  it("skips Section when Aisle is Receiving", () => {
    assert.equal(
      getEditEntryInitialFocusField({
        ...completeEntry,
        aisle: "Receiving",
        section: "",
        reelTag: "",
      }),
      "reelTag",
    );
    assert.equal(
      getEditEntryInitialFocusField({
        ...completeEntry,
        aisle: "  receiving  ",
        section: "",
      }),
      "aisle",
    );
  });

  it("treats 0 footage as populated rather than missing", () => {
    assert.equal(
      getEditEntryInitialFocusField({ ...completeEntry, footage: 0 }),
      "aisle",
    );
    assert.equal(
      getEditEntryInitialFocusField({
        ...completeEntry,
        footage: 0,
        notes: UNREADABLE_SENTINEL,
      }),
      "notes",
    );
  });

  it("treats unreadable-data sentinels as missing, including Notes", () => {
    assert.equal(
      getEditEntryInitialFocusField({ ...completeEntry, reelTag: UNREADABLE_SENTINEL }),
      "reelTag",
    );
    assert.equal(
      getEditEntryInitialFocusField({ ...completeEntry, manufacturer: UNREADABLE_SENTINEL }),
      "manufacturer",
    );
    assert.equal(
      getEditEntryInitialFocusField({ ...completeEntry, notes: UNREADABLE_SENTINEL }),
      "notes",
    );
    assert.equal(
      getEditEntryInitialFocusField({
        ...completeEntry,
        reelTag: UNREADABLE_SENTINEL,
        notes: UNREADABLE_SENTINEL,
      }),
      "reelTag",
    );
  });

  it("falls back to Aisle when all core fields are filled and Notes is ordinary or empty", () => {
    assert.equal(getEditEntryInitialFocusField(completeEntry), "aisle");
    assert.equal(getEditEntryInitialFocusField({ ...completeEntry, notes: null }), "aisle");
    assert.equal(getEditEntryInitialFocusField({ ...completeEntry, notes: "Checked on rack" }), "aisle");
  });
});
