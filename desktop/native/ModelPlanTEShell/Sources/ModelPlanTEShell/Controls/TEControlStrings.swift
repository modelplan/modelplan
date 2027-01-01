// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanShellInterface
import enum ModelPlanWire.WireCatalogue

/// The screen-reader text of the knob and the lever (addendum §2 键盘与读屏): one string table, English and Chinese.
/// The knob is one adjustable control with five levels; it speaks only when the level changes ("Preview XH, current H"),
/// never a running angle.
public enum TEControlStrings {
  public enum Language: Sendable { case en, zh }

  public struct Entry: Equatable, Sendable {
    public let en: String
    public let zh: String
    public func text(_ lang: Language) -> String { lang == .en ? en : zh }
  }

  private static func localized(_ message: (String) -> String) -> Entry {
    Entry(en: message("en"), zh: message("zh-CN"))
  }

  /// Every string the controls speak, by key.
  public static let table: [String: Entry] = [
    "knob.label": Entry(en: "Tier knob", zh: "档位旋钮"),
    "knob.current": Entry(en: "Current %@", zh: "当前 %@"),
    "knob.preview": Entry(en: "Preview %@, current %@", zh: "预演 %@，当前 %@"),
    "knob.recommended": Entry(en: "Recommended ★%@", zh: "推荐档 ★%@"),
    "knob.previewRecommended": Entry(en: "Preview %@, recommended ★%@", zh: "预演 %@，推荐 ★%@"),
    "knob.previewUnknown": Entry(en: "Preview %@", zh: "预演 %@"),
    "knob.unknown": Entry(en: "Current tier unknown", zh: "当前档未知"),
    "knob.locked": Entry(en: "Shown after you allow reading", zh: "同意读取后才显示"),
    "level.L": Entry(en: "Low", zh: "低"),
    "level.M": Entry(en: "Medium", zh: "中"),
    "level.H": Entry(en: "High", zh: "高"),
    "level.XH": Entry(en: "XHigh", zh: "超高"),
    "level.MAX": Entry(en: "Max", zh: "最高"),
    "lever.label": Entry(en: "Time range", zh: "时间范围"),
    "lever.0": Entry(en: "Today", zh: "今天"),
    "lever.1": Entry(en: "7d", zh: "7天"),
    "lever.2": Entry(en: "30d", zh: "30天"),
    "key.moreModels": Entry(en: "More models", zh: "更多模型"),
    "launch.label": localized({ WireCatalogue.sentence("launch.control", locale: $0)! }),
    "launch.preparing": localized({ WireCatalogue.sentence("launch.preparing", locale: $0)! }),
    "launch.waiting": localized({ WireCatalogue.sentence("launch.ready", locale: $0)! }),
    "launch.skip": localized({ WireCatalogue.sentence("launch.skipFlight", locale: $0)! }),
    "launch.return": localized({ WireCatalogue.sentence("launch.returnToDeck", locale: $0)! }),
    "launch.cancel": localized({ WireCatalogue.sentence("launch.cancel", locale: $0)! }),
  ]

  public static func text(_ key: String, _ lang: Language) -> String {
    table[key]?.text(lang) ?? key
  }

  public static func knobLabel(_ lang: Language) -> String { text("knob.label", lang) }

  /// The knob's accessibility value: the current level, or the preview and the current one.
  public static func knobValue(shown: TEEffortLevel, real: TEEffortLevel, enabled: Bool, _ lang: Language,
                               currentKnown: Bool = true, recommended: TEEffortLevel? = nil) -> String {
    guard enabled else { return text("knob.locked", lang) }
    if !currentKnown {
      if let recommended {
        return shown == recommended ? String(format: text("knob.recommended", lang), recommended.code)
          : String(format: text("knob.previewRecommended", lang), shown.code, recommended.code)
      }
      return shown == real ? text("knob.unknown", lang) : String(format: text("knob.previewUnknown", lang), shown.code)
    }
    if shown == real { return String(format: text("knob.current", lang), real.code) }
    return String(format: text("knob.preview", lang), shown.code, real.code)
  }

  /// The level's spoken name ("XH · XHigh").
  public static func levelName(_ level: TEEffortLevel, _ lang: Language) -> String { text("level." + level.code, lang) }

  /// The spoken name of the More key when its print is blank (it has no legend while disabled).
  public static func moreModelsLabel(_ lang: Language) -> String { text("key.moreModels", lang) }

  public static func leverLabel(_ lang: Language) -> String { text("lever.label", lang) }

  public static func leverValue(_ index: Int, _ lang: Language) -> String { text("lever.\(index)", lang) }

  /// The knob part while it is the launch button (#4273).
  public static func launchLabel(_ lang: Language) -> String { text("launch.label", lang) }

  public static func launchValue(_ display: HardwareLaunchDisplayState, _ lang: Language) -> String {
    let key: String = switch display {
    case .normal, .preparing: "launch.preparing"
    case .waiting: "launch.waiting"
    case .skip: "launch.skip"
    case .back: "launch.return"
    case .three, .two, .one: "launch.cancel"
    }
    return text(key, lang)
  }

  /// What a knob event announces, if anything: only a level change speaks.
  public static func announcement(for event: TEKnobEvent, knob: TEKnobMachine, _ lang: Language) -> String? {
    guard case .shown = event else { return nil }
    return knobValue(shown: knob.shown, real: knob.real, enabled: knob.enabled, lang)
  }
}
