<!-- SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0 -->
# Cockpit WebKit regression images

Copyright (c) 2026 ModelPlan. Reserved visual material; see ../LICENSE.md.

D489 (2026-11-28) retired the four shared full-cockpit baselines
(`webkit-linux-arm64/full-{day,night}-{en,zh-CN}.png`). Every visual PR had to
regenerate them, so parallel visual PRs conflicted on the same four files.
CI now renders the PR's base and head on one runner and diffs the two renders;
see docs/cockpit-visual-diff.md.

This directory stays the Playwright snapshot path (playwright.config.mjs).
behaviour/quota/ holds the pictures of the Deck's Quota page (#3018; see
docs/cockpit-visual-diff.md), which every change to that page shares. Other
images here are not shared across PRs, such as the pending zoom baselines in
desktop/tests/cockpit/cockpit-zoom-baselines.pending.json.

What the pictures prove is the same here and in docs/design-reference.md.
Comparing them shows whether a WebKit render of the Quota page on Linux arm64
still draws the same. The comparison is opt-in: no required check reads them,
and the page is not switched, so they do not replace its design review. All
images here are implementation regression references, not owner-confirmed
prototype fidelity, not a WKWebView baseline and not native acceptance. Their
hashes belong in the public source-policy registry before publication. A
picture changes in its own pull request, not together with product code.
