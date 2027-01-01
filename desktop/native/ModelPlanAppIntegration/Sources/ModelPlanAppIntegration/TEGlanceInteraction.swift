// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation

/// What the pointer or the keyboard can act on in the native Glance.
enum TEGlanceTarget: Hashable {
    case alertsKey, panelKey
    /// A row of quotas, by what it stands for.
    case row(String)
    /// The subscription the conclusion speaks of.
    case conclusion
    /// An alert, by the id of its unread record.
    case alert(String)
}

enum TEGlanceAction: Equatable {
    case route(TEEntry)
    /// Opens the alerts, or closes them and marks as read what was unread when they opened.
    case toggleAlerts
    case viewUpdate(UUID)
    /// Settings, on the subscriptions, even when another tool awaits consent.
    case manageSubscriptions
    /// First run or Settings, depending on which tools await consent.
    case addSubscription
    /// The Deck, on what this tool would read.
    case reviewConsent(tool: String)
}

/// Presses, hover and the keyboard inside the native Glance (first written for #1887), as a value: no AppKit, no clock.
/// `TEGlanceWindow` keeps the opening, the pull, the click away, ⌘↩, ⌘W and the close on sleep.
struct TEGlanceInteraction: Equatable {
    struct Control: Equatable {
        let target: TEGlanceTarget
        let action: TEGlanceAction
    }
    enum Key { case tab, backTab, space, enter }

    /// D26 7.2: a press that moved further than this is a drag and no longer opens a row.
    static let slop: CGFloat = 4

    private struct Press: Equatable {
        let control: Control
        let start: CGPoint
        var inside = true
    }

    /// In Tab order. What only shows a state, such as a row that is being read, is not here.
    private(set) var controls: [Control] = []
    /// Input counts only while the Glance is fully open.
    private(set) var enabled = false
    private(set) var hovered: TEGlanceTarget?
    /// Set by the keyboard alone: a click leaves no focus ring behind.
    private(set) var focused: TEGlanceTarget?
    private var press: Press?

    /// What is drawn as held down.
    var pressed: TEGlanceTarget? { press.flatMap { $0.inside ? $0.control.target : nil } }
    var isPressing: Bool { press != nil }

    /// New rows: whatever is gone, or does something else now, loses its press, hover and focus.
    mutating func show(_ next: [Control]) {
        if let press, !next.contains(press.control) { self.press = nil }
        if let hovered, !next.contains(where: { $0.target == hovered }) { self.hovered = nil }
        if let focused, !next.contains(where: { $0.target == focused }) { self.focused = nil }
        controls = next
    }

    mutating func setEnabled(_ value: Bool) {
        guard value != enabled else { return }
        self = TEGlanceInteraction(controls: controls, enabled: value)
    }

    init() {}
    private init(controls: [Control], enabled: Bool) {
        self.controls = controls
        self.enabled = enabled
    }

    // MARK: Pointer

    mutating func hover(_ target: TEGlanceTarget?) {
        hovered = enabled ? control(target)?.target : nil
    }

    mutating func down(_ target: TEGlanceTarget?, at point: CGPoint, primary: Bool = true) {
        // Another button while one is held ends the press.
        press = nil
        guard primary, enabled, let control = control(target) else { return }
        press = Press(control: control, start: point)
    }

    /// Sliding off Full panel cancels the press, even if the pointer comes back.
    mutating func drag(_ target: TEGlanceTarget?, to point: CGPoint) {
        guard var current = press else { return }
        if current.control.target == .panelKey, target != .panelKey {
            press = nil
            return
        }
        if !current.control.target.isKey, Self.isDrag(from: current.start, to: point) {
            press = nil
            return
        }
        current.inside = target == current.control.target
        press = current
    }

    /// The action of a press that ends where it began.
    mutating func up(_ target: TEGlanceTarget?, at point: CGPoint) -> TEGlanceAction? {
        drag(target, to: point)
        defer { press = nil }
        guard enabled, let press, press.inside else { return nil }
        return press.control.action
    }

    /// The pull took the pointer, or the window lost the keys: nothing happens on release. True when a press ended.
    @discardableResult mutating func cancelPress() -> Bool {
        defer { press = nil }
        return press != nil
    }

    // MARK: Keyboard

    mutating func key(_ key: Key, isRepeat: Bool = false) -> TEGlanceAction? {
        guard enabled, press == nil, !controls.isEmpty else { return nil }
        let at = focused.flatMap { target in controls.firstIndex { $0.target == target } }
        switch key {
        case .space, .enter:
            // The repeat of a key that is held presses nothing again. Enter without a focus is the panel key's.
            guard !isRepeat else { return nil }
            return at.map { controls[$0].action } ?? (key == .enter ? control(.panelKey)?.action : nil)
        case .tab:
            focused = controls[at.map { ($0 + 1) % controls.count } ?? 0].target
        case .backTab:
            focused = controls[((at ?? 0) + controls.count - 1) % controls.count].target
        }
        return nil
    }

    private func control(_ target: TEGlanceTarget?) -> Control? {
        controls.first { $0.target == target }
    }

    private static func isDrag(from start: CGPoint, to point: CGPoint) -> Bool {
        abs(point.x - start.x) > slop || abs(point.y - start.y) > slop
    }
}

extension TEGlanceTarget {
    var isKey: Bool { self == .alertsKey || self == .panelKey }
    var isAlert: Bool { if case .alert = self { return true } else { return false } }
}
