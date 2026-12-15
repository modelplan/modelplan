<!-- SPDX-License-Identifier: MIT -->
# TE shell layout v1 (P2-12)

[layout.json](layout.json) holds the Deck and Glance shell geometry from D26 final v2 (MD5 `b10598611fbb983b5faf05d6ac28ab88`). Its coordinates are logical points measured from the top left of each plate. The D815 measurements in [the shared parameter table](../params/params.json) and the final WebKit layout lock (`result-r11.json`) pin the part map and title alignment.

An LCD rectangle follows the outer cutout. The large LCD's 2 pt lip starts outside the bezel measured by D815. The [section 16 edge profile](../params/params.json) determines the remaining contour widths. Screen content, key ink and other details inside each part follow their parent part. The wordmark records its layout anchor and ink baseline, since the line box includes padding. The Deck range lever replaces the Today, 7d and 30d key group and occupies the same span. Both loaders expose this alternative as `deckWithRangeLever`.

Use `parseTELayout(json)` in TypeScript and `TELayout.load(_:)` in ModelPlanTEShell. Both accept the shared document supplied by the caller and validate bounds, unique IDs, positive-area intersections and zero-based focus order. Focus indices describe hardware controls independently of their current enabled state. Plate geometry and assets can be loaded by a future host without affecting the existing cockpit entry points.
