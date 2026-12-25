<!-- SPDX-License-Identifier: MIT -->
# TE parameter table (D833, P2-11)

`params.json` is the one place a timing, curve, threshold or shader constant of the TE shell is written. Web skin, native shell and the
fidelity harness all read it; nothing else may hold a copy.

| Section | Holds | Comes from |
|---|---|---|
| `source`, `props`, `themes`, `constants` | boxes, text styles and colours, key press and release times and code thresholds, measured per finish in the look the reference opens with (`d26`); surfaces it draws on a canvas are not recorded. The range switch is measured on its visible cells and labels and has no press or release times (its thumb slides); the time strip is the area in which the page itself starts a drag. The text of the other keys is the key's own default, not the size and ink of a numeral or model window printed on it (`deckPrint` has those) | `npm run fidelity:tokens --prefix desktop/cockpit` (browser, run through `heavy --exclusive`) |
| `tok26` | every duration, curve and threshold of the interaction layer, including `wgHide` (widget auto-hide) | read from the prototype by `npm run fidelity:params` |
| `light89` | the shader light block (sun smoothstep, cast, slot, depth, lip) | read from the prototype; `cast` is declared: version 5 no longer declares it, the Metal shader retired it (shadows follow the height of the part) and no renderer reads it |
| `lampInk` | near/far D26 shadow geometry and coverage, per-finish lens profiles, D873 tier ink, and DPR 2 raster sampling corrections | P2-15 design review §2.1–2.5 and the frozen WebKit comparison |
| `lcdEdge` | section 16 large-screen edge: wall 2.4 + seal 0.8 + print 2.8 = 6 px, corner radii 9 / 6.6 / 5.8 / 3 | contour widths read from the prototype, radii declared |
| `deckPrint` | native Deck ink: type sizes, positions, icon paths and ink colours per finish | D26 prototype; ink on the hull from the approved aluminium hull |
| `knobAddendum` | b14-owner-99 knob rules; names in `tuneOnDevice` are first guesses to tune on a real Mac | declared |

The prototype itself is not in the repository (unreleased design). `desktop/tests/cockpit/fidelity/snapshot/source.json` pins version 5, where
the prototype-read values came from. That is their provenance, not the measure
([docs/design-reference.md](../../../../docs/design-reference.md)). It records, under `parameterTable`, the hash and a digest of the
prototype values this table was read with; the unit tests of `desktop/cockpit` fail when the table differs from that record, or carries the
pinned hash over the values of a void version. While `parameterTable.sha256` is not the pinned `sha256`, the table is still to be regenerated and the
nightly reports its token comparison as not made. `fidelity:snapshot` copies the file in, locally and gitignored. With `TE_PROTO_DIR` set,
the unit tests also read the pinned file from there (another hash fails) and compare the declared sections with it.

`sceneCapture.sha256` names the prototype the Metal capture in `deck-scene.source.json` was taken from. It may be older than version 5;
change it only together with a new capture.

## Generated files

`node desktop/shared/te/params/generate.mjs` writes them, `--check` fails when one differs (part of `npm run check` and `npm test` in
`desktop/cockpit`). To change a number the prototype does not give: edit `params.json`, run the generator, commit both, in a pull request
without other product code ([design reference](../../../../docs/design-reference.md#index-of-standards)). Prototype values
(`themes`, `constants`, `tok26`, `light89`, `lcdEdge.wall/seal/print`) came from version 5; the unit tests refuse a hand edit of them, so they change only by reading them again from the pinned file.

- `desktop/cockpit/generated/te-params.ts`: `teParams`, for the web skin.
- `desktop/native/ModelPlanTEShell/Sources/ModelPlanTEShell/Generated/TEDesignParams.swift`: `TEDesignParams.<Section>.<Group>.<name>`, for the native shell.
- `generated/scene-params.json`: shared Metal parameters (light89 smoothstep, WALL89, SEAL89, PRINT89, CAST89, SLOT89, DEPTH89, LIP89 and the section 16 LCD radii).
- Both bundled Metal scenes combine those parameters with the D845 capture, the finish values and the aluminium hull in `desktop/official-visuals/te-shell/deck-scene.source.json`. Edit shared values in `params.json` and Metal-only values in the reserved scene source, then run the same generator. `--check` verifies both bundled scenes.

## Tune the native deck on a Mac

Package a clean checkout using the normal pinned CLI and credential helper inputs to
`desktop/native/tools/package-neutral.sh CLI_ARCHIVES OUTPUT --debug-tuning`, with
`MODELPLAN_EDITION=official MODELPLAN_SPARKLE=0`. Open the native TE Deck and press
Option–Command–T. Edits take effect on the running deck. Use Copy Changes to copy the
changed values for review, or Reset to restore the current defaults. Overrides live
for the lifetime of the deck. Enable Preview key sounds to hear the existing sample player.
The preview uses macOS system sounds for missing samples. To feel haptics, enable Haptics in Settings and use the
Force Touch trackpad on the deck controls.
