<!-- SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0 -->
# Cockpit pictures

Copyright (c) 2026 ModelPlan. Reserved visual material; see ../LICENSE.md.

`approved-4241/` holds the approved pictures of the beta.8 pages (#4241) and
`approved-4058/` those of two Settings pages (#4058). They are a design reference, listed in the Look row of docs/design-reference.md; no
test compares them and a run never writes them.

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
