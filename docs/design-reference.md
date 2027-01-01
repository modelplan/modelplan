<!-- SPDX-License-Identifier: MIT -->
# Design reference (#2640)

**No prototype is the reference.** What counts for a product or design standard is in [the index](#index-of-standards). Version 5 is evidence
for pages without a table; its values and nightly stay until those pages switch.

The file name, sha256 and approving issue of version 5 are in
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
| Widget and hover card words in #2088 that the widget table replaced (struck: the cell word for waiting for consent, and the card sentences that differ) | `desktop/tests/shared/states/widget.json` |

**Rules of #2600, #2098 and #3295 that a row of the press or state tables replaces are void.** The row counts; the app follows with the
issue named here.

- #2600 and #3295: "the whole row is the target, one row has one destination; without › it is read only" and "Where: subscription or model
  to its page" no longer hold for the session rows of Where. A session has its details below, also with an unknown account, and the tool and
  model names keep their own destinations (`presses.json`, P01–P09, #4250).
- #2098: the line on the Models page that says what the knob and the Models key do no longer stands once both were used
  (`models.json`, #4222).

**Older rules that a changed row of the Quota, Glance or widget table replaces are void** in the same way.

- #2501: the Quota page of one subscription has a row of tokens for today and for 7 days, each with a link to Usage, and the
  All view has a column of 7-day usage. The page now says what share of the quota was used, and the column says whether the
  quota will last (`quota.json`, #4205).
- #3192: a run-out line opens with "At this pace, " / "按当前速度，" and names 每周额度. On the Quota page the line now opens
  with the name and closes with the basis, and reads 周额度 (`quota.json`, #4205); the Glance line gives how much earlier
  (`glance.json`, #4257).
- The ruling on items 5 and 8 of #2088 (PR #2864): the card headline names the window and says "lasts to its reset",
  "out early" or "back in". The headlines of `widget.json` count (#4257).
- "back" for the return of a quota: the changed rows say "resets" (`quota.json`, #4205; `glance.json` and `widget.json`,
  #4257).

The contradictions that #2630 lists as decided override older rules too. Plate, keys, knob and edge are separate work (#2981, which replaces
#2597); no page work changes them.

## Index of standards

One place per fact (#3052), each public standard once. The gate says what holds it:

- **own pull request**: `checks` refuses a change of it together with product code (`scripts/approved-target.mjs`).
- **tied by** a test: the test fails when what it covers drifts from the standard. One pull request may still change both, so whether such a
  change was decided is for review.
- **review only**: no automatic check holds it.

| Fact | Place | Gate |
|---|---|---|
| Words, states, actions, movement | `desktop/tests/shared/states/*.json` | own pull request |
| Look | approved pictures of a switched page: `desktop/official-visuals/cockpit-baselines/` ([none is switched yet](#what-the-cockpit-pictures-prove)) | own pull request |
| Architecture, and where each fact lives | `docs/adr/`, this file | own pull request |
| Values: timing, curves, thresholds, shader constants | `desktop/shared/te/params/params.json` | tied by `desktop/tests/cockpit/unit/te-params.test.mjs` |
| Colour tokens, layout, maker colours, quota colour rule | `desktop/shared/ui-tokens.json`, `desktop/shared/te/layout/`, `desktop/cockpit/src/livery-table.ts` ([ADR 0007](adr/0007-maker-colours-one-table.md)), `scripts/quota-colour.mjs` | tied by `desktop/tests/cockpit/unit/d516-ui-tokens.test.mjs`, `desktop/tests/cockpit/unit/te-layout.test.mjs`, `desktop/tests/cockpit/unit/maker-colour-source.test.mjs`; the quota colour files by `scripts/quota-colour.mjs --check` |
| Art and logos | `desktop/official-visuals/`, `desktop/shared/te/logo/manifest.json`, `desktop/third-party/dock-resources/Resources/Marks/` | logo masters and provider marks tied by `desktop/tests/cockpit/unit/te-layout.test.mjs` and `desktop/tests/cockpit/unit/provider-marks.test.mjs`; other art: review only |
| String catalogues and surface names | `desktop/cockpit/shared/runtime/strings/`, `desktop/cockpit/src/strings/te/` (consent words: see their row); Quota, Glance and widget wording follows the state tables above | tied by `desktop/tests/cockpit/unit/d516-glossary.test.mjs`, `desktop/tests/cockpit/unit/host-strings.test.mjs`, `scripts/tests/desktop-surface-copy.test.mjs` checks universally forbidden wording across cockpit and native sources, `cli/internal/surfaces`, `cli/internal/rows` and the state tables’ Chinese and English copy; other wording: review only |
| Sentence tables | `desktop/tests/shared/alert-sentences.json`, `desktop/tests/shared/run-out-wording.json`, `desktop/tests/shared/reader-causes.json` | tied by `desktop/tests/cockpit/unit/alr-50-alert-sentences.test.mjs`, `desktop/tests/cockpit/unit/d514-run-out.test.mjs`, `cli/internal/quota/g8_reader_causes_test.go`; native side `desktop/native/ModelPlanSettings/Tests/ModelPlanSettingsTests/AlertSentenceTableTests.swift`, `desktop/native/ModelPlanSettings/Tests/ModelPlanSettingsTests/RunOutWordingTests.swift`, `desktop/native/ModelPlanSettings/Tests/ModelPlanSettingsTests/G8ReaderCauseFixtureTests.swift` |
| Rules shared by web and native: reserve expiry, seen subscriptions, direct reset | `desktop/tests/shared/reserve-expiry.json`, `desktop/tests/shared/seen-subscriptions.json`, `desktop/tests/shared/direct-reset-restart.json` | tied by `desktop/tests/cockpit/unit/reserve-expiry.test.mjs`, `desktop/tests/cockpit/unit/seen-subscriptions.test.mjs`, `desktop/tests/cockpit/unit/news-clock.test.mjs`; native side `desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/ReserveExpiryTests.swift`, `desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/SeenSubscriptionsTests.swift`, `desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/D166ResetCreditTests.swift` |
| Accessible names | `desktop/cockpit/src/a11y-labels.ts` (tape and session lamps), the expected list of the Deck's native keys in its test | tied by `desktop/tests/cockpit/unit/a11y-labels.test.mjs`, `desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/NativeDeckAccessibilityTreeTests.swift`; other names: review only |
| Settings and menus | `desktop/native/ModelPlanSettings/Sources/ModelPlanSettings/Catalogue.swift`, `desktop/native/ModelPlanAppIntegration/MENU_BAR.md` | Settings rows, their words and status menu order tied by `desktop/native/ModelPlanSettings/Tests/ModelPlanSettingsTests/SettingsCatalogueCopyTests.swift`, `desktop/native/ModelPlanSettings/Tests/ModelPlanSettingsTests/CatalogueTests.swift`, `desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/CommunityMenuBarTests.swift`; the rest: review only |
| Consent and privacy texts | `cli/internal/consent/consent.go` (`Text`, `TextZH`, `TextVersion`), `desktop/cockpit/src/strings/te/consent.ts`, `docs/cli-consent.md` | review only |
| Reader standard and routes | `docs/readers/integration-standard.md`, the reader cards in `docs/readers/`, `cli/internal/quota/routes.registry.json`, recorded responses in `cli/internal/quota/testdata/` | routes tied by `cli/internal/quota/d507_route_registry_test.go`; standard and cards: review only |
| Adapter bar | level meanings `docs/adapters/README.md`, targets in `docs/adapters/levels.json` | levels tied by `scripts/tests/adapter-levels.test.mjs`; level meanings: review only |
| Schemas | `schema/`, `data/schemas/` | `schema/` tied by `cli/internal/desktopcontract/contract_test.go`, `cli/internal/appcontract/contract_test.go`, `cli/internal/appserver/wireschema/schema_test.go`; `data/schemas/`: review only |
| Product surfaces | `docs/product-surfaces.md` | review only |
| Sound and haptics | the rule is in its test | tied by `scripts/tests/no-sound-haptics.test.mjs` |
| Release rules | [`CONTRIBUTING.md`](../CONTRIBUTING.md) (release checks, releasing), `cli/internal/releaseguard/README.md` | the binary guard's wiring into the release build tied by `cli/internal/releaseguard/binary_test.go`; release notes and steps: review only |

- The state tables of the Deck's Where, Usage, Models and Alerts (`desktop/tests/shared/states/where.json`, `usage.json`, `models.json`,
  `alerts.json`) hold only the changed states and the comparison states of their pages, not every element. A row says what its table leaves
  out. Each is read by its state spec in `desktop/tests/cockpit/browser/`.
- [The press table](../desktop/tests/shared/states/presses.json) gives each press its destination and ways back (#4250).
  The pressed name decides. A › changes page or subscription. Other answers share one place below. State actions cite
  the button and row number. The browser checks the Deck and the native tests check the entries that reach it.
- A prototype is made for one choice and archived. Until a page has its table, the issue body holds the reconciled facts. What is still to do
  is in the issue, too.
- Approved pictures, state tables, ADRs and this file do not change together with product code: what ships or builds the app in `cli/`,
  `clients/` and `desktop/`. Tests, their lists and folder READMEs may travel with them. One exception for product code: a table row
  loses its `code_differs` mark, or only names of the mark's closing `[differs: ...]` tag (the last name takes the tag with it),
  or names another engine scene in `scene` (where the engine's test finds the row, not what the row demands), and nothing else changes. `checks` enforces this on a pull request, and again on each pull request a
  merge group adds. It does not ask the pull requests that this repository's workflows open: the data mirror, the CodexBar pin and the
  automatic revert.
- In the state tables a row that is right has no `code_differs` key at all: delete the key, do not set it to null.
  `scripts/approved-target.mjs` accepts the deletion, not a null.
- A mark and the row's expected failure in its state spec go together. A mark without one, and an expected failure on a row without
  the key, fail the unit test `desktop/tests/cockpit/unit/state-table-marks.test.mjs`. So a pull request that repairs a difference
  deletes the key and the expected failure, and neither goes alone. `widget.json`, whose checks are native tests, is not judged.
- A table that goes ahead of the code marks the row, and the tests read the mark: each state spec expects the difference in its
  own check, and a `code_differs` that ends in `[differs: engine]` or `[differs: native]` makes the engine's or the native table
  tests expect it and turns them red once the code meets the row.
- A pull request that changes only these names its decision issue in the body, and the reviewer App compares the two. It needs no Mac
  job, capture or design round, and no `Decisions:` or `Supersedes:` line for what a table records (a removed decision test still does).
- The void list above goes when its last reader is gone.

## What the cockpit pictures prove

The pictures in `desktop/official-visuals/cockpit-baselines/behaviour/quota/` are of the Deck's Quota page (#3018). Comparing them shows
whether a WebKit render of that page on Linux arm64 still draws the same. The comparison is opt-in: no required check reads them, and the page
is not switched, so they do not replace its design review. They are not owner-confirmed prototype fidelity, not a WKWebView baseline and not
native acceptance. See [the folder's README](../desktop/official-visuals/cockpit-baselines/README.md).

## Working with it

- `Visual-change:` keeps the existing area names, and `Design-captures:` covers the registered native scenarios.
- A web-only change can build an older design without touching a recorded value, so no automatic check proves a change matches the
  standard. The design review of the exact final head against the facts in the index is the check before merging; the nightly
  comparison is the one after it.
- The nightly comparison keeps three things apart: planned differences (each with the issue that brings it, listed in
  `desktop/tests/cockpit/fidelity/planned-differences.json`), new differences, and missing or failed comparisons.
- **Version 5 is read from the page as it opens: its material `d26`.** The file also holds an older look, `d24`. Where the two differ, `d26`
  counts and a `d24` value proves nothing. The tools measure `d26`: boxes, printed text (colour, type, opacity) and behaviour from the page,
  the press and release times of the keys from its timing table. It draws the surfaces of the keys, the knob and the screen on a canvas, so
  their fill, border, corner and shadow have no computed style. Those are not recorded; compare them in pictures.
- When a standard changes, open work is checked again.
