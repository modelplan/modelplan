<!-- SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0 -->
# TE Deck shell material (official visual)

The `hull` block of `deck-scene.source.json` defines the refined silver and black finishes approved in #4036.
The recorded page hashes identify the earlier geometry and screen references. Run
`node desktop/shared/te/params/generate.mjs` to produce the two Metal scenes and the AppKit subset in
`TEAluminium.generated.swift`. The strip, fallback drawings and outer shadows can use it without a Metal device.

The Deck, Glance, edge widget and cards share the same finish at matching positions. The former Deck-sized
specular highlight could not reproduce the three colour stops on different aspect ratios. The shader now
interpolates encoded sRGB levels at fractions of the body size. It adds six levels at the black upper-left
corner using a curve with zero area average. The grain follows device pixels. Widths, offsets and Gaussian
deviations are in points, half the measurements in the approved 2x drawing.

The upper-left light turns the edge, key bevels, wells, slider and knob. The finish specifies a short cast
for the keys and separate contact and soft shadows under the knob. The five labelled ticks are 1.1 pt wide
and the other ticks are 0.65 pt wide. The experimental moving Deck light rotates directions and offsets
relative to rest. The docked widget continues past the attached side so that side has no cut or corners.

The floating shadow panel draws the exterior hairline outside the body clip. Its four sides use the
shader's rim colour and directional gains, meeting halfway around each corner. The plate tests compare exposed colour at nine matching positions and
check the mean separately. Pixel references use the new ramps, grain and casts at the original probe sizes.

Under the [ModelPlan Official Visuals License 1.0](../LICENSE.md), not MIT. The lighting maths partly derives from oyn
(MIT, Copyright (c) 2026 govizlora); see `desktop/native/ModelPlanTEShell/LICENSE-oyn.txt`, which those portions keep.

The renderer, MTKView, CLI, tests and comparison tools are MIT in `desktop/native/ModelPlanTEShell`.
