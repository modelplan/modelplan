# Cockpit shell state preparation

Generic MIT model code for the native cockpit shell. This is a nonvisual preparation change: it adds no windows, controls, assets, HUD, field renderer or app wiring. The full shell and strip appearance batches remain subject to their design and native input gates.

`CockpitLayout` selects the 890/640/collapsed tiers using an already resolved native usable frame. It reserves a fixed 6 pt gap below its top boundary and a separate exhaust region, tries the collapsed profile before uniformly shrinking it, includes silhouette overhang in containment, and exposes inverse screen/root coordinate conversions. Root coordinates start at the **visible** body top, with Y down; global AppKit points have Y up. Physical backing density does not affect this point-space calculation. The caller resolves display identity, safe areas, menu/Dock exclusions and the unobscured anchor region once, without subtracting those exclusions again here. No usable area, invalid input, or a width-only failure while open returns `nil`. Width-only failure does not invent a new closure policy; a closed cockpit's final uniform transform fits both height and width.

`CockpitMetrics` requires the caller to supply content/silhouette widths and the closed heights for both full and compact profiles. These are intentionally not built-in official geometry. Test values are injected examples, not approval of a design reference. The visible body and exhaust must be represented completely by these dimensions. A future presentation provider must translate transparent asset/window padding to this visible-body coordinate system; anchoring an arbitrary window frame is insufficient. All painted geometry, controls, accessibility frames and drag coordinates must use the same fit transform.

`CockpitWindowState` stores the user's window-switch preference separately from forced closure. The switch is disabled while forced closed, and attempts to change it leave the preference intact. Restoring a larger usable area reuses the saved preference.

## Local verification

M0 has registered this target in the native root package. Use that root entry point: the historical lane-local manifest depends on the parent and now collides with its same-named target. No manifest change is needed for P03. No private checkout or external package is required. Run from the public worktree, after checking disk space:

```sh
df -h ~
du -sh ~/build/native-scratch
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer swift test \
  --package-path desktop/native --filter ModelPlanCockpitShellTests \
  --scratch-path ~/build/native-scratch --jobs 2
node scripts/check-source-policy.mjs
git diff --check
```

Tests exercise tier thresholds, visible-top anchoring, complete fit/reserve containment, negative/above display origins, scaled input conversion, switch restoration. They do not prove physical input, pixels, macOS 14 runtime behavior, animation CPU or app memory acceptance.

## Assembly boundary

The shared `desktop/native/Package.swift`, `ModelPlanCore`, `ModelPlanShell` and `ModelPlanPrimitives` are unchanged. The existing M0-owned root registration already points to these sources/tests:

```swift
// products
.library(name: "ModelPlanCockpitShell", targets: ["ModelPlanCockpitShell"]),
// targets
.target(name: "ModelPlanCockpitShell", dependencies: ["ModelPlanPrimitives"],
        path: "ModelPlanCockpitShell/Sources/ModelPlanCockpitShell"),
.testTarget(name: "ModelPlanCockpitShellTests", dependencies: ["ModelPlanCockpitShell"],
            path: "ModelPlanCockpitShell/Tests/ModelPlanCockpitShellTests"),
```

M0 also supplies the frozen closed-profile dimensions and native usable-frame/anchor contract when wiring the presentation. This preparation does not resolve pending appearance geometry or claim full shell/strip acceptance. No shared-state-machine change is currently requested.

The separate `ModelPlanSelection` package is the P03 shared ordered-ID seam. Its README lists the new registration/adapter request; this shell target remains on its existing registration.

## B09 native surface

`CockpitShellSurface` is an AppKit root with replaceable content slots and an external `CockpitShellSkin`. The skin supplies registered geometry, one background raster, a revision-bound still key, and bounded station layers. `NeutralCockpitShellSkin` is independently usable without private files. Official art, distinctive geometry and effect drawing remain in the private visual package; there is no web renderer in this target.

Use one skin instance per surface. Configure the surface with visible engine-column IDs and measured centres/widths; a nil ID is an inert bay and cannot work. The appearance and still identity must match before a captured image reaches the skin. Closing omits the window slot and rejects a supplied still. `CockpitMetrics` accepts presentation-specific open and closed heights while retaining the existing default tier contract.

`setRootScale` scales the entire view bounds, content controls and input coordinates together. The skin's `drawableBounds` may trim transparent padding while preserving root-local registration and the separate base reserve. M0 owns screen selection, window placement and translating the visible top into global coordinates.

`quickOpen(reduceMotion:)` installs only a 180 ms compositor opacity animation; controls remain available immediately. `setPresentationAllowed(false)`, hidden/occluded/detached views and `stop()` remove station animations and discard transient resources. Window occlusion and OS accessibility-display changes are observed; M0 forwards ordering/Space/session/sleep/display events explicitly. App deactivation does not imply hiding. A provider failure goes to `onRenderingFailure`; configure errors are thrown. The owner keeps the shared effect pool at its existing limit and handles resource admission failure without allocating a second cache.

B09 tests use neutral synthetic providers to check raster admission, duplicate IDs, still identity, closed allocation, whole-root coordinate conversion, quick fade and teardown. Private registered-art comparisons and native-host receipts are separate. They do not establish physical-display input latency, minimum-runtime acceptance or whole-app memory budgets.
