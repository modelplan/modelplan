<!-- SPDX-License-Identifier: MIT -->
# TE parameter table (D833, P2-11)

`params.json` is the one place a timing, curve, threshold or shader constant of the TE shell is written. Web skin, native shell and the
fidelity harness all read it; nothing else may hold a copy.

| Section | Holds | Comes from |
|---|---|---|
| `source`, `props`, `themes`, `constants` | boxes, colours, radii, shadows, press curves and code thresholds measured per finish | `npm run fidelity:tokens --prefix desktop/cockpit` (browser, run through `heavy --exclusive`) |
| `tok26` | every duration, curve and threshold of the interaction layer, including `wgHide` (widget auto-hide) | read from the prototype by `npm run fidelity:params` |
| `light89` | the shader light block (sun smoothstep, cast, slot, depth, lip) | same |
| `lcdEdge` | section 16 large-screen edge: wall 2.4 + seal 0.8 + print 2.8 = 6 px, corner radii 9 / 6.6 / 5.8 / 3 | contour widths read from the prototype, radii declared |
| `knobAddendum` | b14-owner-99 knob rules; names in `tuneOnDevice` are first guesses to tune on a real Mac | declared |

The prototype itself is not in the repository (unreleased design); `source.sha256` and `desktop/tests/cockpit/fidelity/snapshot/source.json`
record which one the table was read from. `fidelity:snapshot` copies it in, locally and gitignored.

## Generated files

`node desktop/shared/te/params/generate.mjs` writes them, `--check` fails when one differs (part of `npm run check` and `npm test` in
`desktop/cockpit`). To change a number: edit `params.json`, run the generator, commit both.

- `generated/te-params.ts`: `teParams`, for the web skin.
- `desktop/native/ModelPlanTEShell/Sources/ModelPlanTEShell/Generated/TEDesignParams.swift`: `TEDesignParams.<Section>.<Group>.<name>`, for the native shell.
- `generated/scene-params.json`: the hook for P2-14. The Metal scene files in `desktop/official-visuals/te-shell` take their shader constants
  (WALL89, SEAL89, PRINT89, CAST89, SLOT89, DEPTH89, LIP89), the light89 smoothstep edges and the corner radii from here; that PR adds the
  generator step and a `--check` for the scene files. This table does not edit them.
