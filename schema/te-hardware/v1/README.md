# TE hardware v1

The host sends `HardwareInput` with a tagged `event`. The page sends `HardwareFrame` with a full snapshot and an optional focus directive. Both carry the same view context and revision. Transport, stale-frame rejection, event ordering and focus handling belong to the bridge.

`pointerGen` identifies a pointer sequence. Knob updates carry the final tier selected by the native controls, along with their source when applicable. The slider reports a detent crossing or a committed selection. Only the committed selection asks the page to change range. Hardware lamp state describes the requested color, with a separate breathing flag. Animation stays local to the renderer.

`legends` and `recommendedTier` carry what the page prints on the machine: the words, brands and tiers of the keys, the range labels and the star on the knob's scale. The page decides them; the renderer only prints them. Both are optional, and a frame without `legends` says nothing about the print.

While the tour is open, `tour` carries its step, localized interaction lock and optional highlight in deck points from the upper-left. Step zero has no rectangle. Subsequent steps carry the rectangle the page highlights. When the tour closes the next frame omits `tour`. The underlying keys, lamps, legends and their ordinary availability keep their own state during the temporary lock.

Run `node scripts/generate-te-hardware.mjs` to renew the TypeScript and Swift types. Use `--check` to verify them. The schema carries transport constraints such as safe integer revisions and valid lever positions. The generated types do not attach a transport or control handlers.
