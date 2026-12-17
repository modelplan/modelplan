// SPDX-License-Identifier: MIT
import Foundation

@_spi(DockResourceChecks) public enum TEWidgetActivityLamp {
    /// Match the Deck and Glance keyframe segments at the same Unix time.
    public static func opacity(at time: TimeInterval) -> Double {
        let duration = 4.0
        let rise = 1.6
        let phase = time.truncatingRemainder(dividingBy: duration)
        let distance = phase < rise ? phase / rise : (duration - phase) / (duration - rise)
        // Invert x(t) for cubic-bezier(.45, 0, .55, 1), then read y(t).
        var low = 0.0, high = 1.0
        for _ in 0..<16 {
            let t = (low + high) / 2
            let u = 1 - t
            let x = 3 * 0.45 * u * u * t + 3 * 0.55 * u * t * t + t * t * t
            if x < distance { low = t } else { high = t }
        }
        let t = (low + high) / 2
        return 0.35 + 0.65 * t * t * (3 - 2 * t)
    }
}
