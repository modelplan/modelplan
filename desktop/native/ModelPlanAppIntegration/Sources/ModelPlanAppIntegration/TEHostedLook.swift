// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanTEShell

/// #3151: the window's faces, given to the views it hosts from the former window.
@MainActor final class TEHostedLook: SettingsHostedLook {
    let finish: TEWindowFrame.Finish
    var keepsSystemControls: Bool { !TEWindowLook.isDrawn }
    init(finish: TEWindowFrame.Finish) { self.finish = finish }

    private static func role(_ role: SettingsHostedText) -> TEWindowFrame.HostedText {
        switch role {
        case .name: return .name
        case .note: return .note
        case .muted: return .muted
        case .heading: return .heading
        }
    }

    func font(_ role: SettingsHostedText) -> NSFont { TEWindowFrame.hostedFont(Self.role(role)) }
    func color(_ role: SettingsHostedText) -> NSColor { TEWindowFrame.hostedColor(Self.role(role), finish: finish) }
    func keySize(_ title: String, narrow: Bool) -> NSSize { TEWindowFrame.hostedKeySize(title, narrow: narrow, finish: finish) }
    func drawKey(_ title: String, in bounds: NSRect, pressed: Bool, enabled: Bool, focused: Bool) {
        TEWindowFrame.drawHostedKey(title, in: bounds, pressed: pressed, enabled: enabled, focused: focused, finish: finish)
    }
    func switchSize(_ labels: [String]) -> NSSize { TEWindowFrame.hostedSwitchSize(labels) }
    func drawSwitch(_ labels: [String], selected: Int, in bounds: NSRect, enabled: Bool, focused: Bool) {
        TEWindowFrame.drawHostedSwitch(labels, selected: selected, in: bounds, enabled: enabled, focused: focused, finish: finish)
    }
    func popupSize(_ title: String) -> NSSize { TEWindowFrame.hostedPopupSize(title, finish: finish) }
    func drawPopup(_ title: String, in bounds: NSRect, pressed: Bool, enabled: Bool, focused: Bool) {
        TEWindowFrame.drawHostedPopup(title, in: bounds, pressed: pressed, enabled: enabled, focused: focused, finish: finish)
    }
    func drawField(in bounds: NSRect) { TEWindowFrame.drawHostedField(in: bounds, finish: finish) }
    func drawGroupLine(in bounds: NSRect) { TEWindowFrame.drawHostedGroupLine(in: bounds, finish: finish) }
}
