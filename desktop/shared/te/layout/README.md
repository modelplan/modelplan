# TE layout v1

The four family files describe the hardware in points from each surface's upper-left corner. The two Deck surfaces cover the lever and the alternate range keys. Widget surfaces use the four-tile D26 fixture at S, M and L sizes. The windows file describes fixed chassis regions of Settings and Subscriptions. Content that grows with its window stays with its host.

The inputs were the D26 final v2 prototype (MD5 `b10598611fbb983b5faf05d6ac28ab88`), the companion window-family prototype (MD5 `450eecf631befe3535045fb5d816c1de`), the D26 layout lock, and the checked-in D815 geometry measurements. An LCD's `rect` describes the outer metal cutout. Its optional `bezel` preserves the inner box measured by the layout lock. For the Deck wordmark, `rect` preserves the measured text line box and `inkRect` gives the occupied glyph bounds rounded out to whole points. Overlap checks use those glyph bounds for the wordmark and the outer cutout for the LCD. A lamp may be contained by its parent key. All rectangles are in surface coordinates, including children. Focus positions are zero-based within a surface. The LCD host owns focusable content inside its screen.

The five D873 Deck dial lamps use the frozen `.l6` boxes, with IDs `tier-lamp-l`, `tier-lamp-m`, `tier-lamp-h`, `tier-lamp-xh` and `tier-lamp-max`. A hardware frame can explicitly supply `off` for a visible lens. Omitted lamp IDs leave empty positions unpainted. The lamp palette is in the shared TE parameter table.

The D828 mark index is in `../logo/manifest.json`. Its paths are relative to the official visual package. The source policy records SHA-256 for the eight byte-exact SVGs.
