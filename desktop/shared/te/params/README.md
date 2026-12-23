<!-- SPDX-License-Identifier: MIT -->
# TE parameter table (D833, P2-11)

`params.json` is the one place a timing, curve, threshold or shader constant of the TE shell is written. Web skin, native shell and the
fidelity harness all read it; nothing else may hold a copy.

| Section | Holds | Comes from |
|---|---|---|
| `source`, `props`, `themes`, `constants` | boxes, colours, radii, shadows, press curves and code thresholds measured per finish | `npm run fidelity:tokens --prefix desktop/cockpit` (browser, run through `heavy --exclusive`) |
| `tok26` | every duration, curve and threshold of the interaction layer, including `wgHide` (widget auto-hide) | read from the prototype by `npm run fidelity:params` |
| `light89` | the shader light block (sun smoothstep, cast, slot, depth, lip); `cast` is retired in the Metal shader (shadows follow the height of the part) and still read by the web skin | same |
| `lampInk` | near/far D26 shadow geometry and coverage, per-finish lens profiles, D873 tier ink, and DPR 2 raster sampling corrections | P2-15 design review §2.1–2.5 and the frozen WebKit comparison |
| `lcdEdge` | section 16 large-screen edge: wall 2.4 + seal 0.8 + print 2.8 = 6 px, corner radii 9 / 6.6 / 5.8 / 3 | contour widths read from the prototype, radii declared |
| `deckPrint` | native Deck ink: type sizes, positions, icon paths and ink colours per finish | D26 prototype; ink on the hull from the approved aluminium hull |
| `knobAddendum` | b14-owner-99 knob rules; names in `tuneOnDevice` are first guesses to tune on a real Mac | declared |

The prototype itself is not in the repository (unreleased design); `source.sha256` and `desktop/tests/cockpit/fidelity/snapshot/source.json`
record which one the table was read from. `fidelity:snapshot` copies it in, locally and gitignored.

## Generated files

`node desktop/shared/te/params/generate.mjs` writes them, `--check` fails when one differs (part of `npm run check` and `npm test` in
`desktop/cockpit`). To change a number: edit `params.json`, run the generator, commit both.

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
