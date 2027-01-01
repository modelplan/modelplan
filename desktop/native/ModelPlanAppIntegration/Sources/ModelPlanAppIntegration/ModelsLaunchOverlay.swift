// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCockpitWeb
import QuartzCore

/// A clear window on every Space. Only an explicit click in Search may request the keyboard.
@MainActor final class ModelsLaunchPanel: NSPanel {
    /// Before the page has a pointer handler, a second press cancels the load.
    var cancelLoading: (() -> Void)?
    override func sendEvent(_ event: NSEvent) {
        if event.type == .leftMouseDown, let cancelLoading { cancelLoading(); return }
        super.sendEvent(event)
    }

    var searchRequested = false
    override var canBecomeKey: Bool { searchRequested }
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

/// A flight receives pointer events across the display. A surface with a separate target passes
/// clicks outside that target through to the app below.
@MainActor final class ModelsLaunchOverlay: NSObject {
    /// Above the cockpit and the quota widget.
    static let level = CockpitFieldPanel.level

    let picture: ModelsLaunchPanel
    let hit: ModelsLaunchPanel?
    var onFrame: (() -> Void)?
    private var link: CADisplayLink?

    init(display: NSRect, content: NSView, target: NSRect?, onPress: @escaping (ModelsLaunchPress) -> Void) {
        picture = ModelsLaunchPanel(frame: display, content: content)
        if let target {
            let view = ModelsLaunchHitView()
            view.onPress = onPress
            hit = ModelsLaunchPanel(frame: target, content: view)
        } else {
            hit = nil
        }
        super.init()
        picture.ignoresMouseEvents = hit != nil
        let interactive = hit ?? picture
        // A trace of colour gives WindowServer a region even while the page is loading.
        interactive.ignoresMouseEvents = false
        interactive.backgroundColor = NSColor.black.withAlphaComponent(0.01)
        interactive.identifier = CockpitWindowController.fieldWindowIdentifier
        interactive.acceptsMouseMovedEvents = true
    }

    func show() {
        picture.orderFrontRegardless()
        guard let hit else { return }
        hit.orderFrontRegardless()
        // The link retains its target until it is invalidated in close().
        link = picture.contentView?.displayLink(target: self, selector: #selector(frame(_:)))
        link?.add(to: .main, forMode: .common)
    }

    @objc private func frame(_ sender: CADisplayLink) { onFrame?() }

    func close() {
        link?.invalidate()
        link = nil
        onFrame = nil
        picture.cancelLoading = nil
        hit?.close()
        picture.close()
        // The content view belongs to the caller, who may show it again.
        picture.contentView = nil
    }
}
