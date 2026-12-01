---
name: PDFKit coordinate transforms
description: How PDFKit encodes text and image positions in compressed page streams.
---

When extracting geometry from PDFKit's page content, convert text baselines from the flipped page coordinate system, but derive image top-left positions from the image transform's translated y value minus the absolute image height. Do not apply the text conversion formula to image transforms.

**Why:** PDFKit flips the page coordinate system and also emits negative image heights; applying one formula to both operators produces plausible but incorrect geometry and can make caption-overlap assertions fail.

**How to apply:** For PDF geometry tests, inspect a small known-position text and image fixture before defining bounds, then assert both the caption and photo against those coordinates.
