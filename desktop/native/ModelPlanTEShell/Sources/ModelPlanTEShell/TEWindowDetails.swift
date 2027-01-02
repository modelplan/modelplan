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
      let color: NSColor = row.muted ? .secondaryLabelColor : .labelColor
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
        icon.imageScaling = .scaleProportionallyUpOrDown
        icon.setAccessibilityElement(false)
        time.alignment = .right
        let method = systemLabel(row.method, size: NSFont.smallSystemFontSize, color: .secondaryLabelColor)
        for view in [icon, name, method, status, time] { line.addSubview(view) }
      }
    }
  }
  /// Reserve the time column and let long names, methods and reasons grow downwards.
  private var columnWidths: [CGFloat] {
    let width = bounds.width > 0 ? bounds.width : 432
    var widths: [CGFloat] = history ? [64, 138, 0] : [16, 118, 94, 0, 58]
    if history {
      // Give unused scope space to the result while keeping the time column and all rows aligned.
      let scopeWidth = lines.map { line in
        (line.subviews[1] as? NSTextField)?.cell?.cellSize.width ?? 0
      }.max() ?? 0
      widths[1] = min(widths[1], ceil(scopeWidth))
    }
    let remaining = width - widths.reduce(0, +) - P.controlGap * CGFloat(widths.count - 1)
    widths[history ? 2 : 3] = max(1, remaining)
    return widths
  }

  private func lineHeight(_ line: NSView, widths: [CGFloat]) -> CGFloat {
    var height = rowHeight
    for (view, width) in zip(line.subviews, widths) {
      guard let field = view as? NSTextField, let cell = field.cell else { continue }
      field.maximumNumberOfLines = 0
      field.lineBreakMode = .byWordWrapping
      cell.wraps = true
      let box = NSRect(x: 0, y: 0, width: width, height: 10_000)
      height = max(height, ceil(cell.cellSize(forBounds: box).height) + 8)
    }
    return height
  }
  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }
  public override var intrinsicContentSize: NSSize {
    let widths = columnWidths
    let height = lines.reduce(CGFloat.zero) { $0 + lineHeight($1, widths: widths) }
    return NSSize(width: NSView.noIntrinsicMetric, height: D.glassGap + 2 * D.glassPad + D.headerHeight + height
        + (history ? D.glassPad : 0))
  }
  // The following group supplies the bottom margin. History has one more inset below the last row.
  private var rim: NSRect { bounds.divided(atDistance: D.glassGap, from: .minYEdge).remainder }
  private var glass: NSRect { rim.insetBy(dx: 0, dy: D.glassPad) }
  public override func layout() {
    super.layout()
    header.frame = NSRect(x: glass.minX, y: glass.minY, width: glass.width, height: D.headerHeight)
    header.subviews.first?.frame = header.bounds
    let widths = columnWidths
    var y = header.frame.maxY
    for line in lines {
      let height = lineHeight(line, widths: widths)
      line.frame = NSRect(x: glass.minX, y: y, width: glass.width, height: height)
      var x: CGFloat = 0
      for (view, width) in zip(line.subviews, widths) {
        let box = NSRect(x: 0, y: 0, width: width, height: 10_000)
        let content = (view as? NSTextField)?.cell?.cellSize(forBounds: box).height ?? width
        view.frame = NSRect(x: x, y: (height - ceil(content)) / 2, width: width, height: ceil(content))
        x += width + P.controlGap
      }
      y += height
    }
  }
}
#endif
