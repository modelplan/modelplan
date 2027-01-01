// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import AppKit

/// The enclosing view carries the accessible name.
@MainActor func systemLabel(_ text: String, size: CGFloat = NSFont.systemFontSize, color: NSColor = .labelColor,
                            weight: NSFont.Weight = .regular) -> NSTextField {
  let label = NSTextField(labelWithString: text)
  label.font = .systemFont(ofSize: size, weight: weight)
  label.textColor = color
  label.lineBreakMode = .byTruncatingTail
  label.setAccessibilityElement(false)
  return label
}

/// Read-only value text on the right of a settings row.
@MainActor public final class TEWindowValueText: NSView {
  typealias P = WindowDesign.Page
  public private(set) var text: String
  private let systemField: NSTextField

  public init(_ text: String, finish: TEWindowFrame.Finish, selectable: Bool = false) {
    self.text = text
    systemField = systemLabel(text, color: .secondaryLabelColor)
    systemField.isSelectable = selectable
    if selectable {
      systemField.maximumNumberOfLines = 0
      systemField.cell?.isScrollable = false
      systemField.cell?.wraps = true
      systemField.lineBreakMode = .byCharWrapping
    }
    super.init(frame: .zero)
    setAccessibilityRole(.staticText)
    setAccessibilityLabel(text)
    addSubview(systemField)
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

  /// An empty string draws nothing and takes no width; a value that is not known yet is empty, never "0".
  public func setText(_ value: String) {
    text = value
    setAccessibilityLabel(value)
    systemField.stringValue = value
    invalidateIntrinsicContentSize()
    (superview as? TESettingsPage)?.invalidateRowSizes()
    needsDisplay = true
  }

  public override var isFlipped: Bool { false }
  /// The system look's field is exactly this view. An autoresizing mask would not do: the view has no size yet when
  /// the field is added, so the field would stay one label taller than it and its words would sit above the row.
  public override func layout() {
    super.layout()
    systemField.frame = bounds
  }
  public override func setFrameSize(_ newSize: NSSize) {
    super.setFrameSize(newSize)
    needsLayout = true
  }
  func size(fittingWidth width: CGFloat) -> NSSize {
    let natural = intrinsicContentSize
    guard natural.width > width, let cell = systemField.cell else { return natural }
    let bounds = NSRect(x: 0, y: 0, width: width, height: .greatestFiniteMagnitude)
    return NSSize(width: width, height: max(natural.height, ceil(cell.cellSize(forBounds: bounds).height)))
  }

  public override var intrinsicContentSize: NSSize {
    // The label's intrinsic size leaves out the inset it draws its words with.
    let size = systemField.cell?.cellSize ?? systemField.intrinsicContentSize
    return NSSize(width: text.isEmpty ? 0 : ceil(size.width), height: max(CGFloat(P.nameHeight), ceil(size.height)))
  }
}

/// A borderless button with the system link colour and keyboard focus.
@MainActor public final class TEWindowLink: NSButton {
  public init(_ title: String, finish: TEWindowFrame.Finish) {
    super.init(frame: .zero)
    self.title = title
    isBordered = false
    attributedTitle = NSAttributedString(string: title, attributes: [
      .font: NSFont.systemFont(ofSize: NSFont.systemFontSize), .foregroundColor: NSColor.linkColor,
      .underlineStyle: NSUnderlineStyle.single.rawValue,
    ])
    setAccessibilityRole(.link)
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
  public override var acceptsFirstResponder: Bool { isEnabled }
  public override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }
}
#endif
