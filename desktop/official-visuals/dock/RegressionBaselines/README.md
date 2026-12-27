<!-- SPDX-License-Identifier: LicenseRef-ModelPlan-Visuals-1.0 -->
# S1 accepted native regression baselines

The 36 synthetic Dock captures and 27 flame poses are frozen byte-for-byte from the owner-accepted batch-013, rendered from commit `fc87088f2c3e67d9ab0aefc2f9f90d6c315b6657`. Owner acceptance is recorded in PR #397 comment 6557081264; the regression scope revision is comment 6557410743. The scenes are synthetic. Vendor marks in these images remain trademarks of their respective owners; see THIRD-PARTY-TRADEMARKS.md. These images are regression references, not a new artwork licence.

D48 (owner, 2026-11-07) moved the quota ring to the middle of the face. The 36 Dock captures changed only where rendering the code before and after that move differs, so everything else is still the accepted batch-013 pixels. The empty station and the 27 flame poses stay within the tolerance and are unchanged. The owner's approval of these images is recorded on the PR.

## Regression contract

CI re-renders all 36 Dock scenes and 27 flame poses through `ProductionDockFactory.community` with synthetic inputs. It checks scenario inventory, station identities, hull bounds and the A5 control, then compares every premultiplied sRGB/alpha pixel to the frozen PNG. The mean absolute channel error must be at most 3/255, and the mean error in every 16×16 tile at most 32/255. The first allows small platform rasterization noise; the local-tile bound prevents a missing small control, mark or material feature from disappearing into the background average. Both thresholds are conservative initial cross-macOS allowances, not SSIM or a new visual acceptance criterion.

Run from the repository root:

```sh
MODELPLAN_S1_REGRESSION_BASELINES="$PWD/desktop/official-visuals/dock/RegressionBaselines" \
  swift run --package-path desktop/native/ModelPlanAppIntegration --jobs 2 S1Gallery
```

Negative control: replacing the community factory's official appearance with `nil` locally caused the check to exit 1 at `appearance: native-00.png`; the factory was then restored byte-for-byte and rebuilt. The complete local baseline run passed 36 Dock images and 27 flame poses with zero observed channel error. Hosted CI remains the cross-machine verification.

The additional `native-empty-44-right.png` records the requested zero-readings scenario at the default 44pt right edge, rendered without a window with the owner-approved rocket template mark on a solid empty ring (G3-136). It is a new regression case rather than one of the original 36 owner-accepted captures. The normal-entry XCTest separately checks its accessible Settings action.

G3-74 (owner, 2026-11-09) made the percentage digits 13×D/52 instead of 11×D/52. The 30 Dock captures that show digits were re-rendered from the CI actuals of the official-dock workflow (macos-15) at the G3-74 head; the six without digits (native-00, -01, -24, -25, -30, -31) stay the accepted pixels. The ledger row is the recorded approval D48 asks for.

D399 (owner decision, 2026-11-24; #1208) put the weekly quota ring outside and the 5-hour ring inside, and draws an urgent inner ring brighter. The 32 Dock captures with quota rings (native-02 to native-19 and native-22 to native-35) were re-rendered from the CI actuals of the official-dock workflow (macos-15). The pixel diff against the previous baselines is confined to the ring area. In the bottom-edge captures native-24, -25, -30 and -31 it also includes percentage digit edges that had already drifted from the stale pre-G3-74 pixels. native-00, -01, -20, -21, the empty station and the 27 flame poses are unchanged.

D466 and D474 (owner decisions, #1289) removed the amber forecast and reserve-expiry dots and made a quota ring amber only when the estimate runs out before the reset. native-28 and native-29 (four stations, bottom edge) were re-rendered from the CI actuals of the official-dock workflow (macos-15) at main 5f448a0f; the pixel diff is confined to the two amber dots and the second station's weekly ring colour.

D517 and b8-owner-10/11 (owner, 2026-11-30; #1348) draw every subscription's vendor mark as its alpha filled white (Claude's clay, Kimi's accent and OpenCode's two colours become white). The 51 captures that show such a mark (native-06 to -17, -24 to -35 and the 27 working flame poses) were re-rendered from the CI actuals of the official-dock merge-group run 46563832735 (macos-15; main 374679f1 + #1348). Against main's own actuals at 374679f1 (run 46553093787) the pixel diff is confined to the vendor-mark centres (two to five 16 px tiles per capture); every other capture, the empty station and the remaining files are unchanged.

D525 restores vendor colours at the centre of the Quota Widget rings and uses the OpenCode square outline. The 51 affected images (native-06 to -17, -24 to -35 and the 27 working flame poses) are byte-for-byte from the macos-15 [Official Dock geometry run 46608803927](https://github.com/modelplan/modelplan/actions/runs/46608803927) at 5a4472383. Compared with the [prior CI actuals](https://github.com/modelplan/modelplan/actions/runs/46582429819), the changed pixels are confined to the vendor marks. Each connected area is at most 29 × 29 pixels. The other 13 images are identical between the two renders.
