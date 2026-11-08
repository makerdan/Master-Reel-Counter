---
name: Sharp truncated PNG checks
description: Sharp warning-mode metadata and raster decode may accept PNG data missing its terminal IEND chunk.
---

When PNG upload admission must reject incomplete containers, require a valid chunk sequence with CRCs and a terminal zero-length IEND in addition to Sharp format detection and bounded raster decoding. Sharp's metadata/full decode with `failOn: "warning"` did not reject a PNG truncated immediately before IEND in a focused check.

**Why:** Header and decoder checks alone admitted a truncated image that should have failed before persistence.

**How to apply:** For server-side PNG content gates, test missing IEND and corrupt chunk payloads explicitly; keep the CRC scan bounded to the already-limited input size.
