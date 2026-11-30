// SPDX-License-Identifier: MIT
import Foundation

/// D514 (owner 2026-11-30): the run-out estimate is said once per surface, one form per role, one colour. This is the one
/// native formatter; the cockpit page takes the same words from `desktop/cockpit/study/rocket-r1/strings/run-out-words.js`, and
/// `desktop/tests/shared/run-out-wording.json` holds both to the same cases.
///   relative  a weekly row, an alert sentence:  "约 20h35 后用完" / "out in ~20h35"  (worded like "1d17h 后重置")
///   clock     接下来 and the calendar:          "明天 09:00 预计用完" / "Tomorrow 09:00 est. run-out"
///   short / narrow: the relative form squeezed for a single line or a narrow cell.
/// The word is 预计, never the older word for "estimated". A run-out is shown only when it falls before the window's reset (the producers
/// of `runOutTimes` and `DockCardAlertRule` already drop one that does not).
public enum RunOutWording {
    /// The one colour of a run-out estimate: the red status ink, on every surface and in every state of the window.
    public static let tone: DockQuotaStatus = .critical
    public static func relative(_ duration: String, english: Bool) -> String { english ? "out in ~\(duration)" : "约 \(duration) 后用完" }
    public static func short(_ duration: String, english: Bool) -> String { english ? "out ~\(duration)" : "约\(duration)后用完" }
    public static func narrow(_ duration: String, english: Bool) -> String { english ? "out \(duration)" : "\(duration)完" }
    /// `stamp` is an already formatted time of day: "09:00", "明天 09:00", "Tomorrow 09:00", "周三 05:42".
    public static func clock(_ stamp: String, english: Bool) -> String { english ? "\(stamp) est. run-out" : "\(stamp) 预计用完" }
}
