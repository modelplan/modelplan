// SPDX-License-Identifier: MIT
import Foundation

/// D514 (owner 2026-11-30): the run-out estimate is said once per surface, one form per role, one colour. This is the one
/// native formatter; the cockpit page takes the same words from `desktop/cockpit/study/rocket-r1/strings/run-out-words.js`, and
/// `desktop/tests/shared/run-out-wording.json` holds both to the same cases.
///   relative  a weekly row, an alert sentence:  "预计 20h35 后用完" / "est. out in 20h35"  (worded like "1d17h 后重置")
///   clock     接下来 and the calendar:          "明天 09:00 预计用完" / "Tomorrow 09:00 est. run-out"
///   short / narrow: the relative form squeezed for a single line or a narrow cell.
/// The word is 预计, never the older word for "estimated". A run-out is shown only when it falls before the window's reset (the producers
/// of `runOutTimes` and `DockCardAlertRule` already drop one that does not).
public enum RunOutWording {
    /// D519: red TEXT under 18 px (4.5:1 on the card). Bars, rings and the lamp keep #ef4444. Pinned by the shared fixture `textColour`.
    public static let textHex = "#ff5f5f"
    public static let textRGB: (red: Double, green: Double, blue: Double) = (1.0, 95.0 / 255.0, 95.0 / 255.0)
    /// The one colour of a run-out estimate: the red status ink, on every surface and in every state of the window.
    public static let tone: DockQuotaStatus = .critical
    public static func relative(_ duration: String, english: Bool) -> String { english ? "est. out in \(duration)" : "预计 \(duration) 后用完" }
    /// The single-line form is the relative form (D519): one wording, narrow only in narrow cells.
    public static func short(_ duration: String, english: Bool) -> String { relative(duration, english: english) }
    public static func narrow(_ duration: String, english: Bool) -> String { english ? "out \(duration)" : "\(duration)用完" }
    /// `stamp` is an already formatted time of day: "09:00", "明天 09:00", "Tomorrow 09:00", "周三 05:42".
    public static func clock(_ stamp: String, english: Bool) -> String { english ? "\(stamp) est. run-out" : "\(stamp) 预计用完" }
}
