// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanSettings
import ModelPlanTEShell

/// System text and separators for hosted rows, with AppKit handling each control.
@MainActor final class TEHostedLook: SettingsHostedLook {
    let finish: TEWindowFrame.Finish
    var keepsSystemControls: Bool { true }
    init(finish: TEWindowFrame.Finish) { self.finish = finish }

    func font(_ role: SettingsHostedText) -> NSFont {
        switch role {
        case .name: return .systemFont(ofSize: NSFont.systemFontSize)
        case .note, .muted: return .systemFont(ofSize: NSFont.smallSystemFontSize)
        case .heading: return .systemFont(ofSize: NSFont.smallSystemFontSize, weight: .semibold)
        }
    }

    func color(_ role: SettingsHostedText) -> NSColor {
        switch role {
        case .name: return .labelColor
        case .note, .heading: return .secondaryLabelColor
        case .muted: return .tertiaryLabelColor
        }
    }

    func keySize(_ title: String, narrow: Bool) -> NSSize {
        NSButton(title: title, target: nil, action: nil).intrinsicContentSize
    }
    func switchSize(_ labels: [String]) -> NSSize {
        NSSegmentedControl(labels: labels, trackingMode: .selectOne, target: nil, action: nil).intrinsicContentSize
    }
    func popupSize(_ title: String) -> NSSize {
        let popup = NSPopUpButton(frame: .zero, pullsDown: false)
        popup.addItem(withTitle: title)
        return popup.intrinsicContentSize
    }

    func drawKey(_ title: String, in bounds: NSRect, pressed: Bool, enabled: Bool, focused: Bool) {}
    func drawSwitch(_ labels: [String], selected: Int, in bounds: NSRect, enabled: Bool, focused: Bool) {}
    func drawPopup(_ title: String, in bounds: NSRect, pressed: Bool, enabled: Bool, focused: Bool) {}
    func drawField(in bounds: NSRect) {}
    func drawGroupLine(in bounds: NSRect) {
        NSColor.separatorColor.setFill()
        NSRect(x: bounds.minX, y: bounds.minY + 1, width: bounds.width, height: 1).fill()
    }
}
