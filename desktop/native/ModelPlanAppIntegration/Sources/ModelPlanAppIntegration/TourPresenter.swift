// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCockpitWeb
import ModelPlanSettings

/// D641: what one tour bubble says and points at. Frames are in screen coordinates.
struct TourPanelModel {
    struct Button { let id: String, title: String }
    struct Circle { let frame: CGRect, dashed: Bool }
    let title: String, body: String, footnote: String?, counter: String?
    let primary: Button, skip: Button?
    let circles: [Circle]
    /// Where the bubble hangs when no circle is solid (the invite points at the whole widget).
    let target: CGRect
    /// A signature of everything drawn, so an unchanged bubble is not rebuilt on every refresh.
    var signature: String {
        "\(title)|\(body)|\(footnote ?? "")|\(counter ?? "")|\(primary.id)|\(skip?.id ?? "")|"
            + circles.map { "\(Int($0.frame.minX)),\(Int($0.frame.minY)),\(Int($0.frame.width)),\(Int($0.frame.height)),\($0.dashed)" }.joined(separator: ";")
            + "|\(Int(target.minX)),\(Int(target.minY))"
    }
}

/// D516 colours: card #1e2a36, ink.1 / ink.2 / ink.3, circles and leaders in `info`.
enum TourPalette {
    static let card = NSColor(srgbRed: 0x1e / 255, green: 0x2a / 255, blue: 0x36 / 255, alpha: 1)
    static let ink1 = NSColor(srgbRed: 0xe9 / 255, green: 0xed / 255, blue: 0xf0 / 255, alpha: 1)
    static let ink2 = NSColor(srgbRed: 0xc6 / 255, green: 0xce / 255, blue: 0xd7 / 255, alpha: 1)
    static let ink3 = NSColor(srgbRed: 0x87 / 255, green: 0x93 / 255, blue: 0x9e / 255, alpha: 1)
    static let info = NSColor(srgbRed: 0x9f / 255, green: 0xd2 / 255, blue: 0xff / 255, alpha: 1)
    static let keycap = NSColor(srgbRed: 0x3a / 255, green: 0x46 / 255, blue: 0x52 / 255, alpha: 1)
}

/// The bubble: title 15, body 13, footnote 11.5, at most 360 pt wide (design 4.3 rule 3).
@MainActor final class TourBubbleView: NSView {
    static let width: CGFloat = 360
    private static let pad: CGFloat = 14, gap: CGFloat = 6
    var onAction: ((String) -> Void)?
    override var isFlipped: Bool { true }

    private static func height(_ text: String, _ font: NSFont, width: CGFloat) -> CGFloat {
        ceil((text as NSString).boundingRect(with: NSSize(width: width, height: .greatestFiniteMagnitude),
                                             options: [.usesLineFragmentOrigin, .usesFontLeading],
                                             attributes: [.font: font]).height)
    }
    private func label(_ text: String, _ font: NSFont, _ color: NSColor, y: CGFloat) -> CGFloat {
        let inner = Self.width - 2 * Self.pad
        let h = Self.height(text, font, width: inner)
        let field = NSTextField(wrappingLabelWithString: text)
        field.font = font; field.textColor = color; field.isSelectable = false
        field.drawsBackground = false; field.isBordered = false
        field.frame = CGRect(x: Self.pad, y: y, width: inner, height: h)
        addSubview(field)
        return y + h
    }
    private func button(_ spec: TourPanelModel.Button, keycap: Bool, trailingX: CGFloat, y: CGFloat) -> CGRect {
        let font = NSFont.systemFont(ofSize: 13, weight: keycap ? .semibold : .regular)
        let color = keycap ? TourPalette.ink1 : TourPalette.ink3
        let text = NSAttributedString(string: spec.title, attributes: [.font: font, .foregroundColor: color])
        let w = ceil(text.size().width) + (keycap ? 24 : 8), h: CGFloat = 28
        let b = NSButton(frame: CGRect(x: trailingX - w, y: y, width: w, height: h))
        b.isBordered = false; b.attributedTitle = text; b.focusRingType = .none
        b.target = self; b.action = #selector(pressed(_:))
        b.setAccessibilityIdentifier(spec.id); b.setAccessibilityLabel(spec.title)
        if keycap { b.wantsLayer = true; b.layer?.backgroundColor = TourPalette.keycap.cgColor; b.layer?.cornerRadius = 6 }
        addSubview(b)
        return b.frame
    }
    @objc private func pressed(_ sender: NSButton) { onAction?(sender.accessibilityIdentifier()) }

    /// Lays the model out and returns the bubble's size.
    func build(_ model: TourPanelModel) -> CGSize {
        subviews.forEach { $0.removeFromSuperview() }
        var y = Self.pad
        if !model.title.isEmpty { y = label(model.title, .systemFont(ofSize: 15, weight: .semibold), TourPalette.ink1, y: y) + Self.gap }
        y = label(model.body, .systemFont(ofSize: 13), TourPalette.ink2, y: y)
        if let footnote = model.footnote { y = label(footnote, .systemFont(ofSize: 11.5), TourPalette.ink3, y: y + Self.gap) }
        y += 10
        let right = Self.width - Self.pad
        let primary = button(model.primary, keycap: true, trailingX: right, y: y)
        if let skip = model.skip { _ = button(skip, keycap: false, trailingX: primary.minX - 8, y: y) }
        if let counter = model.counter {
            let f = NSTextField(labelWithString: counter)
            f.font = .systemFont(ofSize: 11.5); f.textColor = TourPalette.ink3
            f.frame = CGRect(x: Self.pad, y: y + 6, width: 60, height: 16)
            addSubview(f)
        }
        let size = CGSize(width: Self.width, height: y + 28 + Self.pad)
        setFrameSize(size)
        return size
    }
    override func draw(_ dirtyRect: NSRect) {
        let path = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 10, yRadius: 10)
        TourPalette.card.setFill(); path.fill()
        TourPalette.info.withAlphaComponent(0.35).setStroke(); path.lineWidth = 1; path.stroke()
    }
}

/// One circle around a real control; ignores the pointer.
@MainActor private final class TourRingView: NSView {
    var dashed = false
    override var isFlipped: Bool { true }
    override func draw(_ dirtyRect: NSRect) {
        let path = NSBezierPath(roundedRect: bounds.insetBy(dx: 2, dy: 2), xRadius: min(bounds.width, bounds.height) / 2, yRadius: min(bounds.width, bounds.height) / 2)
        TourPalette.info.setStroke(); path.lineWidth = 2
        if dashed { path.setLineDash([5, 4], count: 2, phase: 0) }
        path.stroke()
    }
}

/// D641: draws the bubble and its circles in nonactivating panels above the cockpit, with the same window identity as
/// the one-time hints (a press on the bubble is not an outside click that closes an attached cockpit).
@MainActor final class TourPresenter {
    private var bubblePanel: HelpOverlayPanel?
    private var ringPanels: [HelpOverlayPanel] = []
    private var shownSignature: String?
    private let bubbleView = TourBubbleView(frame: .zero)
    private var keyMonitor: Any?
    private(set) var isShowing = false
    /// The bubble owns Esc (Skip tour); the replay footer under a Help map leaves Esc to the map.
    var handlesEscape = true
    var onAction: ((String) -> Void)?
    var onEscape: (() -> Void)?

    private func makePanel() -> HelpOverlayPanel {
        let window = HelpOverlayPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        window.isFloatingPanel = true; window.level = DockHelpPresenter.overlayLevel; window.isOpaque = false
        window.backgroundColor = .clear; window.hasShadow = false; window.hidesOnDeactivate = false
        window.isReleasedWhenClosed = false
        window.identifier = CockpitWindowController.helpOverlayIdentifier
        return window
    }
    /// The first of these that lies inside the screen and clear of the target: below, above, right, left.
    static func placement(target: CGRect, size: CGSize, visible: CGRect) -> CGRect {
        let gap: CGFloat = 12
        func clampedX(_ x: CGFloat) -> CGFloat { max(visible.minX + 8, min(x, visible.maxX - size.width - 8)) }
        func clampedY(_ y: CGFloat) -> CGFloat { max(visible.minY + 8, min(y, visible.maxY - size.height - 8)) }
        let below = CGRect(x: clampedX(target.midX - size.width / 2), y: target.minY - gap - size.height, width: size.width, height: size.height)
        let above = CGRect(x: below.minX, y: target.maxY + gap, width: size.width, height: size.height)
        let right = CGRect(x: target.maxX + gap, y: clampedY(target.midY - size.height / 2), width: size.width, height: size.height)
        let left = CGRect(x: target.minX - gap - size.width, y: right.minY, width: size.width, height: size.height)
        for candidate in [below, above, right, left] where visible.contains(candidate) && !candidate.intersects(target) { return candidate }
        return CGRect(x: clampedX(target.midX - size.width / 2), y: clampedY(target.midY - size.height / 2), width: size.width, height: size.height)
    }

    @discardableResult
    func show(_ model: TourPanelModel, reduceMotion: Bool, sharing: NSWindow.SharingType, collection: NSWindow.CollectionBehavior) -> Bool {
        if isShowing, shownSignature == model.signature { return true }
        guard let screen = NSScreen.screens.first(where: { $0.frame.intersects(model.target) }) ?? NSScreen.main else { return false }
        let anchor = model.circles.first(where: { !$0.dashed })?.frame ?? model.target
        bubbleView.onAction = { [weak self] id in self?.onAction?(id) }
        let size = bubbleView.build(model)
        let frame = Self.placement(target: anchor, size: size, visible: screen.visibleFrame)
        let window = bubblePanel ?? makePanel()
        bubblePanel = window
        window.sharingType = sharing; window.collectionBehavior = collection
        window.ignoresMouseEvents = false
        window.onEscape = { [weak self] in self?.onEscape?() }
        window.contentView = bubbleView
        window.setFrame(frame, display: true)
        window.orderFrontRegardless()
        // Circles: one panel each, reused by index.
        while ringPanels.count < model.circles.count { ringPanels.append(makePanel()) }
        for (index, panel) in ringPanels.enumerated() {
            guard index < model.circles.count else { panel.orderOut(nil); continue }
            let circle = model.circles[index]
            let ring = TourRingView(frame: CGRect(origin: .zero, size: circle.frame.insetBy(dx: -6, dy: -6).size))
            ring.dashed = circle.dashed; ring.wantsLayer = true
            if !reduceMotion, !circle.dashed {
                let breathe = CABasicAnimation(keyPath: "opacity")
                breathe.fromValue = 1.0; breathe.toValue = 0.55; breathe.duration = 1.2
                breathe.autoreverses = true; breathe.repeatCount = .infinity
                ring.layer?.add(breathe, forKey: "tour.breathe")
            }
            panel.contentView = ring
            panel.sharingType = sharing; panel.collectionBehavior = collection
            panel.ignoresMouseEvents = true
            panel.setFrame(circle.frame.insetBy(dx: -6, dy: -6), display: true)
            panel.orderFrontRegardless()
        }
        isShowing = true; shownSignature = model.signature
        // Esc is the Skip tour key (rule 6); this app's own events only, no global monitor.
        if handlesEscape, keyMonitor == nil {
            keyMonitor = NSEvent.addLocalMonitorForEvents(matching: [.keyDown]) { [weak self] event in
                guard let self, self.isShowing, event.keyCode == 53 else { return event }
                self.onEscape?()
                return nil
            }
        }
        return true
    }
    func hide() {
        guard isShowing || bubblePanel?.isVisible == true else { return }
        bubblePanel?.orderOut(nil); ringPanels.forEach { $0.orderOut(nil) }
        isShowing = false; shownSignature = nil
        if let keyMonitor { NSEvent.removeMonitor(keyMonitor); self.keyMonitor = nil }
    }
    func dispose() {
        hide()
        bubblePanel?.close(); bubblePanel = nil
        ringPanels.forEach { $0.close() }; ringPanels = []
    }
    /// The bubble panel (checks only).
    var bubblePanelForChecks: HelpOverlayPanel? { bubblePanel }
}
