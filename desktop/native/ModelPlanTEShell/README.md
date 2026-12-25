# ModelPlanTEShell (D822 Metal spike)

Static TE Deck shell (aluminium plate, key holes, porcelain caps, knob, range slot, LCD inset wall) rendered with Metal,
ported from an earlier frozen D26 prototype, since replaced as the design reference (D845: light89 and the section 16 LCD edge) WebGL2 material layer (`window.FRAG26`, the `recorderScene` path, the only path D26 draws). No text, no interaction: a spike to prove pixel parity before the native shell is built on it.
The Deck, Glance, the edge widget and the Settings windows draw one approved metal under one light, silver and black. Glance and the widget share the
shader through `TECompactPlate`, the Settings windows through `TEWindowFrame`; each scene's `surfaces` holds the few params they change.
`TEOuterShadowPanel` (in `ModelPlanShellInterface`) is the one shadow around a TE body: the Deck, Glance, the hover card and the floating widget.

- The material itself (MSL port and scene files) is an official visual under the reserved license in
  `desktop/official-visuals/te-shell` (`TEShellVisuals`). This MIT package is the renderer around it. The port is
  line-for-line with the GLSL; GLSL-only semantics are spelled out (`gmod`, `atan2`, `rsqrt`, vector `mix`/`clamp`).
- `Scenes/*.scene.json` (in the official-visuals package): per theme, the exact uniform values the prototype draws the deck with (captured in WebKit by
  `tools/capture-reference.mjs`; the prototype path may end in `?query` to select a finish) and `params`, the material parameter table (D833): every light, shadow and finish
  constant the shader uses, by name (`TEShellVisuals.parameterNames` is the buffer order). Run
  `node desktop/shared/te/params/generate.mjs` after changes to the shared table or the reserved scene source.
  Debug builds read `TESHELL_PARAMS=<file.json>` overrides at render time; `TEShellRenderer.parameterOverrides` does the
  same from code. Geometry constants (knob radii, tick layout, world scale) stay in the shader.
- Colour pipeline: sRGB-encoded values end to end (no linearisation, as in the prototype), `rgba8Unorm` / `bgra8Unorm`
  targets (not `_srgb`) tagged sRGB, premultiplied output with blending off and a transparent clear, fast math off.
- y: Metal's `[[position]]` is top-left, WebGL's `gl_FragCoord` bottom-left; the fragment entry hands the prototype the
  GL value, so the per-pixel grain and every row land where WebGL put them.

## Controls (P2-16)

`Sources/ModelPlanTEShell/Controls/` holds the native control state machines as pure logic (no view or window code):
`TEPressMachine` (press, commit on release, eight shared cancel sources, primary button only, 2 pt slide-out, 80 ms
from press-down), `TEKnobMachine` (the adopted knob addendum, D839: rim drag following the pointer angle, cap-centre
vertical drag, hard stops, A/B hold, notched wheel, trackpad, keyboard), `TELeverMachine` (the time-range lever) and
`TEControlStrings` (screen-reader text). Every number is in `TEControlParameters`, which stands in for the generated
parameter table (P2-11) until it lands. Time comes from an injected `TEControlClock`; the host calls `poll()` at
`nextDeadlineMs`.

`TEControlScenarioRunner` replays the fidelity harness's scenario list (`fidelity/scenarios.json`, exported from
`desktop/tests/cockpit/fidelity/scenarios.mjs` by `tools/export-fidelity-scenarios.mjs`; a cockpit unit test keeps the
copy equal) and emits the same trace labels at the same time points (D843). The XCTest prints them as a
`TECONTROL-TRACE` line.

In checks these tests run in the native job: the `desktop/native` manifest declares the same test directory (#3298,
`scripts/check-swift-test-targets.mjs`).

Check: `swift test` renders both themes at DPR 2 and 1 and prints the raw render (`TESHELL-RAW`; take the raw job log,
`gh api --allow-escape-sequences repos/<repo>/actions/jobs/<job id>/logs`, because `gh run view --log` drops lines this long); on Linux,
`tools/compare.mjs <ref dir> <log> <out>` diffs it against the WebKit capture (`UNIFORM_PATCH` in `capture-reference.mjs` captures a pressed key or knob: the prototype's shader with `BP.w` or `uKnob.w` set) and reports Astra's material metrics
(four-corner plate G, key edge profiles, LCD right lip, key face G) for both.

The shader's lighting maths partly derives from oyn (MIT, Copyright (c) 2026 govizlora); its notice is
`LICENSE-oyn.txt` in this folder.
