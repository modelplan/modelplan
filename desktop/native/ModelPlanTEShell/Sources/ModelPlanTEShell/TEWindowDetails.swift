// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import AppKit

private typealias D = WindowDesign.Details
private typealias P = WindowDesign.Page

@MainActor public final class TEWindowIdentity: NSView {
  private let icon = NSImageView()
  private var systemLines: [NSTextField] = []
  public override var isFlipped: Bool { true }
  public init(version: String, summary: String, finish: TEWindowFrame.Finish) {
    super.init(frame: .zero)
    setAccessibilityElement(true)
    setAccessibilityRole(.staticText)
    setAccessibilityLabel(["ModelPlan", version, summary].joined(separator: ", "))
    icon.image = NSApp.applicationIconImage
    icon.setAccessibilityElement(false)
    addSubview(icon)
    systemLines = [systemLabel("ModelPlan", size: D.productSize, weight: .semibold),
                   systemLabel(version, size: 12, color: .secondaryLabelColor),
                   systemLabel(summary, size: 11, color: .secondaryLabelColor)]
    for line in systemLines { addSubview(line) }
  }
  public override func layout() {
    super.layout()
    icon.frame = NSRect(x: -6, y: 0, width: 64, height: 64)
    var y: CGFloat = 5
    for (index, line) in systemLines.enumerated() {
      let height = CGFloat(index == 0 ? D.productLine : P.nameHeight)
      line.frame = line.frame(forAlignmentRect: NSRect(x: 66, y: y, width: bounds.width - 66, height: height))
      y += height
    }
  }
  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }
  public override var intrinsicContentSize: NSSize {
    NSSize(width: NSView.noIntrinsicMetric, height: 64)
  }
}

@MainActor public final class TEWindowFooter: NSView {
  private let fine: Bool
  private let systemLine: NSTextField
  public override var isFlipped: Bool { true }
  public init(_ text: String, fine: Bool = false, finish: TEWindowFrame.Finish) {
    self.fine = fine
    systemLine = systemLabel(text, size: NSFont.smallSystemFontSize, color: fine ? .tertiaryLabelColor : .secondaryLabelColor)
    super.init(frame: .zero)
    setAccessibilityElement(true)
    setAccessibilityRole(.staticText)
    setAccessibilityLabel(text)
    addSubview(systemLine)
  }
  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }
  public override func layout() {
    super.layout()
    systemLine.frame = systemLine.frame(forAlignmentRect: bounds.divided(atDistance: P.groupMarginTop, from: .minYEdge).remainder)
  }
  public override var intrinsicContentSize: NSSize {
    NSSize(width: NSView.noIntrinsicMetric, height: P.groupMarginTop + (fine ? D.fineLine : P.noteHeight))
  }
}

/// One accessibility element per rendered row. The visual columns never split the spoken sentence.
@MainActor public final class TEWindowTable: NSView {
  public struct Row {
    let name, method, status, time: String
    let failure, muted: Bool
    let mark: NSImage?
    let vendor: String
    public init(name: String, method: String = "", status: String, time: String,
                failure: Bool = false, muted: Bool = false, vendor: String = "", mark: NSImage? = nil) {
      self.name = name
      self.method = method
      self.status = status
      self.time = time
      self.failure = failure
      self.muted = muted
      self.mark = mark
      self.vendor = vendor
    }
  }
  private let heading: String
  private let detail: String
  private let rows: [Row]
  private let history: Bool
  private let header = NSView()
  private var lines: [NSView] = []
  private var rowHeight: CGFloat { history ? D.historyHeight : D.readerHeight }
  public override var isFlipped: Bool { true }
  public init(heading: String, detail: String = "", rows: [Row], history: Bool, finish: TEWindowFrame.Finish) {
    self.heading = heading
    self.detail = detail
    self.rows = rows
    self.history = history
    super.init(frame: .zero)
    setAccessibilityElement(false)
    func addLine(_ view: NSView, _ text: String) {
      addSubview(view)
      view.setAccessibilityElement(true)
      view.setAccessibilityRole(.staticText)
      view.setAccessibilityLabel(text)
    }
    addLine(header, detail.isEmpty ? heading : heading + ", " + detail)
    for row in rows {
      let line = NSView()
      addLine(line, [row.name, row.method, row.status, row.time].filter { !$0.isEmpty && $0 != "—" }.joined(separator: ", "))
      lines.append(line)
    }
    addSystemText()
  }
  private func addSystemText() {
    header.addSubview(systemLabel(detail.isEmpty ? heading : heading + "  " + detail, weight: .semibold))
    for (row, line) in zip(rows, lines) {
      let color: NSColor = row.failure ? .systemRed : row.muted ? .secondaryLabelColor : .labelColor
      let status = systemLabel(row.failure ? "? " + row.status : row.status, size: NSFont.smallSystemFontSize, color: color)
      status.toolTip = row.status
      let time = systemLabel(row.time, size: NSFont.smallSystemFontSize, color: .secondaryLabelColor)
      let name = systemLabel(row.name, size: NSFont.smallSystemFontSize, color: color)
      if history {
        for view in [time, name, status] { line.addSubview(view) }
      } else {
        let icon = NSImageView()
        row.mark?.isTemplate = true // A white mark, shown in the label colour.
        icon.image = row.mark
        icon.imageScaling = .scaleProportionallyDown
        icon.setAccessibilityElement(false)
        time.alignment = .right
        let method = systemLabel(row.method, size: NSFont.smallSystemFontSize, color: .secondaryLabelColor)
        for view in [icon, name, method, status, time] { line.addSubview(view) }
      }
    }
  }
  /// Give each column enough width for the longest label.
  private func placeSystemText() {
    header.subviews.first?.frame = header.bounds
    let designed = (history ? [D.historyTimeWidth, D.nameWidth] : [D.brandSize, 145, 104]).map { CGFloat($0) }
    func longest(_ column: Int) -> CGFloat {
      ceil(lines.compactMap { ($0.subviews[column] as? NSTextField)?.cell?.cellSize.width }.max() ?? 0)
    }
    let widths = designed.enumerated().map { max($0.element, longest($0.offset)) }
    let time = history ? 0 : max(CGFloat(D.timeWidth), longest(widths.count + 1))
    for line in lines {
      var x: CGFloat = 0
      let end = line.bounds.width
      let height = NSFont.smallSystemFontSize + CGFloat(D.rowPad) / 2
      let y = (line.bounds.height - height) / 2
      for (view, width) in zip(line.subviews, widths) {
        view.frame = view.frame(forAlignmentRect: NSRect(x: x, y: y, width: width, height: height))
        x += width + CGFloat(P.controlGap)
      }
      let rest = line.subviews.dropFirst(widths.count)
      if history {
        rest.first?.frame = NSRect(x: x, y: y, width: max(0, end - x), height: height)
      } else {
        rest.first?.frame = NSRect(x: x, y: y, width: max(0, end - time - CGFloat(P.controlGap) - x), height: height)
        rest.last?.frame = rest.last?.frame(forAlignmentRect: NSRect(x: end - time, y: y, width: time, height: height)) ?? .zero
      }
    }
  }
  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }
  public override var intrinsicContentSize: NSSize {
    NSSize(width: NSView.noIntrinsicMetric, height: D.glassGap + 2 * D.glassPad + D.headerHeight + CGFloat(rows.count) * rowHeight
        + (history ? D.glassPad : 0))
  }
  // The following group supplies the bottom margin. History has one more inset below the last row.
  private var rim: NSRect { bounds.divided(atDistance: D.glassGap, from: .minYEdge).remainder }
  private var glass: NSRect { rim.insetBy(dx: 0, dy: D.glassPad) }
  public override func layout() {
    super.layout()
    header.frame = NSRect(x: glass.minX, y: glass.minY, width: glass.width, height: D.headerHeight)
    var y = header.frame.maxY
    for line in lines {
      line.frame = NSRect(x: glass.minX, y: y, width: glass.width, height: rowHeight)
      y += rowHeight
    }
    placeSystemText()
  }
}
#endif
