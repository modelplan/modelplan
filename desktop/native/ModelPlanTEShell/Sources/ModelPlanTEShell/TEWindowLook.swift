// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import ModelPlanTEShellVisuals

/// #3274: the one place that decides how the window looks. Where the reserved bundle is there it has the drawn frame
/// and parts; without it (a build from source) the same window and pages use the system's background, title bar,
/// fonts, colours and controls.
@MainActor public enum TEWindowLook {
  public static var isDrawn: Bool { forced ?? bundled }
  /// For checks: a test run finds the bundle beside the package, so the system look has to be asked for.
  public static var forced: Bool?
  private static let bundled = TEShellVisuals.sceneURL("silver") != nil
}
#endif
