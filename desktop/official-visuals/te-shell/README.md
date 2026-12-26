<!-- SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0 -->
# TE Deck shell material (official visual)

The official TE Deck hardware-shell material (D822): the Metal port of the frozen D26 prototype shader (D837,
`d26-final.html` md5 eff28214) and its per-theme scene files (silver, black). Each scene holds the geometry uniforms
captured from the prototype and `params`, the material parameter table (D833): every light, shadow and finish constant
the shader uses, by name. Tuning edits `params` only.

The metal is the `hull` block of `deck-scene.source.json`: the uniforms and params that both finishes share, the values of each finish, and the
hashes of the pages they were read from (`referenceSHA256` is the approved one). The generator lays it over the D26 capture, which stays as captured.
One construction draws the Deck, Glance, the edge widget and the Settings windows in silver and black; only values differ, and no function branches per
finish:

- `lampLight` is the one light: an even slope across the surface and a fall away from the corner nearest the lamp, read once per pixel and handed to the
  plate, the keys, the knob and the edge.
- The lamp (`uRecLamp`) can move, on the Deck only (#2083). At its rest place every pixel is the fixed light. Away from it `lampFoot` moves the foot of the
  fall and the corner highlight by `lampMove.share` of the way, and `lampMove.x` to `lampMove.yy` keep the brightness of the metal even. Both finishes have
  their own values. Glance, the widget and the Settings windows never move it. The app reads the setting from the stored preference
  `experimentalDeckLightFollows`; absent means off.
- `anodised` draws the plate with a grain fixed to the panel (integer hash, no direction, no pattern); `outerEdge` the line, the crest and the fall of
  the outer edge; `screenFrame` the recessed large screen; `shoulder` and `partShade` the low keys and their short shadow; `knobRing` and `knobCap`
  the knob.
- `hull.surfaces` holds what a surface changes in the params: how far the light falls on Glance and the widget, the width of the widget's bright line and
  the reach of its corner highlight, and no fall in the Settings windows, which print small text all over the plate. Each scene carries them as
  `surfaces`.
- `uDock` names the screen edge a docked widget touches: the body goes on past it, without a corner or an edge on that side.

Shadows follow the height of the part (`cast5`, `shade5`, `keyZ5` in the shader): keys, the knob ring and cap, the slider thumb and the main glass cast
along the light by their own height over the plate, with a penumbra that grows with the height, and the stroke already eased by the animator (the
fourth component of `uBP` and of `uKnob`) moves the shadow of a pressed key and of the knob cap. The old shadow values (`pocket.cast`,
`cast.*`, `slot.contact` to `slot.soft1`, `knob.castLength` to `knob.seat`, and the `uKPF` uniform) keep their value in the scene
files, and nothing reads them; `TEShellVisuals.parameterNames` marks them as retired.

Under the [ModelPlan Official Visuals License 1.0](../LICENSE.md), not MIT. The lighting maths partly derives from oyn
(MIT, Copyright (c) 2026 govizlora); see `desktop/native/ModelPlanTEShell/LICENSE-oyn.txt`, which those portions keep.

The renderer, MTKView, CLI, tests and comparison tools are MIT in `desktop/native/ModelPlanTEShell`.
