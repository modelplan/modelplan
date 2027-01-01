<!-- SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0 -->
# Launch flight

Copyright (c) 2026 ModelPlan. All rights reserved. ModelPlan and Model Plan are marks of ModelPlan. No trademark rights are granted.

The website's launch-flight component, version 0.1.0 (site 0.27.79, commit `650607687ae0b76472bcf31a232c32b897d6e48e`), is a minified build output. Its sources remain private and cannot be rebuilt from this repository. The reserved visuals licence applies to the component, not the root MIT licence. Its bundled three.js MIT notice is retained at the end of the script. The export manifest records the original hashes before licence headers were added.

The rocket atlases are byte-identical to the field-scene fleet and are stored there once. The official build supplies those atlases and the marks under `./flight-assets/`. Marks are third-party trademarks used to identify their owners, not covered by the reserved visuals licence. The six distinct SVG variants here were supplied in the component export; the other seven are identical to the existing marks documented in `desktop/third-party/dock-resources/Resources/Marks/SOURCES.md`. The build keeps the field's existing mark variants intact. Stills from the export are maintained separately, not shipped with this runtime.

## Desktop rest controls (D1072)

The desktop copy adds `updateRest` to 0.1.0. The export manifest above identifies the upstream input. The parent runtime manifest and source policy pin the adapted bytes. The film still uses the original keyframes, projection, label anchors and return course. At rest the module stops its clock. A selection replaces the vehicles on the same renderer and waits for their surfaces. An inset, a turn or a focus redraws the current course once, with the same Deck, rulers, grid and scored plates. Inspection can show up to ten vehicles.

After the official build, run `node desktop/tests/cockpit/launch-rest.mjs flight-pictures` with Playwright Chromium installed or set `CHROMIUM` to the system executable. This checks the rendered bodies and plates in both finishes and languages. The web test uses the web Deck. The Mac capture supplies the native metal plate.
