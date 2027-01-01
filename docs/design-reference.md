<!-- SPDX-License-Identifier: MIT -->
# Design reference (#2640)

**No prototype is the reference. Version 5 is evidence for pages without a table; its values and nightly stay until those pages switch.**
What counts for a product or design standard is in [the index](#index-of-standards).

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
| Widget and hover card words struck below from #2088 | `desktop/tests/shared/states/widget.json` |

**Widget and hover card (#2088).** The following words give way to the named rows of the widget table.

- Waiting for consent: ~~待同意 / Allow?~~ and ~~等你同意 / Waiting for consent~~ with ~~点这一格，看要读什么 / Click to see what would be read~~.
  `tile-no-consent` shows no cell.
- Pay as you go: ~~$3.4~~ with ~~今天 / today~~ and ~~按量付费，没有额度 / Pay as you go, no quota~~ followed by ~~今天 / today~~.
  `tile-prepaid` and `card-prepaid` show the balance. `tile-overage` and `card-overage` cover billed use after exhaustion.
- Forecast: ~~! 周额预计早用完约 3 天 / ! Out ~3 days early~~ and ~~照现在的速度撑得到恢复 / Lasts to the reset~~.
  `card-run-out` and `card-current` give the conclusion, then the reset time and the legend (#4257).
- Legend: ~~周额剩 34%，时间还剩 61% / Week: 34% left, 61% of the time left~~. The card gives quota left and time left separately.
- Used up: ~~周额已用完，1天2时后恢复 / Used up, back in 1d 2h~~ and ~~这是确定的 / this one is certain~~.
  `card-used-up` gives the return on one line (#4257). For an unknown time, ~~周额已用完，恢复时间未知 / Used up, reset time unknown~~
  gives way to `card-used-up-unknown`.
- Old reading: ~~25 分钟前 / 25m ago~~ and ~~上次 04:02 / last 04:02~~ in the plan slot. `card-old` gives the last value and read time.
- Other windows and extras: ~~5时~~, ~~周~~ and ~~月~~ in the Chinese window labels, ~~1 次 · 16天到期 / 1 · exp. 16d~~,
  ~~现在 · 到 18:00~~ and ~~主力型号 / Main model~~. See `card-all-windows`, `card-reserve`, `card-peak` and `card-current`.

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
- "back in" for the return of a quota in the changed conclusions gives way to "resets in" (`quota.json`, #4205; `glance.json` and
  the hover card in `widget.json`, #4257). The tile word "back" remains in `tile-used-up`, `tile-used-up-unknown` and
  `tile-overage` (#3331). The spoken cell example in `a11y-cell-states` still says "back in". #4257 gives the newer spoken
  conclusion for the hover card.
- #3497 retired the old glossary lists. The universal ban applies to the Chinese and English copy fields. A `code_differs` note
  can quote a retired word to identify the discrepancy. The #3779 revision removed the old model row from `card-current`.
  The unknown-time sentence in `card-used-up-unknown` follows the ruling on #2088 in PR #2864 and #4195.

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
| Look | where / where-zh / both `desktop/official-visuals/cockpit-baselines/approved-4241/where-zh.png`; where / where-en / both `desktop/official-visuals/cockpit-baselines/approved-4241/where-en.png`; quota / quota-one-zh / both `desktop/official-visuals/cockpit-baselines/approved-4241/quota-one-zh.png`; quota / quota-one-en / both `desktop/official-visuals/cockpit-baselines/approved-4241/quota-one-en.png`; quota / quota-all-zh / both `desktop/official-visuals/cockpit-baselines/approved-4241/quota-all-zh.png`; quota / quota-all-en / both `desktop/official-visuals/cockpit-baselines/approved-4241/quota-all-en.png`; widget / others-1-zh / both `desktop/official-visuals/cockpit-baselines/approved-4241/others-1-zh.png`; widget / others-1-en / both `desktop/official-visuals/cockpit-baselines/approved-4241/others-1-en.png`; models / others-2-zh / glass `desktop/official-visuals/cockpit-baselines/approved-4241/others-2-zh.png`; models / others-2-en / glass `desktop/official-visuals/cockpit-baselines/approved-4241/others-2-en.png`; settings / quota-bar / light `desktop/official-visuals/cockpit-baselines/approved-4058/settings-quota-bar-light.png`; settings / quota-bar / dark `desktop/official-visuals/cockpit-baselines/approved-4058/settings-quota-bar-dark.png`; settings / subscriptions / light `desktop/official-visuals/cockpit-baselines/approved-4058/settings-subscriptions-light.png`; settings / subscriptions / dark `desktop/official-visuals/cockpit-baselines/approved-4058/settings-subscriptions-dark.png`; launch / ignition / silver `desktop/official-visuals/cockpit-baselines/launch-flight/silver-08-ignition-en.png`; launch / climb / silver `desktop/official-visuals/cockpit-baselines/launch-flight/silver-11-climb-en.png`; launch / over / silver `desktop/official-visuals/cockpit-baselines/launch-flight/silver-17-over-en.png`; launch / rest / silver `desktop/official-visuals/cockpit-baselines/launch-flight/silver-19-rest-en.png`; launch / return / silver `desktop/official-visuals/cockpit-baselines/launch-flight/silver-22-return-en.png`; launch / ignition / black `desktop/official-visuals/cockpit-baselines/launch-flight/black-08-ignition-en.png`; launch / climb / black `desktop/official-visuals/cockpit-baselines/launch-flight/black-11-climb-en.png`; launch / over / black `desktop/official-visuals/cockpit-baselines/launch-flight/black-17-over-en.png`; launch / rest / black `desktop/official-visuals/cockpit-baselines/launch-flight/black-19-rest-en.png`; launch / return / black `desktop/official-visuals/cockpit-baselines/launch-flight/black-22-return-en.png`; What they show, which order each is for and what counts before them: [the picture notes](../desktop/official-visuals/cockpit-baselines/README.md) | Registered pictures: own pull request. Design without an approved picture and the decisions in #2098, #2600 and #2624: review only |
| Architecture, and where each fact lives | `docs/adr/`, this file | own pull request |
| Values: timing, curves, thresholds, shader constants | `desktop/shared/te/params/params.json` | Generated files and recorded values tied by `desktop/tests/cockpit/unit/te-params.test.mjs`. Choice of values: review only |
| Colour tokens, layout, maker colours, quota colour rule | `desktop/shared/ui-tokens.json`, `desktop/shared/te/layout/`, `desktop/cockpit/src/livery-table.ts` ([ADR 0007](adr/0007-maker-colours-one-table.md)), `scripts/quota-colour.mjs` | tied by `desktop/tests/cockpit/unit/d516-ui-tokens.test.mjs`, `desktop/tests/cockpit/unit/te-layout.test.mjs`, `desktop/tests/cockpit/unit/maker-colour-source.test.mjs`; the quota colour files by `scripts/quota-colour.mjs --check` |
| Art and logos | `desktop/official-visuals/`, `desktop/shared/te/logo/manifest.json`, `desktop/third-party/dock-resources/Resources/Marks/` | logo masters and provider marks tied by `desktop/tests/cockpit/unit/te-layout.test.mjs` and `desktop/tests/cockpit/unit/provider-marks.test.mjs`; other art: review only |
| String catalogues, glossary and surface names | `scripts/catalogue/`, `desktop/cockpit/shared/runtime/strings/`, `desktop/cockpit/src/strings/te/` and the universal bans in the copy test. State and consent wording follow their own rows | Catalogue keys, types and generated files tied by `scripts/tests/i18n-pairs.test.mjs`. Host strings and selected glossary terms tied by `desktop/tests/cockpit/unit/host-strings.test.mjs` and `desktop/tests/cockpit/unit/d516-glossary.test.mjs`. Universal bans across cockpit, native, CLI, clients and state table copy tied by `scripts/tests/desktop-surface-copy.test.mjs`. Other wording: review only |
| Sentence tables | `desktop/tests/shared/alert-sentences.json`, `desktop/tests/shared/run-out-wording.json`, `desktop/tests/shared/reader-causes.json`, `desktop/tests/shared/cause-words.json`, `desktop/tests/shared/reading-places.json` | Alerts, run-out and reader causes tied by `desktop/tests/cockpit/unit/alr-50-alert-sentences.test.mjs`, `desktop/tests/cockpit/unit/d514-run-out.test.mjs`, `cli/internal/quota/g8_reader_causes_test.go` and native tests `desktop/native/ModelPlanSettings/Tests/ModelPlanSettingsTests/AlertSentenceTableTests.swift`, `desktop/native/ModelPlanSettings/Tests/ModelPlanSettingsTests/RunOutWordingTests.swift`, `desktop/native/ModelPlanSettings/Tests/ModelPlanSettingsTests/G8ReaderCauseFixtureTests.swift`. Cause words and their placement tied by `cli/internal/surfaces/cause_words_test.go`, `cli/internal/surfaces/d943_places_test.go`, `desktop/tests/cockpit/unit/cause-words.test.mjs` and `desktop/tests/cockpit/unit/d943-places.test.mjs` |
| Rules shared by web and native: reserve expiry, seen subscriptions, direct reset | `desktop/tests/shared/reserve-expiry.json`, `desktop/tests/shared/seen-subscriptions.json`, `desktop/tests/shared/direct-reset-restart.json` | tied by `desktop/tests/cockpit/unit/reserve-expiry.test.mjs`, `desktop/tests/cockpit/unit/seen-subscriptions.test.mjs`, `desktop/tests/cockpit/unit/news-clock.test.mjs`; native side `desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/ReserveExpiryTests.swift`, `desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/SeenSubscriptionsTests.swift`, `desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/D166ResetCreditTests.swift` |
| Accessible names | Tape lanes in `desktop/cockpit/src/skins/te/tape.ts` and the expected names of the Deck's native keys in their test | Long tape names tied by `desktop/tests/cockpit/browser/te-tape-push.spec.mjs`. Native keys tied by `desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/NativeDeckAccessibilityTreeTests.swift`. Other names: review only |
| Settings and menus | `desktop/native/ModelPlanSettings/Sources/ModelPlanSettings/Catalogue.swift`, `desktop/native/ModelPlanAppIntegration/MENU_BAR.md` | Settings rows and selected words tied by `desktop/native/ModelPlanSettings/Tests/ModelPlanSettingsTests/SettingsCatalogueCopyTests.swift` and `desktop/native/ModelPlanSettings/Tests/ModelPlanSettingsTests/CatalogueTests.swift`. Status menu order and shortcuts tied by `desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/CommunityMenuBarTests.swift`. The rest: review only |
| Consent and privacy texts | `cli/internal/consent/consent.go` (`Text`, `TextZH`, `TextVersion`), `desktop/cockpit/src/strings/te/consent.ts`, `docs/cli-consent.md` | Both CLI texts tied to their version by `cli/internal/consent/consent_test.go`. Other wording and privacy prose are review only |
| Reader standard and routes | `docs/readers/integration-standard.md`, reader cards in `docs/readers/`, `cli/internal/quota/routes.registry.json`, recorded responses in `cli/internal/quota/testdata/` and decisions about required proofs in `scripts/required-route-decisions.json` | Route declarations and replay shapes tied by `cli/internal/quota/d507_route_registry_test.go`. Decisions file: own pull request. Standard, cards and other response details: review only |
| Adapter bar | level meanings `docs/adapters/README.md`, targets in `docs/adapters/levels.json` | Target ranges, coverage and evidence tied by `scripts/tests/adapter-levels.test.mjs`. Level meanings and choice of target: review only |
| Schemas | `schema/`, `data/schemas/` | Desktop, app CLI and app server contracts tied by `cli/internal/desktopcontract/contract_test.go`, `cli/internal/appcontract/contract_test.go` and `cli/internal/appserver/wireschema/schema_test.go`. Other schema details: review only |
| Product surfaces and figures | `docs/product-surfaces.md`, shared cases in `desktop/tests/shared/surface-figures.json` | Surface policy: review only. Figures tied by `cli/internal/surfaces/surface_figures_test.go`, `desktop/tests/cockpit/unit/surface-figures.test.mjs` and `desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/SurfaceFiguresTests.swift` |
| Sound and haptics | the rule is in its test | tied by `scripts/tests/no-sound-haptics.test.mjs` |
| Release rules | [`CONTRIBUTING.md`](../CONTRIBUTING.md) (release checks, releasing), `cli/internal/releaseguard/README.md`, `desktop/native/update/notes/README.md` | the binary guard's wiring into the release build tied by `cli/internal/releaseguard/binary_test.go`; release notes and steps: review only |

- Whether a new rule belongs in this index is for review. The gate for a row covers only the named facts.
- Before building the next design change to a page without a table, land its table in its own pull request. Reviewers check this order.
- The macOS icon target in `icons.json` records the C2 geometry and the graphite palette chosen in #4132.
  The colour reference is the 1024 px entry of `desktop/official-visuals/icons/AppIcon.icns` at `1565263aa`.
  The active source is `desktop/official-visuals/icons/source/app-icon-c2.svg`. Its sibling `build-app-icon.mjs` generates
  `desktop/official-visuals/icons/AppIcon.icns` for the Mac bundle.
- #4573 gives the confirmation without a clock on the Quota page, in Glance and on the hover card when neither the
  account restart nor the feed supplies a time.
- The About, Settings and first-run tables (`about.json`, `settings.json` and `first-run.json`) cover the named states. Their words and actions follow
  the rulings cited in each row. The first-run plugin offer records the choice in #3761. The end of the page still needs its own decision (#3391).
- #4384 replaces the announcement and confirmation words of version 5 and D946 for the Deck and hover card.
  In Glance it changes the ordinary announcement. In Alerts it changes the announcement wording.
  The card's account arrival is now `card-arrived-reset`. The tight Glance line and the timed Glance confirmation keep their wording. The date-only label of #4288
  applies when the announcement supplies a day without a clock time.
- The state tables of the Deck's Where, Usage, Models and Alerts (`desktop/tests/shared/states/where.json`, `desktop/tests/shared/states/usage.json`,
  `desktop/tests/shared/states/models.json`, `desktop/tests/shared/states/alerts.json`) hold only the changed states and the comparison states of their pages, not every element. A row says what its table leaves
  out. Each is read by its state spec in `desktop/tests/cockpit/browser/`.
- [The press table](../desktop/tests/shared/states/presses.json) gives each press its destination and ways back (#4250).
  The pressed name decides. A › changes page or subscription. Other answers share one place below. State actions cite
  the button and row number. The browser checks the Deck and the native tests check the entries that reach it.
- A prototype is made for one choice and archived. Until a page has its table, the issue body holds the reconciled facts. What is still to do
  is in the issue, too.
- Cockpit baseline pictures, state tables, ADRs, this file and the required route decisions file do not change together with product code: what ships or builds the app in `cli/`,
  `clients/` and `desktop/`. Tests, their lists and folder READMEs may travel with them. One exception for product code: a table row
  loses its `code_differs` mark and `repair` together, or only names of the mark's closing `[differs: ...]` tag (the last name takes the tag with it),
  or names another engine scene in `scene` (where the engine's test finds the row, not what the row demands), and nothing else changes. `checks` enforces this on a pull request, and again on each pull request a
  merge group adds. It does not ask the pull requests that this repository's workflows open: the data mirror, the CodexBar pin and the
  automatic revert.
- Every row with `code_differs` names the open issue in `repair` as `#n`, including older rows with a null mark.
  Keep the issue when shortening the tag. A repaired row drops both keys. `scripts/approved-target.mjs` refuses a new null mark.
- A Deck mark and the row's expected failure in its state spec go together. A mark without one, and an expected failure on a row without
  the key, fail the unit test `desktop/tests/cockpit/unit/state-table-marks.test.mjs`. So a pull request that repairs a difference
  deletes both keys and the expected failure together. The comparison covers Deck specs. Glance and widget have native checks.
  About, Settings and first-run rows are checked in the same unit test for their sources, bilingual copy and shared plugin notes.
- A table that goes ahead of the code marks the row. The Deck state specs expect the difference in their checks.
  Where a table test reads `[differs: engine]` or `[differs: native]` at the end of `code_differs`, it expects a difference
  on that side and fails once the code meets the row.
- A pull request that changes only these names its decision issue in the body, and the reviewer App compares the two. It needs no Mac
  job, capture or design round, and no `Decisions:` or `Supersedes:` line for what a table records (a removed decision test still does).
- The void list above goes when its last reader is gone.

## Registering a look (#4554)

First open a decision issue with `Design: target only`. In its own pull request, add the approved pictures under
`desktop/official-visuals/cockpit-baselines/` and list each full PNG path in backticks in the **Place** cell of the
**Look** row. Use one entry per picture, separated by semicolons, in the form `surface / state / finish` followed by the quoted path.
For example, a registration could read

```text
models / ignition / silver `desktop/official-visuals/cockpit-baselines/launch/ignition.png`
```

Someone other than the author reviews the
pictures against the decision before the registration merges. A folder, a regression capture or an approval in a
comment alone registers nothing. The same separate review applies when replacing a picture.

Start product work after the registration reaches main. Give the issue one line, with full paths and exact row IDs.
Use commas between IDs and spaces between references. For example

```text
Design: desktop/tests/shared/states/widget.json#tile-prepaid,card-prepaid
```

A unique table stem such as `widget#tile-prepaid` or a unique registered picture name such as `ignition.png` also works.
For a look, use the registered PNG paths in place of the table and IDs. A change to words and appearance can
name both. Use `Design: none, <reason>` only for work nobody sees. A visible `Visual-change:` on the pull request
requires a matching surface among the named issues. An invisible issue can accompany that order. Tables cover the
area named by the file. Widget includes the hover card, and presses and movements cover the Deck.
The target-only exception applies to the registration itself.

Fetch main and run `node scripts/approved-target.mjs --issue <number>`. The checks job prints one
`Design-source: <sha256>` line for the named material in the pull request. Copy that line into the trusted
design-conformance review alongside the exact-head `DESIGN: pass @ <head>` and `EVIDENCE:` lines. The reviewer
compares the actual result to the named material. If a selected row or picture changes, repeat the review against
main, even for an unchanged head. If a queued parent changes the selected material, wait for it to land first.
After renewal, rerun failed checks with `gh run rerun <run-id> --failed` using the run ID in the refusal.

The repository variable `DESIGN_SOURCE_CHECK` defaults to `report`. It prints what would be refused.
`off` skips the source check. After correcting the gaps, set it to `on` to enforce the rule at start, in
`checks` and in the merge queue. Run `node scripts/approved-target.mjs --dry-run 4` with the GitHub CLI
for the open beta.8 orders and pull requests. The inventory includes issues with an engine or `needs-order` label,
except those with a reason for no order. A local start reads the variable with `gh` unless it is set in the shell.
If GitHub denies the read, the command warns and reports. Supply the known mode explicitly in that case.

## What the cockpit pictures prove

The pictures in `desktop/official-visuals/cockpit-baselines/behaviour/quota/` are of the Deck's Quota page (#3018).
Comparing them shows whether a WebKit render of the Quota page on Linux arm64
still draws the same. The comparison is opt-in: no required check reads them,
and the page is not switched, so they do not replace its design review. All
images under `behaviour/` are implementation regression references, not owner-confirmed
prototype fidelity, not a WKWebView baseline and not native acceptance.
See [the folder's README](../desktop/official-visuals/cockpit-baselines/README.md).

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
