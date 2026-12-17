<!-- SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0 -->
# TE Deck shell material (official visual)

The official TE Deck hardware-shell material (D822): the Metal port of the frozen D26 prototype shader (D837,
`d26-final.html` md5 eff28214) and its per-theme scene files (silver, black). Each scene holds the geometry uniforms
captured from the prototype and `params`, the material parameter table (D833): every light, shadow and finish constant
the shader uses, by name. Tuning edits `params` only.

The aluminium hull is the `hull` block of `deck-scene.source.json`: its light, plate, sheen, grain and `uMetal` values and the constants
of its shader functions, with the hashes of the study they were read from. The generator lays it over the D26 capture, which stays as
captured.
The `hull.cut.*` params are the D910 softer lit edge: on the outer hull only, the cut that faces the light is 1.15 pt wide instead of the
`uMetal` width, and on black its strength is 0.68; on silver the part of the lit cut above 0.92 keeps 24 %. Shadowed cuts, the roll and the
inner rims keep `uMetal`.

Shadows follow the height of the part (`cast5`, `shade5`, `keyZ5` in the shader): keys, the knob ring and cap, the slider thumb and the main glass cast
along the light by their own height over the plate, with a penumbra that grows with the height, and the stroke already eased by the animator (the
fourth component of `uBP` and of `uKnob`) moves the shadow of a pressed key and of the knob cap. The old shadow values (`pocket.cast`,
`cast.*`, `slot.contact` to `slot.soft1`, `knob.castLength` to `knob.seat`, and the `uKPF` uniform) keep their index and their value in the scene
files, so the buffer layout does not move, and nothing reads them; `TEShellVisuals.parameterNames` marks them as retired.

Under the [ModelPlan Official Visuals License 1.0](../LICENSE.md), not MIT. The lighting maths partly derives from oyn
(MIT, Copyright (c) 2026 govizlora); see `desktop/native/ModelPlanTEShell/LICENSE-oyn.txt`, which those portions keep.

The renderer, MTKView, CLI, tests and comparison tools are MIT in `desktop/native/ModelPlanTEShell`.
