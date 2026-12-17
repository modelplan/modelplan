<!-- SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0 -->
# TE Deck shell material (official visual)

The official TE Deck hardware-shell material (D822): the Metal port of the frozen D26 prototype shader (D837,
`d26-final.html` md5 eff28214) and its per-theme scene files (silver, black). Each scene holds the geometry uniforms
captured from the prototype and `params`, the material parameter table (D833): every light, shadow and finish constant
the shader uses, by name. Tuning edits `params` only.

The aluminium hull is the `hull` block of `deck-scene.source.json`: its light, plate, sheen, grain and `uMetal` values and the constants
of its shader functions, with the hashes of the study they were read from. The generator lays it over the D26 capture, which stays as
captured.

Under the [ModelPlan Official Visuals License 1.0](../LICENSE.md), not MIT. The lighting maths partly derives from oyn
(MIT, Copyright (c) 2026 govizlora); see `desktop/native/ModelPlanTEShell/LICENSE-oyn.txt`, which those portions keep.

The renderer, MTKView, CLI, tests and comparison tools are MIT in `desktop/native/ModelPlanTEShell`.
