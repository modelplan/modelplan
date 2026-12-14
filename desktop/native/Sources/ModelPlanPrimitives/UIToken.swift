// SPDX-License-Identifier: MIT
// GENERATED from desktop/shared/ui-tokens.json by desktop/scripts/gen-ui-tokens.mjs. Do not edit.
// D516/D519: one colour table for web and native. System colours stay on AppKit controls and window chrome only;
// status, notice and star meaning comes from here, never from systemRed/Orange/Green/Blue/Yellow or controlAccentColor.
import AppKit

enum UIToken {
    private static func dynamic(dark: (CGFloat, CGFloat, CGFloat), day: (CGFloat, CGFloat, CGFloat)) -> NSColor {
        NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            let c = isDark ? dark : day
            return NSColor(srgbRed: c.0, green: c.1, blue: c.2, alpha: 1)
        }
    }
    static let ok: NSColor = dynamic(dark: (0.352941, 0.85098, 0.729412), day: (0.054902, 0.478431, 0.392157)) // status.ok #5ad9ba / #0e7a64
    static let warn: NSColor = dynamic(dark: (0.917647, 0.756863, 0.482353), day: (0.541176, 0.352941, 0.0)) // status.warn #eac17b / #8a5a00
    static let crit: NSColor = dynamic(dark: (0.937255, 0.266667, 0.266667), day: (0.752941, 0.14902, 0.176471)) // status.crit #ef4444 / #c0262d
    static let critText: NSColor = dynamic(dark: (1.0, 0.372549, 0.372549), day: (0.752941, 0.14902, 0.176471)) // status.crit.text #ff5f5f / #c0262d
    static let info: NSColor = dynamic(dark: (0.623529, 0.823529, 1.0), day: (0.121569, 0.372549, 0.658824)) // info #9fd2ff / #1f5fa8
    static let star: NSColor = dynamic(dark: (0.831373, 0.72549, 0.580392), day: (0.478431, 0.352941, 0.180392)) // star #d4b994 / #7a5a2e
    static let ink1: NSColor = dynamic(dark: (0.913725, 0.929412, 0.941176), day: (0.113725, 0.129412, 0.14902)) // ink.1 #e9edf0 / #1d2126
    static let ink2: NSColor = dynamic(dark: (0.776471, 0.807843, 0.843137), day: (0.227451, 0.25098, 0.278431)) // ink.2 #c6ced7 / #3a4047
    static let ink3: NSColor = dynamic(dark: (0.529412, 0.576471, 0.619608), day: (0.356863, 0.392157, 0.427451)) // ink.3 #87939e / #5b646d
    static let inkKey: NSColor = dynamic(dark: (0.631373, 0.666667, 0.701961), day: (0.227451, 0.25098, 0.278431)) // ink.key #a1aab3 / #3a4047
    static let lineDim: NSColor = dynamic(dark: (0.345098, 0.403922, 0.45098), day: (0.788235, 0.807843, 0.831373)) // line.dim #586773 / #c9ced4
    static let hudInk: NSColor = dynamic(dark: (0.666667, 0.713725, 0.74902), day: (0.666667, 0.713725, 0.74902)) // hud.ink #aab6bf / #aab6bf
    static let markNow: NSColor = dynamic(dark: (0.498039, 0.941176, 0.839216), day: (0.058824, 0.611765, 0.501961)) // mark.now #7ff0d6 / #0f9c80
    /// D753: the wordmark and monochrome mark share the surface's TE finish ink.
    static func teWordmark(black: Bool) -> NSColor {
        let rgb: (CGFloat, CGFloat, CGFloat) = black ? (0.72549, 0.733333, 0.745098) : (0.168627, 0.172549, 0.176471)
        return NSColor(srgbRed: rgb.0, green: rgb.1, blue: rgb.2, alpha: 1)
    }
    /// Hint level normal: value ink.
    static var hintNormal: NSColor { ink2 }
    /// Hint level normal: label ink.
    static var hintNormalLabel: NSColor { ink3 }
    /// Hint level notice.
    static var hintNotice: NSColor { info }
    /// Hint level alert: text.
    static var hintAlert: NSColor { critText }
    /// Hint level alert: mark.
    static var hintAlertMark: NSColor { crit }
    /// Chart series: maker accents and neutral hues, never status hues (STANDARD 3, rule 2).
    static let chartSeries: [NSColor] = [NSColor(srgbRed: 0.415686, green: 0.658824, blue: 1.0, alpha: 1), NSColor(srgbRed: 0.752941, green: 0.54902, blue: 1.0, alpha: 1), NSColor(srgbRed: 0.521569, green: 0.580392, blue: 0.643137, alpha: 1), NSColor(srgbRed: 0.65098, green: 0.862745, blue: 1.0, alpha: 1), NSColor(srgbRed: 0.854902, green: 0.4, blue: 0.760784, alpha: 1), NSColor(srgbRed: 0.709804, green: 0.839216, blue: 0.352941, alpha: 1)]
}
