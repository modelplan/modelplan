// SPDX-License-Identifier: MIT
import AppKit

/// The widget key holds the place cue from mouse down until release or cancellation.
@MainActor class DockPlaceButton: NSButton {
    private weak var host: StaticDockPreviewHost?
    private var trackingPlace = false

    func bindPlacePress(to host: StaticDockPreviewHost) {
        self.host = host
    }

    func setEntryEnabled(_ enabled: Bool) {
        isEnabled = enabled
        if !enabled { cancelPlacePress() }
    }

    func place(in rect: CGRect?) {
        isHidden = rect == nil
        if isHidden { cancelPlacePress() }
        if let rect { frame = rect }
    }

    override func mouseDown(with event: NSEvent) {
        guard isEnabled, let host, host.offersFreeFloat, let press = host.teWidgetPlacePress else {
            super.mouseDown(with: event)
            return
        }
        let point = host.ignitionScreenFrame.map { CGPoint(x: $0.midX, y: $0.midY) } ?? NSEvent.mouseLocation
        press(point)
        trackingPlace = true
        highlight(true)
    }

    override func mouseDragged(with event: NSEvent) {
        guard trackingPlace else { super.mouseDragged(with: event); return }
        if !bounds.contains(convert(event.locationInWindow, from: nil)) { cancelPlacePress() }
    }

    override func mouseUp(with event: NSEvent) {
        guard trackingPlace else { super.mouseUp(with: event); return }
        guard isEnabled, bounds.contains(convert(event.locationInWindow, from: nil)) else { cancelPlacePress(); return }
        trackingPlace = false
        highlight(false)
        performClick(nil)
    }

    private func cancelPlacePress() {
        guard trackingPlace else { return }
        trackingPlace = false
        highlight(false)
        host?.teWidgetPlacePress?(nil)
    }

    override func cancelOperation(_ sender: Any?) {
        if trackingPlace { cancelPlacePress() } else { super.cancelOperation(sender) }
    }

    override func viewWillMove(toWindow newWindow: NSWindow?) {
        cancelPlacePress()
        super.viewWillMove(toWindow: newWindow)
    }
}
