// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanTEShell

@_spi(DockResourceChecks) public enum TEWidgetActivityLamp {
    /// Match the Deck and Glance keyframe segments at the same Unix time.
    public static func opacity(at time: TimeInterval) -> Double {
        TEShellAnimator.breathOpacity(at: time)
    }
}
