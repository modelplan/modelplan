<!-- SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0 -->
# Cockpit pictures

Copyright (c) 2026 ModelPlan. Reserved visual material; see ../LICENSE.md.

## Approved pictures

They are a design reference, listed in the Look row of docs/design-reference.md. No test compares them and a run never writes them.
The Look row names one surface for a picture; an order names the state rows of every other surface it changes.

- Approved pictures of the beta.8 pages (#4241), approved by the maintainer on 2026-12-30. Words, states and presses count from the state tables; places and sizes are in [the layout notes](../../../docs/design/4241-beta8-pages.md).
- `approved-4241/where-zh.png` `approved-4241/where-en.png`: the Deck's Where, Chinese and English; a chosen session, nothing chosen, one subscription, unknown account, incomplete total, incomplete price list, hidden project names; whole Deck in black and silver, glass enlarged. For #4239.
- `approved-4241/quota-one-zh.png` `approved-4241/quota-one-en.png`: the Deck's Quota of one subscription; a normal week, read late, incomplete readings, no week ran out, "show used"; black and silver, glass enlarged. For #4205.
- `approved-4241/quota-all-zh.png` `approved-4241/quota-all-en.png`: the Deck's Quota of All; lasts, runs out early, used up, one model used up, pay as you go, cannot tell; black and silver, glass enlarged. For #4205.
- `approved-4241/others-1-zh.png` `approved-4241/others-1-en.png`: Quota Bar (one light and one dark tile), hover card that lasts and that runs out early (black), Glance (silver). For #4257.
- `approved-4241/others-2-zh.png` `approved-4241/others-2-en.png`: Usage with an empty column, Models, the Alerts list and the time tape preview (glass only, no finish). For #4218, #4222, #4224 and #4258. The update row drawn in them is not registered here (#4555).
- In the two `others` pairs only the framed places change, and the notes beside them are not app text. On the Chinese pictures the framed capture still shows the old words and the note gives the new ones.
- Settings (#4058), two pages approved by the maintainer on 2026-12-28, drawn with invented data, Chinese only: `approved-4058/settings-quota-bar-light.png` `approved-4058/settings-quota-bar-dark.png`: the Quota Bar page, light and dark. `approved-4058/settings-subscriptions-light.png` `approved-4058/settings-subscriptions-dark.png`: the Subscriptions page with one tool waiting for permission and one unreadable, light and dark; its two plugin lines are older than the text of #3761.
- `launch-flight/silver-08-ignition-en.png` `launch-flight/silver-11-climb-en.png` `launch-flight/silver-17-over-en.png` `launch-flight/silver-19-rest-en.png` `launch-flight/silver-22-return-en.png` `launch-flight/black-08-ignition-en.png` `launch-flight/black-11-climb-en.png` `launch-flight/black-17-over-en.png` `launch-flight/black-19-rest-en.png` `launch-flight/black-22-return-en.png`: the Deck launch, ignition, climb, over, rest and return, in silver and black; the movement comes with the film module of #4126. These frames lack two things that the maintainer decided on 2027-01-01 and that count before them: a visible Return button on the settled chart and the model menu, both as #4126 describes. For #4126.

## Regression pictures

This directory is also the Playwright snapshot path (playwright.config.mjs).
behaviour/quota/ holds the pictures of the Deck's Quota page (#3018; see
docs/cockpit-visual-diff.md), which every change to that page shares.

What the pictures prove is the same here and in docs/design-reference.md.
Comparing them shows whether a WebKit render of the Quota page on Linux arm64
still draws the same. The comparison is opt-in: no required check reads them,
and the page is not switched, so they do not replace its design review. All
images under `behaviour/` are implementation regression references, not owner-confirmed
prototype fidelity, not a WKWebView baseline and not native acceptance. Their
hashes belong in the public source-policy registry before publication. A
picture changes in its own pull request, not together with product code.
