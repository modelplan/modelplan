// SPDX-License-Identifier: MIT
import Foundation

/// b8-owner-13 / D500 (owner, 2026-11-30): a chosen cockpit size larger than the screen can hold is drawn smaller, and the
/// control must not claim a size that is not drawn. The row shows the actual size next to the choice:
/// "100 % (96 % on this screen)" / "100 %（此屏实际 96 %）", and the same for Auto.
public enum SettingsCockpitSizeText {
    /// The size an option stands for, in percent (Auto is 100).
    public static func nominalPercent(_ raw: String) -> Int? { raw == "automatic" ? 100 : Int(raw) }
    /// The option's title; `actual` is the percent really drawn on this screen (nil when unknown).
    public static func title(raw: String, actual: Int?, language: SettingsLanguage) -> String {
        let base = SettingsWords.option(raw, key: .cockpitSize, language: language)
        guard let nominal = nominalPercent(raw), let actual, actual < nominal else { return base }
        return language == .english ? "\(base) (\(actual) % on this screen)" : "\(base)（此屏实际 \(actual) %）"
    }
}
