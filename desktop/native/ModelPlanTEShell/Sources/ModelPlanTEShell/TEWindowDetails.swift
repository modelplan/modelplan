// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import AppKit
import ModelPlanTEShellVisuals

private typealias D = WindowDesign.Details
private typealias P = WindowDesign.Page

@MainActor private func printLine(_ string: String, in box: NSRect, size: CGFloat, color: NSColor,
                                 weight: Double = WindowDesign.Typography.controlWeight, trailing: Bool = false) {
  guard !string.isEmpty, box.width > 0 else { return }
  let ink = TEWindowDrawing.text(string, size: size, weight: weight, color: color)
  let style = NSMutableParagraphStyle()
  style.lineBreakMode = .byTruncatingTail
  style.alignment = trailing ? .right : .left
  ink.addAttribute(.paragraphStyle, value: style, range: NSRange(location: 0, length: ink.length))
  let height = ink.size().height
  TEWindowDrawing.printText {
    ink.draw(in: NSRect(x: box.minX, y: box.midY - height / 2 - WindowDesign.Key.textLift, width: box.width, height: height))
  }
}

@MainActor public final class TEWindowIdentity: NSView {
  private let mark: NSImage?
  private let palette: TEWindowPalette
  private let version, summary: String
  /// The system look: the same three lines as standard labels, with no mark.
  private var systemLines: [NSTextField] = []
  public override var isFlipped: Bool { true }
  public init(version: String, summary: String, finish: TEWindowFrame.Finish) {
    self.version = version
    self.summary = summary
    palette = TEWindowPalette(finish: finish)
    mark = TEWindowLook.isDrawn
      ? TEShellVisuals.ringMarkURL(finish: finish.rawValue, points: Int(D.mark)).flatMap { NSImage(contentsOf: $0) } : nil
    super.init(frame: .zero)
    setAccessibilityElement(true)
    setAccessibilityRole(.staticText)
    setAccessibilityLabel(["ModelPlan", version, summary].joined(separator: ", "))
    if !TEWindowLook.isDrawn {
      systemLines = [systemLabel("ModelPlan", size: D.productSize, weight: .semibold),
                     systemLabel(version, color: .secondaryLabelColor), systemLabel(summary, color: .secondaryLabelColor)]
      for line in systemLines { addSubview(line) }
    }
  }
  public override func layout() {
    super.layout()
    var y: CGFloat = 0
    for (index, line) in systemLines.enumerated() {
      let height = CGFloat(index == 0 ? D.productLine : P.nameHeight)
      line.frame = NSRect(x: 0, y: y, width: bounds.width, height: height)
      y += height
    }
  }
  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }
  public override var intrinsicContentSize: NSSize {
    NSSize(width: NSView.noIntrinsicMetric, height: D.productLine + 2 * P.nameHeight + P.groupMarginTop)
  }
  public override func draw(_ dirtyRect: NSRect) {
    guard systemLines.isEmpty else { return }
    let height = bounds.height - P.groupMarginTop
    mark?.draw(in: NSRect(x: 0, y: (height - D.mark) / 2, width: D.mark, height: D.mark),
               from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
    let x = D.mark + P.rowGap
    var box = NSRect(x: x, y: WindowDesign.Key.textLift, width: bounds.width - x, height: D.productLine)
    printLine("ModelPlan", in: box, size: D.productSize, color: palette.ink)
    box.origin.y += D.productLine
    box.size.height = P.nameHeight
    for line in [version, summary] {
      printLine(line, in: box, size: P.noteSize, color: palette.ink2)
      box.origin.y += P.nameHeight
    }
  }
}

@MainActor public final class TEWindowFooter: NSView {
  private let text: String
  private let fine: Bool
  private let palette: TEWindowPalette
  private var systemLine: NSTextField?
  public override var isFlipped: Bool { true }
  public init(_ text: String, fine: Bool = false, finish: TEWindowFrame.Finish) {
    self.text = text
    self.fine = fine
    palette = TEWindowPalette(finish: finish)
    super.init(frame: .zero)
    setAccessibilityElement(true)
    setAccessibilityRole(.staticText)
    setAccessibilityLabel(text)
    if !TEWindowLook.isDrawn {
      let line = systemLabel(text, size: NSFont.smallSystemFontSize, color: fine ? .tertiaryLabelColor : .secondaryLabelColor)
      addSubview(line)
      systemLine = line
    }
  }
  @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }
  public override func layout() {
    super.layout()
    systemLine?.frame = bounds.divided(atDistance: P.groupMarginTop, from: .minYEdge).remainder
  }
  public override var intrinsicContentSize: NSSize {
    NSSize(width: NSView.noIntrinsicMetric, height: P.groupMarginTop + (fine ? D.fineLine : P.noteHeight))
  }
  public override func draw(_ dirtyRect: NSRect) {
    guard systemLine == nil else { return }
    printLine(text, in: bounds.divided(atDistance: P.groupMarginTop, from: .minYEdge).remainder,
              size: fine ? P.groupSize : P.noteSize, color: fine ? palette.ink3 : palette.ink2)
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
  private let palette: TEWindowPalette
  private let heading: String
  private let detail: String
  private let rows: [Row]
  private let history: Bool
  private let header = NSView()
  private var lines: [NSView] = []
  /// The system look: each line's columns as standard labels, in the drawn table's places and with no black glass.
  private let drawn: Bool
  private var rowHeight: CGFloat { history ? D.historyHeight : D.readerHeight }
  public override var isFlipped: Bool { true }
  public init(heading: String, detail: String = "", rows: [Row], history: Bool, finish: TEWindowFrame.Finish) {
    self.heading = heading
    self.detail = detail
    self.rows = rows
    self.history = history
    palette = TEWindowPalette(finish: finish)
    drawn = TEWindowLook.isDrawn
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
    if !drawn { addSystemText() }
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
        icon.imageScaling = .scaleProportionallyDown
        icon.setAccessibilityElement(false)
        time.alignment = .right
        let method = systemLabel(row.method, size: NSFont.smallSystemFontSize, color: .secondaryLabelColor)
        for view in [icon, name, method, status, time] { line.addSubview(view) }
      }
    }
  }
  /// The labels of one line take the drawn columns' widths, or more: the system's font is wider than the drawn one, so
  /// a column is as wide as its longest text and the state takes what is left.
  private func placeSystemText() {
    header.subviews.first?.frame = header.bounds
    let designed = (history ? [D.historyTimeWidth, D.nameWidth] : [D.brandSize, D.nameWidth, D.routeWidth]).map { CGFloat($0) }
    func longest(_ column: Int) -> CGFloat {
      ceil(lines.compactMap { ($0.subviews[column] as? NSTextField)?.cell?.cellSize.width }.max() ?? 0)
    }
    let widths = designed.enumerated().map { max($0.element, longest($0.offset)) }
    let time = history ? 0 : max(CGFloat(D.timeWidth), longest(widths.count + 1))
    for line in lines {
      var x = CGFloat(D.rowPad)
      let end = line.bounds.width - CGFloat(D.rowPad)
      let height = NSFont.smallSystemFontSize + CGFloat(D.rowPad) / 2
      let y = (line.bounds.height - height) / 2
      for (view, width) in zip(line.subviews, widths) {
        view.frame = NSRect(x: x, y: y, width: width, height: height)
        x += width + CGFloat(P.controlGap)
      }
      let rest = line.subviews.dropFirst(widths.count)
      if history {
        rest.first?.frame = NSRect(x: x, y: y, width: max(0, end - x), height: height)
      } else {
        rest.first?.frame = NSRect(x: x, y: y, width: max(0, end - time - CGFloat(P.controlGap) - x), height: height)
        rest.last?.frame = NSRect(x: end - time, y: y, width: time, height: height)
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
  private var glass: NSRect { rim.insetBy(dx: D.glassPad, dy: D.glassPad) }
  public override var wantsDefaultClipping: Bool { false }
  public override func layout() {
    super.layout()
    header.frame = NSRect(x: glass.minX, y: glass.minY, width: glass.width, height: D.headerHeight)
    var y = header.frame.maxY
    for line in lines {
      line.frame = NSRect(x: glass.minX, y: y, width: glass.width, height: rowHeight)
      y += rowHeight
    }
    if !drawn { placeSystemText() }
  }
  public override func draw(_ dirtyRect: NSRect) {
    guard drawn else { return }
    TEWindowDrawing.fill(rim.offsetBy(dx: 0, dy: WindowDesign.Key.seam), radius: D.rimRadius, color: palette.lcdLip)
    let hair = WindowDesign.Key.highlight
    TEWindowDrawing.fill(rim.insetBy(dx: -hair, dy: -hair), radius: D.rimRadius + hair, color: .black.withAlphaComponent(D.seamOpacity))
    TEWindowDrawing.fill(rim, radius: D.rimRadius, color: TEWindowPalette.rgb(D.rim))
    TEWindowDrawing.clipped(glass, radius: D.screenRadius) {
      let face = palette.finish == .silver ? palette.lcdFace : TEWindowPalette.rgb(D.nightGlass)
      face.setFill()
      glass.fill()
      let box = header.frame.insetBy(dx: D.headerPad, dy: 0).offsetBy(dx: 0, dy: -WindowDesign.Key.textLift)
      printLine(heading, in: box, size: D.headerSize, color: palette.lcdInk, weight: P.lcdWeight)
      if !detail.isEmpty {
        let width = TEWindowDrawing.text(heading, size: D.headerSize, weight: P.lcdWeight, color: palette.lcdInk).size().width
        let detailBox = box.divided(atDistance: width + P.controlGap, from: .minXEdge).remainder
        printLine(detail, in: detailBox.offsetBy(dx: 0, dy: D.headerDetailOffsetY),
                  size: P.lcdSize, color: palette.lcdEmptyInk, trailing: true)
      }
      rule(header.frame, color: D.headerRule)
      for (row, line) in zip(rows, lines) {
        draw(row, in: line.frame.insetBy(dx: D.rowPad, dy: 0))
        if !history { rule(line.frame, color: D.rowRule) }
      }
      NSGradient(starting: .white.withAlphaComponent(D.glow), ending: .white.withAlphaComponent(0))?
        .draw(in: glass.divided(atDistance: glass.height * D.fade, from: .minYEdge).slice, angle: 90)
    }
  }
  private func rule(_ box: NSRect, color: [Double]) {
    TEWindowPalette.rgb(color).setFill()
    box.divided(atDistance: WindowDesign.Key.seam, from: .maxYEdge).slice.fill()
  }
  // The shared artwork is tightly cropped. Preserve each mark's original whitespace in the 16 pt cell.
  /// Mirrors the names in the generated `BrandInk` table, plus the maker keys that share a mark.
  private enum InkKey: String { case openai, claude, zai, glm, zhipu, antigravity, deepseek, kimi }
  private static func inkSize(_ vendor: String) -> CGFloat {
    typealias Ink = D.BrandInk
    switch InkKey(rawValue: vendor) {
    case .openai?: return Ink.openai
    case .claude?: return Ink.claude
    case .zai?, .glm?, .zhipu?: return Ink.zai
    case .antigravity?: return Ink.antigravity
    case .deepseek?: return Ink.deepseek
    case .kimi?: return Ink.kimi
    case nil: return D.brandSize
    }
  }
  private func draw(_ row: Row, in box: NSRect) {
    var x = box.minX
    func column(_ width: CGFloat) -> NSRect {
      defer { x += width + P.controlGap }
      return NSRect(x: x, y: box.minY, width: width, height: box.height)
    }
    if history {
      printLine(row.time, in: column(D.historyTimeWidth), size: P.lcdSize, color: palette.lcdEmptyInk)
    } else {
      var icon = column(D.brandSize)
      icon.origin.y = box.midY - D.brandSize / 2
      icon.size.height = D.brandSize
      if let mark = row.mark {
        let scale = Self.inkSize(row.vendor) / max(mark.size.width, mark.size.height)
        let target = icon.insetBy(dx: (D.brandSize - mark.size.width * scale) / 2, dy: (D.brandSize - mark.size.height * scale) / 2)
        mark.draw(in: target, from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
      }
    }
    printLine(row.name, in: column(D.nameWidth), size: P.lcdSize, color: palette.lcdInk)
    var end = box.maxX
    if !history {
      printLine(row.method, in: column(D.routeWidth), size: P.lcdSize, color: palette.lcdEmptyInk)
      let time = box.divided(atDistance: D.timeWidth, from: .maxXEdge).slice
      printLine(row.time, in: time, size: P.lcdSize, color: palette.lcdEmptyInk, trailing: true)
      end = time.minX - P.controlGap
    }
    if row.failure {
      let badge = NSRect(x: x, y: box.midY - D.badgeHeight / 2, width: D.badgeWidth, height: D.badgeHeight)
      palette.lcdInk.setFill()
      badge.fill()
      let ink = TEWindowDrawing.text("?", size: P.groupSize, weight: P.lcdWeight, color: .black)
      TEWindowDrawing.text(ink, in: badge)
      x = badge.maxX + D.badgeGap
    }
    printLine(row.status, in: NSRect(x: x, y: box.minY, width: end - x, height: box.height),
              size: P.lcdSize, color: row.muted ? palette.lcdEmptyInk : palette.lcdInk)
  }
}
#endif
