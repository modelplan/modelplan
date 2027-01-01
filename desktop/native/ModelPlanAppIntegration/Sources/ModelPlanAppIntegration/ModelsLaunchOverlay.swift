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
    private var otherHits: [ModelsLaunchPanel] = []
    private let onPress: (ModelsLaunchPress) -> Void
    private let initialTarget: Bool
    var onFrame: (() -> Void)?
    private var link: CADisplayLink?

    init(display: NSRect, content: NSView, target: NSRect, onPress: @escaping (ModelsLaunchPress) -> Void) {
        self.onPress = onPress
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

    /// Each rocket has its own small target. The space between them belongs to the app underneath.
    func setTargets(_ targets: [NSRect]) {
        let visible = targets.map { $0.intersection(picture.frame) }.filter { !$0.isEmpty }
        while otherHits.count + 1 > max(1, visible.count) { otherHits.removeLast().close() }
        if visible.isEmpty { hit.orderOut(nil) }
        for (index, rect) in visible.enumerated() {
            if index > otherHits.count { otherHits.append(Self.makeHit(rect, onPress)) }
            let panel = index == 0 ? hit : otherHits[index - 1]
            if panel.frame != rect { panel.setFrame(rect, display: true) }
            if !panel.isVisible { panel.orderFrontRegardless() }
        }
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
        otherHits.forEach { $0.close() }
        otherHits.removeAll()
        hit.close()
        picture.close()
        // The content view belongs to the caller, who may show it again.
        picture.contentView = nil
    }
}
