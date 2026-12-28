// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import AppKit

/// The black glass readout of a settings row (the signed prototype's `lcd`). It only displays; a host subclass or
/// wrapper decides how its value is edited.
@MainActor public class TEWindowReadout: NSView {
  typealias P = WindowDesign.Page
  let palette: TEWindowPalette
  public private(set) var text: String
  public private(set) var isEmpty: Bool
  public var onClear: (() -> Void)? { didSet { systemClear?.isHidden = !showsClear } }
  /// The system look: a standard field, and a button for what a click on the glass's mark does.
  private var systemField: NSTextField?
  private var systemClear: NSButton?

  public init(text: String, empty: Bool = false, finish: TEWindowFrame.Finish) {
    self.text = text
    isEmpty = empty
    palette = TEWindowPalette(finish: finish)
    super.init(frame: .zero)
    setAccessibilityRole(.staticText)
    setAccessibilityLabel(text)
    if !TEWindowLook.isDrawn { addSystemControls() }
  }

  private func addSystemControls() {
    let field = NSTextField(string: text)
    field.isEditable = false
    field.isSelectable = false
    field.alignment = .center
    field.textColor = isEmpty ? .secondaryLabelColor : .labelColor
    field.setAccessibilityElement(false) // The readout carries the value.
    let clear = NSButton(title: "×", target: self, action: #selector(clearPressed))
    clear.isBordered = false
    clear.isHidden = true
    addSubview(field)
    addSubview(clear)
    systemField = field
    systemClear = clear
  }

  @objc private func clearPressed() { onClear?() }

  public override func layout() {
    super.layout()
    guard let systemField, let systemClear else { return }
    let mark = showsClear ? systemClear.intrinsicContentSize.width + CGFloat(P.lcdGap) : 0
    systemField.frame = NSRect(x: 0, y: 0, width: max(0, bounds.width - mark), height: bounds.height)
    systemClear.frame = NSRect(x: max(0, bounds.width - mark) + CGFloat(P.lcdGap), y: 0,
                               width: max(0, mark - CGFloat(P.lcdGap)), height: bounds.height)
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

  public func setText(_ value: String, empty: Bool) {
    text = value
    isEmpty = empty
    setAccessibilityLabel(value)
    systemField?.stringValue = value
    systemField?.textColor = empty ? .secondaryLabelColor : .labelColor
    systemClear?.isHidden = !showsClear
    invalidateIntrinsicContentSize()
    needsDisplay = true
    needsLayout = true
  }

  private var ink: NSAttributedString {
    let weight = isEmpty ? WindowDesign.Typography.controlWeight : P.lcdWeight
    return TEWindowDrawing.text(text, size: P.lcdSize, weight: weight, color: isEmpty ? palette.lcdEmptyInk : palette.lcdInk,
                                tracking: isEmpty ? 0 : P.lcdTracking)
  }

  private var clearMark: NSAttributedString {
    TEWindowDrawing.text("×", size: P.lcdSize, color: palette.lcdEmptyInk, tracking: P.lcdTracking)
  }

  private var showsClear: Bool { !isEmpty && onClear != nil }

  public override var isFlipped: Bool { false }
  public override var wantsDefaultClipping: Bool { false }
  public override var intrinsicContentSize: NSSize {
    if let systemField, let systemClear {
      let mark = showsClear ? CGFloat(P.lcdGap) + systemClear.intrinsicContentSize.width : 0
      let words = ceil(systemField.attributedStringValue.size().width) + 2 * CGFloat(P.lcdPad)
      return NSSize(width: max(CGFloat(P.lcdMinWidth), words) + mark,
                    height: max(CGFloat(P.lcdHeight), systemField.intrinsicContentSize.height))
    }
    return NSSize(width: max(P.lcdMinWidth, ceil(P.lcdPad + ink.size().width + (showsClear ? P.lcdGap + clearMark.size().width : 0) + P.lcdPad)),
           height: P.lcdHeight)
  }

  public override func draw(_ dirtyRect: NSRect) {
    guard systemField == nil else { return }
    NSGraphicsContext.saveGraphicsState()
    palette.lcdLip.setFill()
    NSBezierPath(roundedRect: bounds.offsetBy(dx: 0, dy: -1), xRadius: P.lcdRadius, yRadius: P.lcdRadius).fill()
    NSGraphicsContext.restoreGraphicsState()
    TEWindowDrawing.fill(bounds, radius: P.lcdRadius, color: palette.lcdFace)
    TEWindowDrawing.clipped(bounds, radius: P.lcdRadius) {
      NSColor.black.withAlphaComponent(0.9).setFill()
      NSRect(x: bounds.minX, y: bounds.maxY - 1, width: bounds.width, height: 1).fill()
    }
    let label = ink
    let size = label.size()
    TEWindowDrawing.printText { label.draw(at: NSPoint(x: P.lcdPad, y: bounds.midY - size.height / 2 + WindowDesign.Key.textLift)) }
    if showsClear {
      let mark = clearMark
      TEWindowDrawing.printText {
        mark.draw(at: NSPoint(x: bounds.maxX - P.lcdPad - mark.size().width, y: bounds.midY - mark.size().height / 2 + WindowDesign.Key.textLift))
      }
    }
  }

  public override func mouseDown(with event: NSEvent) {
    guard systemField == nil else { return super.mouseDown(with: event) }
    let point = convert(event.locationInWindow, from: nil)
    if showsClear, point.x >= bounds.maxX - P.lcdPad - clearMark.size().width - P.lcdGap { onClear?() } else { super.mouseDown(with: event) }
  }
}
#endif
