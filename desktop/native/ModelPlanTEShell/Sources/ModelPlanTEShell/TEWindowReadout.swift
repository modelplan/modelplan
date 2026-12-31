// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import AppKit

/// A read-only field with an optional clear button.
@MainActor public class TEWindowReadout: NSView {
  typealias P = WindowDesign.Page
  public private(set) var text: String
  public private(set) var isEmpty: Bool
  public var onClear: (() -> Void)? {
    didSet {
      systemClear.isHidden = !showsClear
      invalidateIntrinsicContentSize()
      needsLayout = true
    }
  }
  private let systemField = NSTextField()
  private let systemClear = NSButton()

  public init(text: String, empty: Bool = false, finish: TEWindowFrame.Finish) {
    self.text = text
    isEmpty = empty
    super.init(frame: .zero)
    setAccessibilityRole(.staticText)
    setAccessibilityLabel(text)
    let field = systemField
    field.stringValue = text
    field.isEditable = false
    field.isSelectable = false
    field.alignment = .center
    field.textColor = isEmpty ? .secondaryLabelColor : .labelColor
    field.setAccessibilityElement(false) // The readout carries the value.
    let clear = systemClear
    clear.title = "×"
    clear.target = self
    clear.action = #selector(clearPressed)
    clear.isBordered = false
    clear.isHidden = true
    addSubview(field)
    addSubview(clear)
  }

  @objc private func clearPressed() { onClear?() }

  public override func layout() {
    super.layout()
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
    systemField.stringValue = value
    systemField.textColor = empty ? .secondaryLabelColor : .labelColor
    systemClear.isHidden = !showsClear
    invalidateIntrinsicContentSize()
    needsDisplay = true
    needsLayout = true
  }

  private var showsClear: Bool { !isEmpty && onClear != nil }

  public override var isFlipped: Bool { false }
  public override var intrinsicContentSize: NSSize {
    let mark = showsClear ? CGFloat(P.lcdGap) + systemClear.intrinsicContentSize.width : 0
    let words = ceil(systemField.attributedStringValue.size().width) + 2 * CGFloat(P.lcdPad)
    return NSSize(width: max(CGFloat(P.lcdMinWidth), words) + mark,
                  height: max(CGFloat(P.lcdHeight), systemField.intrinsicContentSize.height))
  }
}
#endif
