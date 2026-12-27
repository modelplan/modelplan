// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import AppKit

/// The black glass readout of a settings row (the signed prototype's `lcd`).
@MainActor public class TEWindowReadout: NSView {
  typealias P = WindowDesign.Page
  let palette: TEWindowPalette
  public private(set) var text: String
  public private(set) var isEmpty: Bool
  public var clearLabel: String? { didSet { updateAccessibility() } }
  /// Keyboard and accessibility activation ask the host to continue on the replacement control.
  public var onClear: ((Bool) -> Void)? { didSet { updateAccessibility() } }
  fileprivate var systemField: NSTextField?
  private let clear = ReadoutClearButton(frame: .zero)
  var focusView: NSView? { showsClear ? clear : nil }

  public init(text: String, empty: Bool = false, finish: TEWindowFrame.Finish) {
    self.text = text
    isEmpty = empty
    palette = TEWindowPalette(finish: finish)
    super.init(frame: .zero)
    setAccessibilityRole(.staticText)
    if !TEWindowLook.isDrawn { addSystemField() }
    clear.title = "×"
    clear.isBordered = false
    clear.target = self
    clear.action = #selector(clearClicked)
    if systemField == nil { clear.focusRingType = .none }
    addSubview(clear)
    updateAccessibility()
  }

  private func addSystemField() {
    let field = NSTextField(string: text)
    field.isEditable = false
    field.isSelectable = false
    field.alignment = .center
    field.textColor = isEmpty ? .secondaryLabelColor : .labelColor
    field.setAccessibilityElement(false) // The readout carries the value.
    addSubview(field)
    systemField = field
  }

  @objc private func clearClicked() { onClear?(false) }

  private func updateAccessibility() {
    // With a Clear button the chord is its value. Let VoiceOver reach it through the readout.
    setAccessibilityElement(!showsClear)
    setAccessibilityLabel(text)
    clear.isHidden = !showsClear
    clear.setAccessibilityElement(showsClear)
    clear.setAccessibilityRole(.button)
    clear.setAccessibilityLabel(clearLabel)
    clear.needsDisplay = true
    needsLayout = true
  }

  public override func layout() {
    super.layout()
    guard let systemField else {
      clear.frame = clearBounds
      return
    }
    let mark = showsClear ? clear.intrinsicContentSize.width + CGFloat(P.lcdGap) : 0
    systemField.frame = NSRect(x: 0, y: 0, width: max(0, bounds.width - mark), height: bounds.height)
    clear.frame = NSRect(x: max(0, bounds.width - mark) + CGFloat(P.lcdGap), y: 0,
                         width: max(0, mark - CGFloat(P.lcdGap)), height: bounds.height)
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

  public func setText(_ value: String, empty: Bool) {
    text = value
    isEmpty = empty
    updateAccessibility()
    systemField?.stringValue = value
    systemField?.textColor = empty ? .secondaryLabelColor : .labelColor
    invalidateIntrinsicContentSize()
    needsDisplay = true
  }

  private var ink: NSAttributedString {
    let weight = isEmpty ? WindowDesign.Typography.controlWeight : P.lcdWeight
    return TEWindowDrawing.text(text, size: P.lcdSize, weight: weight, color: isEmpty ? palette.lcdEmptyInk : palette.lcdInk,
                                tracking: isEmpty ? 0 : P.lcdTracking)
  }

  fileprivate var clearMark: NSAttributedString {
    TEWindowDrawing.text("×", size: P.lcdSize, color: palette.lcdEmptyInk, tracking: P.lcdTracking)
  }

  private var showsClear: Bool { !isEmpty && onClear != nil }

  private var clearBounds: NSRect {
    let width = P.lcdPad + clearMark.size().width + P.lcdGap
    return NSRect(x: bounds.maxX - width, y: bounds.minY, width: width, height: bounds.height)
  }

  public override var isFlipped: Bool { false }
  public override var wantsDefaultClipping: Bool { false }
  public override var intrinsicContentSize: NSSize {
    if let systemField {
      let mark = showsClear ? CGFloat(P.lcdGap) + clear.intrinsicContentSize.width : 0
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
  }
}

/// AppKit owns the button's hit target and key view. Only the glass draws its own face.
@MainActor private final class ReadoutClearButton: NSButton {
  private var readout: TEWindowReadout? { superview as? TEWindowReadout }
  override var isFlipped: Bool { readout?.systemField == nil ? false : super.isFlipped }
  override var acceptsFirstResponder: Bool { isEnabled }
  override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }
  override func becomeFirstResponder() -> Bool { needsDisplay = true; return super.becomeFirstResponder() }
  override func resignFirstResponder() -> Bool { needsDisplay = true; return super.resignFirstResponder() }
  override func accessibilityValue() -> Any? { readout?.text }

  override func accessibilityPerformPress() -> Bool {
    guard canBecomeKeyView, let clear = readout?.onClear else { return false }
    clear(true)
    return true
  }

  override func keyDown(with event: NSEvent) {
    guard canBecomeKeyView, event.characters == " " else { return super.keyDown(with: event) }
    if !event.isARepeat { readout?.onClear?(true) }
  }

  override func draw(_ dirtyRect: NSRect) {
    guard let readout, readout.systemField == nil else { return super.draw(dirtyRect) }
    let mark = readout.clearMark
    TEWindowDrawing.printText {
      mark.draw(at: NSPoint(x: bounds.maxX - WindowDesign.Page.lcdPad - mark.size().width,
                            y: bounds.midY - mark.size().height / 2 + WindowDesign.Key.textLift))
    }
    if window?.firstResponder === self { TEWindowDrawing.focus(bounds, ink: readout.palette.lcdInk) }
  }
}
#endif
