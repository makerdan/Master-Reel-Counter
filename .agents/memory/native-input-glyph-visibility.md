---
name: Native input glyph visibility
description: Why font size and zero horizontal scroll do not prove all input text is visible.
---

For native text inputs, stable computed font size, preserved values and
`scrollLeft === 0` do not establish complete glyph visibility.

**Why:** Narrow Mobile Flow inputs visibly clipped two-digit values even while
blurred with zero horizontal scroll. Text overflow can exist without a retained
caret-scroll offset. Ordinary DOM Range measurements cannot inspect a native
input's internal editor.

**How to apply:** Measure loaded-font advance/ink against border-box width minus
borders and padding, check scrollWidth versus clientWidth, and corroborate with
cropped glyph screenshots. Distinguish effective CSS width from physical device
model and emulated viewport transitions from physical Safari rotation.
