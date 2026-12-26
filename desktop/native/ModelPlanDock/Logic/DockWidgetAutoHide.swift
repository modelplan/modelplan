// SPDX-License-Identifier: MIT
// Reference: Pulse PanelPointerWatcher (0.15 s pointer sampler), PanelIntent.notchDwell / ringClickGuard and the
// existing DockVisibilityState port. Deviations: our numbers win (wake 150 ms, leave 500 ms, arrival guard 300 ms,
// 6 pt strip, 20 pt wake zone, D26 section 14); the machine below is the existing DockVisibilityState, extended with a
// reverse window, an other-surface protection and the widget availability and motion rules. No window, no timers.
import Foundation
import CoreGraphics

extension DockSliverParameters {
    /// D26 section 14: the collapsed widget is a 6 pt strip at every widget size, as tall as the widget, in a 20 pt wake zone.
    public static let widgetStrip = DockSliverParameters(visibleThickness: DockWidgetSpec.stripThicknessPt, visibleLength: .fullSpan,
        trackingDepth: DockWidgetSpec.wakeDepthPt, sizeScales: .init(small: 1, medium: 1, large: 1))
}

/// D835: auto-hide is off by default. It exists only while the widget is on an edge (never while floating).
public struct DockWidgetAutoHideSettings: Codable, Equatable, Sendable {
    public var enabled = false
    public init(enabled: Bool = false) { self.enabled = enabled }
}

public enum DockWidgetAutoHide {
    public enum Availability: Equatable, Sendable {
        public enum Reason: Equatable, Sendable { case floating }
        case available, unavailable(Reason)
    }
    public static func availability(for place: DockWidgetPlace) -> Availability {
        place.edge == .floating ? .unavailable(.floating) : .available
    }
    /// Maps the world into the existing visibility input. Full screen and a system Dock (or another display) on the
    /// widget's edge suppress the widget and the strip; the Glance or Deck being open protects it from collapsing.
    public static func presence(settings: DockWidgetAutoHideSettings, place: DockWidgetPlace, frame: CGRect,
                                display: DockDisplayArea, displays: [DockDisplayArea],
                                fullscreen: Bool, otherSurfaceOpen: Bool) -> DockPresence {
        var p = DockPresence()
        p.autoHide = settings.enabled && availability(for: place) == .available
        p.allowedOverFullscreen = !fullscreen
        p.outerEdge = DockWidgetGeometry.isOuterEdge(place.edge, frame: frame, on: display, displays: displays)
            && !DockWidgetGeometry.systemDockTakesEdge(place.edge, on: display)
        p.otherSurfaceOpen = otherSurfaceOpen
        return p
    }
}

/// The strip is a Tab stop (Enter or Space wakes the widget and gives the top key focus), only while it is shown.
public enum DockWidgetStripKeyboard {
    public enum Key: Equatable, Sendable { case enter, space, other }
    public struct Activation: Equatable, Sendable {
        public let intent: DockVisibilityIntent, focusTopKey: Bool
        public init(intent: DockVisibilityIntent, focusTopKey: Bool) { self.intent = intent; self.focusTopKey = focusTopKey }
    }
    public static func isTabStop(surface: DockSurfaceState, place: DockWidgetPlace) -> Bool {
        isTabStop(surface: surface, floating: place.edge == .floating)
    }
    public static func activate(_ key: Key, surface: DockSurfaceState, place: DockWidgetPlace) -> Activation? {
        activate(key, surface: surface, floating: place.edge == .floating)
    }
    /// The same rules for a host whose widget can also sit on the top or bottom edge, which `DockWidgetPlace` has no case for.
    public static func isTabStop(surface: DockSurfaceState, floating: Bool) -> Bool { !floating && surface == .sliver }
    public static func activate(_ key: Key, surface: DockSurfaceState, floating: Bool) -> Activation? {
        guard isTabStop(surface: surface, floating: floating), key == .enter || key == .space else { return nil }
        return Activation(intent: .reveal, focusTopKey: true)
    }
}

/// Reveal 160 ms (ease-out, 14 pt slide), collapse 120 ms (ease-in). Linear progress in time; the view applies the
/// curve. A reversal in the middle continues from the current progress, so nothing jumps. The only deadline is the end
/// of the running transition and it is replaced by every retarget (generation).
public struct DockWidgetStripMotion: Sendable {
    public private(set) var progress: Double
    public private(set) var shown: Bool
    public private(set) var generation: UInt = 0
    private var lastTime: TimeInterval?
    public init(shown: Bool) { self.shown = shown; progress = shown ? 1 : 0 }
    public mutating func advance(to now: TimeInterval) throws {
        guard now.isFinite, lastTime.map({ now >= $0 }) ?? true else { throw DockLogicError.invalidTime }
        if let last = lastTime {
            let dt = now - last
            progress = shown ? min(1, progress + dt / DockWidgetSpec.revealDuration) : max(0, progress - dt / DockWidgetSpec.collapseDuration)
        }
        lastTime = now
    }
    public mutating func setShown(_ target: Bool, at now: TimeInterval) throws {
        try advance(to: now)
        if target != shown { shown = target; generation &+= 1 }
    }
    public var slideOffset: CGFloat { CGFloat(1 - progress) * DockWidgetSpec.slidePt }
    public var isSettled: Bool { shown ? progress >= 1 : progress <= 0 }
    public var nextDeadline: TimeInterval? {
        guard let t = lastTime, !isSettled else { return nil }
        return t + (shown ? (1 - progress) * DockWidgetSpec.revealDuration : progress * DockWidgetSpec.collapseDuration)
    }
}
