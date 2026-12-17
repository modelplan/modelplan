// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings

/// The one rule for how the TE appearance setting (`te.appearance`) picks day or night on a native surface: day is
/// light, night is dark, system follows macOS. The widget and Glance both read it here. The Deck gets the same result
/// through `deckSkin` (day is silver, night is black, system is the page's own follow of macOS). The settings skin
/// (teSilver / teBlack) is not read: the Deck ignores it while it draws the TE deck, so no surface may disagree.
enum TEAppearanceRule {
    static func isDark(_ appearance: SettingsTheme, systemIsDark: @autoclosure () -> Bool) -> Bool {
        switch appearance {
        case .day: return false
        case .night: return true
        case .system: return systemIsDark()
        }
    }
    static func systemIsDark(_ appearance: NSAppearance) -> Bool {
        appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
    }
    /// Glance's body finish: black when dark, silver when light. Without settings yet it follows macOS (`.system`).
    static func glanceFinish(_ preferences: SettingsPreferences?, systemIsDark: @autoclosure () -> Bool) -> TEGlanceFinish {
        isDark(preferences?.te.appearance ?? .system, systemIsDark: systemIsDark()) ? .black : .silver
    }
}
