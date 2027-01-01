<!-- SPDX-License-Identifier: MIT -->
# Cockpit pictures

The `visual` job of `U11 cockpit web` (`.github/workflows/u11-cockpit.yml`) keeps the TE pages of the exact PR head as
the artifact `cockpit-te-visual-<sha>`, for review. It compares nothing and fails only when a capture fails. A PR that
changes a cockpit path states what changed on a `Visual-change:` line (`node scripts/preflight.mjs` checks the line).

## Quota page pictures (#3018)

`desktop/tests/cockpit/browser/quota-baselines.spec.mjs` keeps approved pictures of the TE Deck's Quota page
(580x528), one per layout, on the synthetic subscriptions and fixed clock of `quota-states.spec.mjs`:
`desktop/official-visuals/cockpit-baselines/behaviour/quota/<layout>-<finish>-<language>.png`. Every layout is drawn
in the silver finish and both languages; the plain list is drawn in black too.

No required check reads them: without one of the two variables below every test in the spec is skipped. Making them a
check, and switching the page's design reviews to them, are separate owner decisions.

Compare, on Linux arm64 with the pinned Playwright WebKit and `fonts-noto-cjk`, from `desktop/cockpit` after
`node build.mjs --official`:

```
COCKPIT_QUOTA_BASELINES=1 npx playwright test --config ../tests/cockpit/playwright.config.mjs --project=behaviour quota-baselines.spec.mjs
```

Add `--update-snapshots=all` to rewrite the pictures after an intended change, then update their hashes under
`reservedVisuals.binaries` in `source-policy.json`.

To see old against new on any platform, render each tree into its own directory and compare the two:

```
COCKPIT_QUOTA_OUT=/tmp/q/head npx playwright test --config ../tests/cockpit/playwright.config.mjs --project=behaviour quota-baselines.spec.mjs
```

On an x86 host the arm64 environment can be emulated (Docker with qemu, image `mcr.microsoft.com/playwright:v1.55.0-noble`
plus `fonts-noto-cjk`). Set `WEBKIT_SKIA_GPU_PAINTING_THREADS=0` and `LP_NUM_THREADS=0` and raise `--timeout`: with
painting threads the emulated WebKit spins and never returns a second screenshot. A picture then takes minutes.

## Baselines kept

- `desktop/official-visuals/dock/RegressionBaselines/` (native Dock): these come from the native macOS renderer.
- The visual pack's approved art exports (`manifest.baselines`, ignition caps): these are art, not screenshots, and
  owner-approved per image.
- `cockpit-baselines/behaviour/quota/`: the Quota page pictures above (#3018), shared by every change to that page.
