// SPDX-License-Identifier: MIT
import AppKit

@MainActor final class StaticDockContainer: NSView { override var isFlipped: Bool { true } }
/// Empty-state copy must not swallow the neutral Dock's background grab area.
@MainActor final class StaticDockStatusLabel: NSTextField {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

@MainActor final class DockIgnitionButton: DockPlaceButton {
    var onHelpFocusChanged: (() -> Void)?
    private var keyboardFocused = false
    private var assistiveFocused = false
    private var hovered = false, pressed = false
    private var hoverArea: NSTrackingArea?
    enum Pose: Equatable { case resting, raised, pressed }
    var poseForChecks: Pose { pose }
    private var pose: Pose {
        guard isEnabled else { return .resting }
        if pressed { return .pressed }
        return hovered || keyboardFocused ? .raised : .resting
    }
    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let hoverArea { removeTrackingArea(hoverArea) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self)
        addTrackingArea(area); hoverArea = area
    }
    // G3-62: the key is its own view, so the widget's pointer tracking never sees the pointer leave it; without
    // this the key's tip stayed up after the pointer had gone.
    override func mouseEntered(with event: NSEvent) { hovered = true; onHelpFocusChanged?() }
    /// The Space that woke the strip may still be held when focus arrives here: its repeats must not press this key.
    override func keyDown(with event: NSEvent) { if !event.isARepeat { super.keyDown(with: event) } }
    override func mouseExited(with event: NSEvent) { hovered = false; onHelpFocusChanged?() }
    override func highlight(_ flag: Bool) { super.highlight(flag); pressed = flag }

    private var canPresentHelp: Bool { isEnabled && !isHiddenOrHasHiddenAncestor && !bounds.isEmpty }
    var hasHelpFocus: Bool { canPresentHelp && (keyboardFocused || assistiveFocused) }

    override func becomeFirstResponder() -> Bool {
        guard super.becomeFirstResponder() else { return false }
        updateHelpFocus(keyboard: canPresentHelp)
        return true
    }

    override func resignFirstResponder() -> Bool {
        guard super.resignFirstResponder() else { return false }
        updateHelpFocus(keyboard: false)
        return true
    }

    override func setAccessibilityFocused(_ focused: Bool) {
        super.setAccessibilityFocused(focused)
        updateHelpFocus(assistive: focused && canPresentHelp)
    }

    override func viewDidHide() {
        clearHelpFocus()
        super.viewDidHide()
    }

    func clearHelpFocus() {
        setAccessibilityHelp(nil)
        updateHelpFocus(keyboard: false, assistive: false)
    }

    private func updateHelpFocus(keyboard: Bool? = nil, assistive: Bool? = nil) {
        let wasFocused = keyboardFocused || assistiveFocused
        if let keyboard { keyboardFocused = keyboard }
        if let assistive { assistiveFocused = assistive }
        if wasFocused != (keyboardFocused || assistiveFocused) { onHelpFocusChanged?() }
    }
}
