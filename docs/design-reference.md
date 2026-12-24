<!-- SPDX-License-Identifier: MIT -->
# Design reference (#2640)

One prototype is the reference for all Deck, Glance, card and widget work: **version 5**. Its file name, sha256 and approving issue are in
[`desktop/tests/cockpit/fidelity/snapshot/source.json`](../desktop/tests/cockpit/fidelity/snapshot/source.json). The file is an unreleased
design and is not in this repository. The fidelity snapshot and nightly, the prototype diff and the lamp capture tool refuse a file with
another hash; the first three look for it in `TE_PROTO_DIR`.

## Void

This is the one place that says what no longer counts.

**Prototype versions 2, 3 and 4, and the earlier prototype pages, are void.** A value, capture or picture taken from them does not show that
a build is right. These still come from version 2:

- the layout files in `desktop/shared/te/layout/`, which are written by hand (only the width of the Deck wordmark follows version 5);
- the official Deck material in `desktop/official-visuals/te-shell/`, where its source notes name version 2 (`params.json` records that
  capture under `sceneCapture`);
- `light89.cast` in the parameter table, a kept older value that version 5 no longer declares.

`desktop/tests/cockpit/fidelity/known-mismatches.json` and these parts of the parameter table are read from version 5: `themes`, `constants`,
`tok26`, `light89` without `cast`, and `lcdEdge.wall/seal/print`. The rest of the table is declared.

**Parts of the written spec replaced by #2630 are void.** Where an older text or picture differs, the source in this table counts:

| Part | Counts now |
|---|---|
| Grid, type sizes, titles, rows with ›, rail and count, way back, on Quota, Usage, Where, Alerts and More | #2600 |
| Models page | #2098, on the grid of #2600 |
| Which surface opens, where, Esc at the outermost level, dragging | #2624 |
| Order of conclusions, empty and not-yet-allowed states, monthly-only quota, motion | #2607, second version |

The contradictions that #2630 lists as decided override older rules too. Plate, keys, knob and edge are separate work (#2981, which replaces #2597); no page work
changes them.

## One place per fact (#3052)

| Fact | Place |
|---|---|
| Look | approved pictures: `desktop/official-visuals/cockpit-baselines/`, for the pages that are switched |
| Words, states, actions, movement | state tables: `desktop/tests/shared/states/*.json` |
| Values | `desktop/shared/te/params/params.json` |
| Provider behaviour | reader card and recorded responses |
| Architecture | ADR: `docs/adr/` |
| What is still to do | the issue |

- A prototype is made for one choice and archived. Until a page has its table, the issue body holds the reconciled facts.
- Approved pictures, state tables, ADRs and this file do not change together with product code: what ships or builds the app in `cli/`,
  `clients/` and `desktop/`. Tests, their lists and folder READMEs may travel with them. One exception for product code: a table row
  loses its `code_differs` mark and nothing else changes. `checks` enforces this on a pull request.
- A pull request that changes only these names its decision issue in the body, and the reviewer App compares the two. It needs no Mac
  job, capture or design round, and no `Decisions:` or `Supersedes:` line for what a table records (a removed decision test still does).
- The void list above goes when its last reader is gone.

## Working with it

- `Visual-change:` keeps the existing area names, and `Design-captures:` covers the registered native scenarios.
- A web-only change can build an older design without touching a recorded value, so no automatic check proves a change matches the
  reference. The design review of the exact final head against the approved facts above is the check before merging; the nightly
  comparison is the one after it.
- The nightly comparison keeps three things apart: planned differences (each with the issue that brings it, listed in
  `desktop/tests/cockpit/fidelity/planned-differences.json`), new differences, and missing or failed comparisons.
- **The approved look is the page as it opens: its material `d26`.** The file also holds an older look, `d24`. Where the two differ, `d26`
  counts and a `d24` value proves nothing. The tools measure `d26`: boxes, printed text (colour, type, opacity) and behaviour from the page,
  the press and release times of the keys from its timing table. It draws the surfaces of the keys, the knob and the screen on a canvas, so
  their fill, border, corner and shadow have no computed style. Those are not recorded; compare them in pictures.
- When the reference changes, open work is checked again.
