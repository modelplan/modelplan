// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCockpitWeb
import ModelPlanSettings

/// Translate the TE appearance preference to the Deck skin. All three surfaces resolve that skin through `teTheme`.
enum TEAppearanceRule {
    static func deckSkin(_ appearance: SettingsTheme) -> CockpitAppearance.Skin {
        switch appearance {
        case .day: return .teSilver
        case .night: return .teBlack
        case .system: return .teSystem
        }
    }
    static func isDark(_ appearance: SettingsTheme, systemIsDark: @autoclosure () -> Bool) -> Bool {
        deckSkin(appearance).teTheme(systemIsDark: systemIsDark()) == .night
    }
    static func systemIsDark(_ appearance: NSAppearance) -> Bool {
        appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua
    }
    /// Glance's body finish: black when dark, silver when light. Without settings yet it follows macOS (`.system`).
    static func glanceFinish(_ preferences: SettingsPreferences?, systemIsDark: @autoclosure () -> Bool) -> TEGlanceFinish {
        let appearance: SettingsTheme = preferences?.te.appearance ?? .system
        return glanceFinish(appearance, systemIsDark: systemIsDark())
    }
    static func glanceFinish(_ appearance: SettingsTheme, systemIsDark: @autoclosure () -> Bool) -> TEGlanceFinish {
        isDark(appearance, systemIsDark: systemIsDark()) ? .black : .silver
    }
}
