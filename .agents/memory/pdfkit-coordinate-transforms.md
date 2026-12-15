---
name: PDFKit coordinate transforms
description: How PDFKit encodes text and image positions in compressed page streams.
---

When extracting geometry from PDFKit's page content, text matrix y coordinates use a bottom-origin space after the page flip; convert them to top-origin with `pageHeight - y` for margin assertions. Equal text baselines can still compare raw y values. Derive image top-left positions from the image transform's translated y value minus the absolute image height. Do not apply the text conversion formula to image transforms.

**Why:** PDFKit flips the page coordinate system and also emits negative image heights; applying one formula to both operators produces plausible but incorrect geometry and can make caption-overlap assertions fail.

**How to apply:** For PDF geometry tests, inspect a small known-position text and image fixture before defining bounds, then assert both the caption and photo against those coordinates.
