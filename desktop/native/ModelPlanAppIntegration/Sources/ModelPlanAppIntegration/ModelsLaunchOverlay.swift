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

/// The launch's two windows over one display: a picture that lets every click through, and a small window above it
/// that takes the clicks on the rockets. It holds no state of the launch; `ModelsLaunchController` opens and closes it.
@MainActor final class ModelsLaunchOverlay: NSObject {
    /// Above the cockpit and the quota widget.
    static let level = CockpitFieldPanel.level

    let picture: ModelsLaunchPanel
    let hit: ModelsLaunchPanel
    var onFrame: (() -> Void)?
    private var link: CADisplayLink?

    init(display: NSRect, content: NSView, target: NSRect, onPress: @escaping (ModelsLaunchPress) -> Void) {
        picture = ModelsLaunchPanel(frame: display, content: content)
        let view = ModelsLaunchHitView()
        view.onPress = onPress
        hit = ModelsLaunchPanel(frame: target, content: view)
        super.init()
        picture.ignoresMouseEvents = true
        // A clear window passes clicks through unless this is set; the trace of colour gives WindowServer a region.
        hit.ignoresMouseEvents = false
        hit.backgroundColor = NSColor.black.withAlphaComponent(0.01)
        // A press on the rockets is not a press outside the cockpit, which would close it.
        hit.identifier = CockpitWindowController.fieldWindowIdentifier
    }

    func show() {
        picture.orderFrontRegardless()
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
        hit.close()
        picture.close()
        // The content view belongs to the caller, who may show it again.
        picture.contentView = nil
    }
}
