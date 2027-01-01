// SPDX-License-Identifier: MIT
import AppKit
import QuartzCore

/// The drawer and its shadow share the same timing and horizontal offset.
struct DockCardCloseMotion {
    let milliseconds: Int
    let slide: CGFloat
    let animation: CAAnimationGroup

    init(reduced: Bool, towardRight: Bool, opacity: Float) {
        milliseconds = reduced ? 150 : 110
        slide = reduced ? 0 : (towardRight ? 6 : -6)
        let duration = TimeInterval(milliseconds) / 1000

        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = opacity
        fade.toValue = 0
        fade.duration = duration
        animation = CAAnimationGroup()
        animation.animations = [fade]
        if slide != 0 {
            let shift = CABasicAnimation(keyPath: "transform.translation.x")
            shift.fromValue = 0
            shift.toValue = slide
            shift.duration = duration
            animation.animations = [fade, shift]
        }
        animation.duration = duration
        animation.timingFunction = CAMediaTimingFunction(controlPoints: 0.4, 0, 1, 1)
        animation.fillMode = .forwards
        animation.isRemovedOnCompletion = false
    }
}
