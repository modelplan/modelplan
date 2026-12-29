// SPDX-License-Identifier: MIT
import AppKit

/// #2989: the reason a subscription cannot be read, with its links. The links sit beside the reason while it keeps at
/// least `minimumReasonWidth` (or all of a shorter text) and wraps to no more than two lines there, else below it. It
/// places its views itself and takes the height the reason needs at the width it really has, so a wrapped sentence is
/// never cut off.
@MainActor final class SubscriptionStatusLine: NSView {
    static let spacing: CGFloat = 6
    static let lineSpacing: CGFloat = 2
    static let minimumReasonWidth: CGFloat = 160

    private let reason: NSTextField
    private let links: [NSButton]
    private let alignTrailing: Bool
    private var measuredWidth: CGFloat = 0

    init(reason: NSTextField, links: [NSButton], alignTrailing: Bool = false) {
        self.reason = reason; self.links = links
        self.alignTrailing = alignTrailing
        super.init(frame: .zero)
        translatesAutoresizingMaskIntoConstraints = false
        for view in [reason as NSView] + (links as [NSView]) {
            view.translatesAutoresizingMaskIntoConstraints = true
            view.autoresizingMask = []
            addSubview(view)
        }
        setContentHuggingPriority(.required, for: .vertical)
        setContentCompressionResistancePriority(.required, for: .vertical)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

    override var isFlipped: Bool { true }
    override var intrinsicContentSize: NSSize { NSSize(width: NSView.noIntrinsicMetric, height: arrangement(width: bounds.width).height) }
    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        measure(newSize.width)
    }
    /// The height depends on the width: ask for a new one when the width changes.
    private func measure(_ width: CGFloat) {
        guard abs(width - measuredWidth) > 0.5 else { return }
        measuredWidth = width; invalidateIntrinsicContentSize(); needsLayout = true
    }
    override func layout() {
        super.layout()
        measure(bounds.width)
        let placed = arrangement(width: bounds.width)
        // The label's text starts on the name's left edge (a label's frame overhangs its alignment rect).
        reason.frame = placed.reason.offsetBy(dx: -reason.alignmentRectInsets.left, dy: 0)
        for (link, rect) in zip(links, placed.links) { link.frame = rect }
    }

    private func reasonSize(width: CGFloat) -> NSSize {
        let size = reason.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: width, height: 10_000)) ?? .zero
        return NSSize(width: size.width.rounded(.up), height: size.height.rounded(.up))
    }

    /// Where everything goes in a line this wide. Before the first layout (no width yet) it is one line.
    private func arrangement(width: CGFloat) -> (reason: NSRect, links: [NSRect], height: CGFloat) {
        let single = reasonSize(width: 10_000)
        let natural = single.width
        let sizes = links.map { link -> NSSize in
            // The system cell includes its bezel. Its intrinsic size alone can report
            // the already compressed title after a resize.
            let fit = link.fittingSize
            let cell = link.cell?.cellSize ?? .zero
            let title = link.attributedTitle.size()
            let width = max(fit.width, cell.width, link.intrinsicContentSize.width, title.width + 16)
            return NSSize(width: ceil(width), height: ceil(max(fit.height, cell.height, link.intrinsicContentSize.height)))
        }
        let linksWidth = sizes.reduce(0) { $0 + $1.width } + CGFloat(max(0, sizes.count - 1)) * Self.spacing
        let limit = width > 0 ? width : natural + Self.spacing + linksWidth
        let room = sizes.isEmpty ? limit : limit - linksWidth - Self.spacing
        // #3001: a sentence that would take more than two lines beside its links gets the whole width, links under it.
        let beside = sizes.isEmpty || room >= min(natural, Self.minimumReasonWidth)
            && reasonSize(width: min(natural, room)).height <= single.height * 2 + 1
        let reasonWidth = min(natural, beside ? room : limit)
        let reasonFrame = NSRect(x: 0, y: 0, width: reasonWidth, height: reasonSize(width: reasonWidth).height)
        var x = beside ? reasonWidth + Self.spacing : 0
        if alignTrailing && linksWidth <= limit { x = limit - linksWidth }
        var y = beside ? 0 : reasonFrame.maxY + Self.lineSpacing
        var frames: [NSRect] = []
        for (link, size) in zip(links, sizes) {
            // Links that do not fit side by side under the reason start a new line.
            if !beside, x > 0, x + size.width > limit { x = 0; y = (frames.last?.maxY ?? y) + Self.lineSpacing }
            let baseline = beside ? max(0, reason.firstBaselineOffsetFromTop - link.firstBaselineOffsetFromTop) : 0
            frames.append(NSRect(x: x, y: y + baseline, width: size.width, height: size.height))
            x += size.width + Self.spacing
        }
        return (reasonFrame, frames, max(reasonFrame.maxY, frames.map(\.maxY).max() ?? 0))
    }
}
