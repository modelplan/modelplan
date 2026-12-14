# ModelPlanTEShell (D822 Metal spike)

Static TE Deck shell (aluminium plate, key holes, porcelain caps, knob, range slot, LCD inset wall) rendered with Metal,
ported from the frozen D26 prototype's WebGL2 material layer (`window.FRAG26`, the `recorderScene` path, the only path
D26 draws). No text, no interaction: a spike to prove pixel parity before the native shell is built on it.

- `Sources/ModelPlanTEShell/TEShellShader.swift`: the MSL port. Line-for-line with the GLSL; GLSL-only semantics are
  spelled out (`gmod` for `mod`, `atan2`, `rsqrt`, vector `mix`/`clamp` with scalar weights).
- `Scenes/*.scene.json`: the exact uniform values the prototype draws the deck with (silver, black), captured in WebKit
  by `tools/capture-reference.mjs`. Every light, shadow and finish value the prototype passes as a uniform is a scene
  parameter; the remaining constants are the prototype shader's own literals, kept identical.
- Colour pipeline: sRGB-encoded values end to end (no linearisation, as in the prototype), `rgba8Unorm` / `bgra8Unorm`
  targets (not `_srgb`) tagged sRGB, premultiplied output with blending off and a transparent clear, fast math off.
- y: Metal's `[[position]]` is top-left, WebGL's `gl_FragCoord` bottom-left; the fragment entry hands the prototype the
  GL value, so the per-pixel grain and every row land where WebGL put them.

Check: `swift test` renders both themes at DPR 2 and prints the raw render (`TESHELL-RAW`); on Linux,
`tools/compare.mjs <ref dir> <log> <out>` diffs it against the WebKit capture and reports Astra's material metrics
(four-corner plate G, key edge profiles, LCD right lip, key face G) for both.

Lighting math originally from oyn (MIT, Copyright (c) 2026 govizlora); see `LICENSE-oyn.txt`.
