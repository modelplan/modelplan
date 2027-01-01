// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCockpitWeb
import QuartzCore

/// A clear window that never takes the keyboard, on every Space and over a full-screen app.
@MainActor final class ModelsLaunchPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
    // AppKit would move a display-sized window below the menu bar.
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    init(frame: NSRect, content: NSView) {
        super.init(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isReleasedWhenClosed = false
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        animationBehavior = .none
        hidesOnDeactivate = false
        isExcludedFromWindowsMenu = true
        level = ModelsLaunchOverlay.level
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        contentView = content
    }
}

@MainActor private final class ModelsLaunchHitView: NSView {
    var onPress: ((ModelsLaunchPress) -> Void)?
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseDown(with event: NSEvent) { onPress?(.down) }
    override func mouseUp(with event: NSEvent) { onPress?(.up) }
}

/// The picture always lets clicks through. The settled chart uses a separate nonactivating
/// panel to receive a complete gesture, including a release outside the chart.
@MainActor final class ModelsLaunchOverlay: NSObject {
    /// Above the cockpit and the quota widget.
    static let level = CockpitFieldPanel.level

    let picture: ModelsLaunchPanel
    let hit: ModelsLaunchPanel
    private let initialTarget: Bool
    var onFrame: (() -> Void)?
    private var link: CADisplayLink?

    init(display: NSRect, content: NSView, target: NSRect, onPress: @escaping (ModelsLaunchPress) -> Void) {
        initialTarget = !target.isEmpty
        picture = ModelsLaunchPanel(frame: display, content: content)
        hit = Self.makeHit(target, onPress)
        super.init()
        picture.ignoresMouseEvents = true
    }

    private static func makeHit(_ target: NSRect, _ onPress: @escaping (ModelsLaunchPress) -> Void) -> ModelsLaunchPanel {
        let view = ModelsLaunchHitView()
        view.onPress = onPress
        let hit = ModelsLaunchPanel(frame: target, content: view)
        // A clear window passes clicks through unless this is set; the trace of colour gives WindowServer a region.
        hit.ignoresMouseEvents = false
        hit.backgroundColor = NSColor.black.withAlphaComponent(0.01)
        // A press on the rockets is not a press outside the cockpit, which would close it.
        hit.identifier = CockpitWindowController.fieldWindowIdentifier
        return hit
    }

    func receiveGestures(for flight: ModelsFlight) {
        hit.setFrame(picture.frame, display: false)
        hit.contentView = ModelsChartInput(frame: hit.contentViewRect(forFrameRect: hit.frame), flight: flight)
        hit.acceptsMouseMovedEvents = true
        hit.orderFrontRegardless()
        flight.hover(hit.mouseLocationOutsideOfEventStream)
    }

    func stopGestures() {
        hit.orderOut(nil)
        hit.contentView = nil
    }

    func show() {
        picture.orderFrontRegardless()
        if initialTarget { hit.orderFrontRegardless() }
        // The link retains its target until it is invalidated in close().
        link = picture.contentView?.displayLink(target: self, selector: #selector(frame(_:)))
        link?.add(to: .main, forMode: .common)
    }

    @objc private func frame(_ sender: CADisplayLink) { onFrame?() }

    func close() {
        link?.invalidate()
        link = nil
        onFrame = nil
        hit.close()
        picture.close()
        // The content view belongs to the caller, who may show it again.
        picture.contentView = nil
    }
}

@MainActor private final class ModelsChartInput: NSView {
    private weak var flight: ModelsFlight?
    private var start: NSPoint?

    init(frame: NSRect, flight: ModelsFlight) {
        self.flight = flight
        super.init(frame: NSRect(origin: .zero, size: frame.size))
        addTrackingArea(NSTrackingArea(rect: bounds, options: [.activeAlways, .mouseMoved, .mouseEnteredAndExited],
                                      owner: self, userInfo: nil))
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
    override func mouseEntered(with event: NSEvent) { flight?.hover(event.locationInWindow) }
    override func mouseMoved(with event: NSEvent) { flight?.hover(event.locationInWindow) }
    override func mouseExited(with event: NSEvent) { flight?.hover(nil) }
    override func mouseDown(with event: NSEvent) { start = event.locationInWindow }
    override func mouseDragged(with event: NSEvent) {
        start = nil
        flight?.hover(event.locationInWindow)
    }
    override func mouseUp(with event: NSEvent) {
        defer { start = nil }
        guard let start, bounds.contains(event.locationInWindow) else { return }
        flight?.click(from: start, to: event.locationInWindow)
    }
}
