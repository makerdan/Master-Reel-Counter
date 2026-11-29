import { expect, type Locator } from "@playwright/test";
import sharp from "sharp";

// Native inputs have no DOM Range for their internal text editor. Check both
// loaded-font geometry and actual painted ink; scrollLeft alone misses clipping.
export async function mobileInputMetrics(input: Locator) {
  return input.evaluate(async element => {
    await document.fonts.ready;
    const field = element as HTMLInputElement;
    const style = getComputedStyle(field);
    const box = field.getBoundingClientRect();
    const context = document.createElement("canvas").getContext("2d")!;
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    context.letterSpacing = style.letterSpacing;
    const text = context.measureText(field.value);
    return {
      value: field.value,
      fontSize: style.fontSize,
      fontWeight: style.fontWeight,
      height: box.height,
      usableWidth: box.width - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth) -
        parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      advance: text.width,
      inkWidth: text.actualBoundingBoxLeft + text.actualBoundingBoxRight,
      scrollLeft: field.scrollLeft,
      scrollWidth: field.scrollWidth,
      clientWidth: field.clientWidth,
    };
  });
}

export function assertMobileInputFit(metrics: Awaited<ReturnType<typeof mobileInputMetrics>>, value: string) {
  expect(metrics.value).toBe(value);
  expect(metrics.fontSize).toBe("55px");
  expect(metrics.fontWeight).toBe("700");
  expect(metrics.height).toBe(72);
  expect(Math.max(metrics.advance, metrics.inkWidth), "full text must fit usable input width")
    .toBeLessThanOrEqual(metrics.usableWidth + 0.5);
}

async function glyphInk(png: Buffer) {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let pixels = 0;
  let left = info.width;
  let right = -1;
  // Border, ring, background and caret are suppressed in the disposable crop,
  // leaving only the native input's black text on white.
  for (let y = 2; y < info.height - 2; y++) {
    for (let x = 1; x < info.width - 1; x++) {
      const i = (y * info.width + x) * info.channels;
      if (data[i] < 128 && data[i + 1] < 128 && data[i + 2] < 128) {
        pixels++;
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
    }
  }
  return { pixels, width: right - left + 1 };
}

export async function mobileInputVisibleInk(input: Locator) {
  const page = input.page();
  const originalStyle = await input.getAttribute("style");
  try {
    await input.evaluate(element => {
      const field = element as HTMLInputElement;
      for (const [name, value] of Object.entries({
        color: "black", background: "white", "border-color": "white",
        "box-shadow": "none", outline: "none", "caret-color": "transparent",
      })) field.style.setProperty(name, value, "important");
      // Hide selection ink without blurring the focused-input scenario.
      if (document.activeElement === field) field.setSelectionRange(field.value.length, field.value.length);
    });
    const actual = await glyphInk(await input.screenshot({ animations: "disabled", scale: "css" }));
    await input.evaluate(element => {
      const field = element as HTMLInputElement;
      const reference = field.cloneNode() as HTMLInputElement;
      reference.removeAttribute("id");
      reference.removeAttribute("data-testid");
      reference.setAttribute("data-mobile-glyph-reference", "");
      reference.setAttribute("aria-hidden", "true");
      reference.tabIndex = -1;
      reference.value = field.value;
      const box = field.getBoundingClientRect();
      for (const [name, value] of Object.entries({
        position: "absolute", left: "0px", top: `${box.top + window.scrollY}px`,
        width: "240px", "max-width": "none", "padding-left": "0px", "padding-right": "0px",
        "z-index": "2147483647", "pointer-events": "none",
      })) reference.style.setProperty(name, value, "important");
      document.body.append(reference);
    });
    const reference = page.locator("[data-mobile-glyph-reference]");
    const unclipped = await glyphInk(await reference.screenshot({ animations: "disabled", scale: "css" }));
    expect(unclipped.pixels, "reference must contain real glyph ink").toBeGreaterThan(100);
    return { actual, unclipped };
  } finally {
    await page.locator("[data-mobile-glyph-reference]").evaluateAll(elements => elements.forEach(element => element.remove()));
    await input.evaluate((element, style) => {
      if (style === null) element.removeAttribute("style");
      else element.setAttribute("style", style);
    }, originalStyle);
  }
}

export function assertCompleteMobileGlyphs(ink: Awaited<ReturnType<typeof mobileInputVisibleInk>>) {
  // Fractional placement changes antialiasing slightly. Missing a digit/strokes
  // loses far more ink than this tolerance (also calibrated by the old-padding control).
  expect(ink.actual.pixels, "native input must paint all reference glyph ink")
    .toBeGreaterThanOrEqual(ink.unclipped.pixels * 0.94);
  expect(ink.actual.width, "native input must paint the complete glyph span")
    .toBeGreaterThanOrEqual(ink.unclipped.width - 2);
}
