<!-- SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0 -->
# Live 3D porthole geometry

Copyright (c) 2026 ModelPlan. All rights reserved.
ModelPlan and Model Plan are marks of ModelPlan. No trademark rights are granted.

`porthole-fleet.bin` is the low-detail geometry of the fleet's eight round-four vehicles (Falcon 9, Falcon Heavy,
New Glenn, Vulcan, Long March 2F/5/3B and the Starship) for the official cockpit's live 3D porthole (owner decision
D644). It holds only positions, normals, UVs, a head flag and indices; there are no textures and no maker marks.

Provenance: baked by the private `scripts/bake-porthole-fleet.mjs` from the website's fleet round-four geometry
(`vehicleGeometry(shape, lowEnd)`, its 12-segment level) at component version 1.2.0. Hull, engine bells and fins are
merged into one indexed mesh per vehicle. The script's sources stay private and are not part of this repository.
The [reserved visuals licence](../../LICENSE.md) applies; the root MIT licence does not cover this file. Official
edition only: `node desktop/cockpit/build.mjs --official` ships it at `runtime/porthole-3d/`, and the community
edition never contains it. Its UVs refer to the albedo atlases `field-scene/rockets/<file>-256.webp`, which the
build moves to `assets/art/rockets/`. `manifest.json` lists the file hashes, the vehicle order and the atlas names.

## Format

porthole-fleet.bin, little-endian:
- 8 bytes magic ASCII "MPPF0001"
- u32 vehicleCount (8), u32 reserved 0
- vehicleCount fixed 64-byte headers, in this order: falcon9, falconHeavy, newGlenn, vulcan, cz2f, cz5, cz3b, heavy (the Starship). Header: name ASCII 16 bytes NUL-padded (exact keys above); u32 vertexCount; u32 indexCount; u32 vertexOffset (bytes from file start, 4-byte aligned); u32 indexOffset; f32 noseY; f32 nozzleY; f32 headBaseY (bottom of the maker-coloured head zone; for heavy a value above noseY so nothing is tinted); f32 badgeY (roundel centre height, on the +z face); f32 radius (max core hull radius); f32 boosterReach (max distance of any vertex from the y axis); 8 bytes reserved 0.
- vertex data: 9 float32 per vertex (stride 36): px,py,pz, nx,ny,nz, u,v, head (1.0 for vertices of the core hull at or above headBaseY that the website livery paints with the maker head colour, else 0.0). Engine bells and fins merged in. Scene units exactly as rocketModel.js (tip 1.6, nozzle exit -1.24), front (+z) is where roundels sit.
- index data: u32 triangles (counter-clockwise front faces as three.js).

UVs are the same as the source geometry and refer to the existing albedo atlases `desktop/official-visuals/runtime/field-scene/rockets/<file>-256.webp` (file = falcon9, falcon-heavy, new-glenn, vulcan, long-march-2f, long-march-5, long-march-3b, starship).
