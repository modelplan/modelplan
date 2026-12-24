<!-- SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0 -->
# TE Deck shell material (official visual)

The official TE Deck hardware-shell material (D822): the Metal port of the frozen D26 prototype shader (D837,
`d26-final.html` md5 eff28214) and its per-theme scene files (silver, black). Each scene holds the geometry uniforms
captured from the prototype and `params`, the material parameter table (D833): every light, shadow and finish constant
the shader uses, by name. Tuning edits `params` only.

The aluminium hull is the `hull` block of `deck-scene.source.json`: its light, plate, sheen, grain and `uMetal` values and the constants
of its shader functions, with the hashes of the study they were read from. The generator lays it over the D26 capture, which stays as
captured.
The finish uniforms and the `deck.*` params are the approved aluminium of the Deck, silver and black, read from one reference page per finish
(`referenceSHA256`): one even plate tone with fine independent grain, one edge construction for both finishes (outline, one cut, dimmer with the
distance from the lamp), a slot of one width around every part, rounded shoulders, a flat knob ring with cut marks and a thin screen lip. The
`deck*` shader functions draw it without a branch per finish.
Glance and the edge widget share the shader and keep the earlier finish: `hull.compact` holds the uniforms that differ, each scene carries them as
`compact`, `TECompactPlate` lays them over the Deck's, and `anodised`, `mill`, `lcd89`, `pocket89` and `keyPlateShade` with the `hull.edge.*`,
`hull.cut.*` (D910), `mill.*`, `lcd.mill.*` and `pocket.mill.*` params draw only there.

Shadows follow the height of the part (`cast5`, `shade5`, `keyZ5` in the shader): keys, the knob ring and cap, the slider thumb and the main glass cast
along the light by their own height over the plate, with a penumbra that grows with the height, and the stroke already eased by the animator (the
fourth component of `uBP` and of `uKnob`) moves the shadow of a pressed key and of the knob cap. The old shadow values (`pocket.cast`,
`cast.*`, `slot.contact` to `slot.soft1`, `knob.castLength` to `knob.seat`, and the `uKPF` uniform) keep their value in the scene
files, and nothing reads them; `TEShellVisuals.parameterNames` marks them as retired.

Under the [ModelPlan Official Visuals License 1.0](../LICENSE.md), not MIT. The lighting maths partly derives from oyn
(MIT, Copyright (c) 2026 govizlora); see `desktop/native/ModelPlanTEShell/LICENSE-oyn.txt`, which those portions keep.

The renderer, MTKView, CLI, tests and comparison tools are MIT in `desktop/native/ModelPlanTEShell`.
