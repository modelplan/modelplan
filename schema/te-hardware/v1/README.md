# TE hardware v1

The host sends `HardwareInput` with a tagged `event`. The page sends `HardwareFrame` with a full snapshot and an optional focus directive. Both carry the same view context and revision. Transport, stale-frame rejection, event ordering and focus handling belong to the bridge.

`pointerGen` identifies a pointer sequence. Knob updates carry the final tier selected by the native controls, along with their source when applicable. The slider reports a detent crossing or a committed selection. Only the committed selection asks the page to change range. Hardware lamp state describes the requested color, with a separate breathing flag. Animation stays local to the renderer.

For the orange `key-page-models-lamp`, the 3D page requests steady light on both bars with `breathing: false`. The flat page omits `breathing` and leaves the lower bar's entry animation to the renderer. This applies whether or not a model is selected.

`legends` and `recommendedTier` carry what the page prints on the machine: the words, brands and tiers of the keys, the range labels and the star on the knob's scale. The page decides them; the renderer only prints them. Both are optional, and a frame without `legends` says nothing about the print.

An optional `fallbackTier` supplies the published resting detent and the starting point for knob input when current and recommended tiers are both absent. It lights no current-tier lamp and prints no recommendation star.

For `tapeScroll`, the native host sends the LCD point, the horizontal delta, and the AppKit scroll phase. The page hit-tests the LCD and lets only live contact push through the end of the tape. `sliderPreview` is a position on the lever's full scale, independent of the selected detent. Its absence clears the mark.

While the tour is open, `tour` carries its step from 1 to 5 and the required highlight in deck points from the upper-left, and the parts locked during that step with their localized explanation. When the tour closes the next frame omits `tour`. The keys, lamps, legends and their ordinary availability keep their own state during the temporary lock.

`knobFace` is `button` while the Models page shows a 3D view with something to launch and no Alerts, keyboard help or tour over it, and omitted otherwise. It is a wish: the shell turns the knob only when its host says that it can launch, and the default is no. The shell alone runs the change and its clock. It sends `launchDisplay` when the faces change, so the small display follows on the same frame: `preparing`, `waiting`, the countdown `three`, `two`, `one` (not sent yet), and `normal` for the page's own display. The value belongs to one view; the page returns to `normal` with every new view, and the shell sends its value again.

Run `node scripts/generate-te-hardware.mjs` to renew the TypeScript and Swift types. Use `--check` to verify them. The schema carries transport constraints such as safe integer revisions and valid lever positions. The generated types do not attach a transport or control handlers.
