// SPDX-License-Identifier: MIT
import Foundation

/// Issue #4289: the one calendar for the app's figures and dates. The engine counts days of the Gregorian calendar, and the
/// app's own month and weekday names are Gregorian, so the Mac's calendar setting (Buddhist, Hebrew, Islamic, Persian)
/// must not number the years and months. The Mac still decides the time zone, with its changes, and the first weekday.
/// A date that a system formatter writes stays with the Mac.
public extension Calendar {
    static var modelPlan: Calendar {
        var calendar = modelPlan(of: .current)
        calendar.timeZone = .autoupdatingCurrent
        return calendar
    }

    /// The same calendar for another one: its time zone and first weekday, never its years and months.
    static func modelPlan(of mac: Calendar) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = mac.timeZone
        calendar.firstWeekday = mac.firstWeekday
        return calendar
    }
}
