---
name: Synthetic touch event fidelity
description: Avoid false browser failures from incomplete synthetic touch event sequences.
---

Synthetic browser touch sequences must supply the fields a real event would
carry, especially a nonempty `changedTouches` on touch end. Dispatch helpers do
not infer it from the preceding start/move.

**Why:** An incomplete touch-end fixture produced a runtime error in an ancestor
gesture handler even though the viewer's own handler only used `touches`. This
looked like a product panning failure until the actual error context was read.

**How to apply:** When testing nested gesture surfaces, model complete start,
move, end and cancellation events and inspect browser error context before
attributing a failed interaction to the feature.
