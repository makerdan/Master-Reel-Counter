import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computeUploadWaitMs,
  parseRetryAfterMs,
  UPLOAD_RETRY_AFTER_JITTER_MS,
  UPLOAD_RETRY_AFTER_MAX_MS,
  UPLOAD_WAIT_BASE_MS,
  UPLOAD_WAIT_MAX_MS,
} from "../uploadBackoff";

const NOW = Date.UTC(2026, 10, 29, 12, 0, 0);
// Math.random's interval is [0, 1), not [0, 1].
const RANDOM_HIGH = 1 - Number.EPSILON;
const randomSamples = [0, 0.001, 0.25, 0.5, 0.999, RANDOM_HIGH];
const httpDate = (offsetMs: number) => new Date(NOW + offsetMs).toUTCString();

describe("upload wait timing policy", () => {
  it("pins the current timing constants in milliseconds", () => {
    assert.equal(UPLOAD_WAIT_BASE_MS, 1_000);
    assert.equal(UPLOAD_WAIT_MAX_MS, 30_000);
    assert.equal(UPLOAD_RETRY_AFTER_MAX_MS, 300_000);
    assert.equal(UPLOAD_RETRY_AFTER_JITTER_MS, 1_000);
  });

  it("converts trimmed numeric seconds, including zero and leading zeroes", () => {
    for (const [header, expected] of [
      ["0", 0], ["1", 1_000], ["27", 27_000], [" \t42 \t", 42_000],
      ["0002", 2_000],
    ] as const) {
      assert.equal(parseRetryAfterMs(header, NOW), expected, header);
    }
  });

  it("uses the supplied clock for future, current and past HTTP dates", () => {
    assert.equal(parseRetryAfterMs(httpDate(42_000), NOW), 42_000);
    assert.equal(parseRetryAfterMs(` \t${httpDate(42_000)} \t`, NOW), 42_000);
    assert.equal(parseRetryAfterMs(httpDate(42_000), NOW + 250), 41_750);
    assert.equal(parseRetryAfterMs(httpDate(0), NOW), 0);
    assert.equal(parseRetryAfterMs(httpDate(-1_000), NOW), 0);
  });

  it("caps numeric and date waits just below, at and above five minutes", () => {
    for (const [header, expected] of [
      ["299", 299_000], ["300", 300_000], ["301", 300_000],
      ["999999999999999999999999", 300_000],
      ["9".repeat(400), 300_000],
      [httpDate(299_000), 299_000],
      [httpDate(300_000), 300_000],
      [httpDate(301_000), 300_000],
      [httpDate(86_400_000), 300_000],
    ] as const) {
      assert.equal(parseRetryAfterMs(header, NOW), expected, header);
    }
  });

  it("returns undefined and selects fallback for absent or unparseable headers", () => {
    // Avoid ambiguous strings that Date.parse deliberately accepts as dates.
    for (const header of [null, "", " \t ", "not-a-date", "NaN", "Infinity",
      "12 seconds", "Wed, 99 Foo 2026 25:61:61 GMT"]) {
      assert.equal(parseRetryAfterMs(header, NOW), undefined, String(header));
      assert.equal(computeUploadWaitMs(header, 2, () => 0, NOW), 2_000);
      assert.equal(computeUploadWaitMs(header, 2, () => RANDOM_HIGH, NOW), 3_999);
    }
  });

  it("adds floored nonnegative jitter without shortening advertised waits", () => {
    for (const [header, advertised] of [
      ["0", 0], ["2", 2_000], [httpDate(2_000), 2_000],
      [httpDate(-1_000), 0], ["300", 300_000], ["301", 300_000],
      [httpDate(301_000), 300_000],
    ] as const) {
      for (const previousWaits of [0, 5, 100]) {
        for (const random of randomSamples) {
          const actual = computeUploadWaitMs(header, previousWaits, () => random, NOW);
          assert.equal(actual, advertised + Math.floor(random * 1_000));
          assert.ok(Number.isInteger(actual));
          assert.ok(actual >= advertised && actual < advertised + 1_000);
        }
      }
    }
    // The cap applies before jitter: total waits can reach 300,999ms.
    assert.equal(computeUploadWaitMs("300", 0, () => RANDOM_HIGH, NOW), 300_999);
    assert.equal(computeUploadWaitMs("2", 0, () => 0.5009, NOW), 2_500);
  });

  it("preserves zero-wait policy for zero headers and elapsed dates at zero jitter", () => {
    for (const header of ["0", httpDate(0), httpDate(-60_000)]) {
      assert.equal(computeUploadWaitMs(header, 10, () => 0, NOW), 0);
      assert.equal(computeUploadWaitMs(header, 10, () => RANDOM_HIGH, NOW), 999);
    }
  });

  it("uses half-open jitter bounds for every exponential step and the 30s cap", () => {
    for (const [previousWaits, step] of [
      [-10, 1_000], [-1, 1_000], [0, 1_000], [1, 2_000],
      [2, 4_000], [3, 8_000], [4, 16_000], [5, 30_000],
      [6, 30_000], [9, 30_000], [10, 30_000], [11, 30_000],
      [1_000_000, 30_000],
    ] as const) {
      for (const header of [null, "invalid-header"]) {
        assert.equal(computeUploadWaitMs(header, previousWaits, () => 0, NOW), step / 2);
        assert.equal(
          computeUploadWaitMs(header, previousWaits, () => RANDOM_HIGH, NOW),
          step - 1,
        );
        for (const random of randomSamples) {
          const actual = computeUploadWaitMs(header, previousWaits, () => random, NOW);
          assert.equal(actual, Math.floor(step / 2 + random * (step / 2)));
          assert.ok(Number.isInteger(actual));
          assert.ok(actual >= step / 2 && actual < step);
          assert.ok(actual > 0);
        }
      }
    }
  });
});
