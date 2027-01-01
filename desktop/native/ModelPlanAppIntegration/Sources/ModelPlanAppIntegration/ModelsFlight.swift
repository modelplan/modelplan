// SPDX-License-Identifier: MIT
import AppKit
import WebKit

/// The Deck already projects the published points and lays out the translated names. Take just that
/// chart from the existing page, with the rockets' rectangles in its own coordinate system.
@MainActor final class ModelsFlight: NSView {
    private struct Chart {
        let image: NSImage
        let origin: NSRect
        let rockets: [NSRect]
    }

    private var chart: Chart?
    var ready: Bool { chart != nil }
    private var destination = NSRect.zero
    private var rise: CGFloat = 0
    private var plane: CGFloat = 0
    private var opacity: CGFloat = 0
    private(set) var targets: [NSRect] = []
    private(set) var near: Int?
    private var deckBase: CGFloat = 0
    private let back = NSButton(title: "", target: nil, action: nil)
    private(set) var lit = false
    var onReturn: (() -> Void)?
    var buttonFrame: NSRect { back.frame }
    var chartFrame: NSRect { destination }

    func configure(english: Bool, dark: Bool) {
        setAccessibilityRole(.group)
        setAccessibilityLabel(english ? "Models by cost, speed and ability" : "模型的成本、速度和能力")
        back.title = english ? "Return" : "返回"
        back.bezelStyle = .rounded
        back.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        back.target = self
        back.action = #selector(goBack)
        back.isHidden = true
        addSubview(back)
    }

    func capture(_ web: WKWebView) async -> Bool {
        let script = """
        const chart = document.querySelector('svg[data-role=te-effort-map][data-view=wireframe]');
        if (!chart) return [];
        const box = node => {
            const {x, y, width, height} = node.getBoundingClientRect();
            return [x, y, width, height];
        };
        return [box(chart), ...Array.from(chart.querySelectorAll('[data-role=te-rocket]'), box)];
        """
        guard let result = try? await web.callAsyncJavaScript(script, arguments: [:], in: nil, contentWorld: .page),
              let boxes = result as? [[Double]],
              boxes.count > 1, boxes.count <= 257, boxes.allSatisfy({ $0.count == 4 && $0.allSatisfy(\.isFinite) })
        else { return false }
        let rects = boxes.map { NSRect(x: $0[0], y: $0[1], width: $0[2], height: $0[3]) }
        let rect = rects[0]
        let zoom = web.pageZoom
        let viewRect = rect.applying(.init(scaleX: zoom, y: zoom))
        guard !rect.isEmpty, web.bounds.contains(viewRect), let window = web.window else { return false }
        let rockets = rects.dropFirst().map {
            $0.offsetBy(dx: -rect.minX, dy: -rect.minY).insetBy(dx: -1, dy: -1)
                .intersection(NSRect(origin: .zero, size: rect.size))
        }.filter { !$0.isEmpty }
        guard !rockets.isEmpty else { return false }
        let config = WKSnapshotConfiguration()
        config.rect = viewRect
        // Keep the snapshot sharp when the camera pulls out to the display.
        config.snapshotWidth = NSNumber(value: Double(min(2048, window.screen?.frame.width ?? rect.width)))
        let origin = window.convertToScreen(web.convert(viewRect, to: nil))
        deckBase = window.frame.minY
        guard let image = try? await web.takeSnapshot(configuration: config) else { return false }
        image.size = viewRect.size
        chart = Chart(image: image, origin: origin, rockets: rockets.map { $0.applying(.init(scaleX: zoom, y: zoom)) })
        return true
    }

    /// A unit interval in either direction. First the rockets climb, then the camera catches up
    /// and the full plane comes into view. A reduced-motion flight uses only the final composition.
    func present(_ progress: CGFloat, reduced: Bool) {
        guard let chart, let window else { return }
        let start = window.convertFromScreen(chart.origin)
        let scale = min(bounds.width * 0.8 / start.width, bounds.height * 0.7 / start.height)
        let size = NSSize(width: start.width * scale, height: start.height * scale)
        let end = NSRect(x: bounds.midX - size.width / 2, y: max(56, bounds.midY - size.height / 2),
                         width: size.width, height: size.height)
        func ease(_ value: CGFloat) -> CGFloat {
            let t = min(1, max(0, value))
            return t * t * (3 - 2 * t)
        }
        let climb = ease(progress / 0.45)
        let pull = ease((progress - 0.45) / 0.55)
        let follow = ease((progress - 0.15) / 0.45)
        let zoom = 1 + (scale - 1) * follow + 0.35 * scale * sin(.pi * follow)
        let x = start.midX + (end.midX - start.midX) * follow
        let y = start.midY + (end.midY - start.midY) * follow + bounds.height * 0.18 * climb * (1 - pull)
        destination = reduced || progress == 1 ? end :
            NSRect(x: x - start.width * zoom / 2, y: y - start.height * zoom / 2,
                   width: start.width * zoom, height: start.height * zoom)
        rise = reduced ? 0 : start.height * 0.4 * climb * (1 - pull)
        plane = reduced ? 1 : pull
        opacity = reduced ? progress : min(1, progress * 10)
        targets = chart.rockets.map { window.convertToScreen(project($0, in: start.size)) }
        needsDisplay = true
    }

    func setSettled(_ settled: Bool) {
        back.isHidden = !settled
        near = nil
        hover(nil)
        if settled, let window {
            let base = min(destination.minY, deckBase - window.frame.minY)
            back.frame = NSRect(x: destination.midX - 54, y: max(8, base - 44), width: 108, height: 32)
        }
        needsDisplay = true
    }

    private func outside(_ point: NSPoint) -> Bool {
        let margin = destination.insetBy(dx: -54, dy: -54)
        return point.x < margin.minX || point.x > margin.maxX || point.y < margin.minY || point.y > margin.maxY
    }

    func hover(_ point: NSPoint?) {
        lit = !back.isHidden && (point.map { outside($0) || back.frame.contains($0) } ?? false)
        back.highlight(lit)
    }

    func click(from start: NSPoint, to end: NSPoint) {
        guard !back.isHidden, hypot(start.x - end.x, start.y - end.y) <= 4 else { return }
        if (back.frame.contains(start) && back.frame.contains(end)) || (outside(start) && outside(end)) {
            goBack()
        } else if near == nil, let window {
            let first = window.convertToScreen(NSRect(origin: start, size: .zero)).origin
            let last = window.convertToScreen(NSRect(origin: end, size: .zero)).origin
            near = targets.firstIndex { $0.contains(first) && $0.contains(last) }
            needsDisplay = true
        }
    }

    @objc func goBack() {
        guard !back.isHidden else { return }
        if near != nil {
            near = nil
            needsDisplay = true
        } else {
            onReturn?()
        }
    }

    private func project(_ rect: NSRect, in size: NSSize) -> NSRect {
        let scale = destination.width / size.width
        return NSRect(x: destination.minX + rect.minX * scale,
                      y: destination.maxY - rect.maxY * scale + rise,
                      width: rect.width * scale, height: rect.height * scale)
    }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.clear.setFill()
        dirtyRect.fill(using: .copy)
        guard let chart, opacity > 0 else { return }
        let image = chart.image
        if let near {
            let rocket = chart.rockets[near]
            let source = NSRect(x: rocket.minX, y: image.size.height - rocket.maxY, width: rocket.width, height: rocket.height)
            let scale = min(destination.width / rocket.width, destination.height / rocket.height) * 0.6
            let size = NSSize(width: rocket.width * scale, height: rocket.height * scale)
            image.draw(in: NSRect(x: destination.midX - size.width / 2, y: destination.midY - size.height / 2,
                                  width: size.width, height: size.height), from: source, operation: .sourceOver, fraction: 1)
            return
        }
        if plane > 0 {
            image.draw(in: destination, from: .zero, operation: .sourceOver, fraction: opacity * plane)
        }
        if plane < 1 {
            for rect in chart.rockets {
                let source = NSRect(x: rect.minX, y: image.size.height - rect.maxY, width: rect.width, height: rect.height)
                image.draw(in: project(rect, in: image.size), from: source, operation: .sourceOver, fraction: opacity * (1 - plane))
            }
        }
    }
}
