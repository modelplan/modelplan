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
    systemField = systemLabel(text, size: 12, color: .secondaryLabelColor)
    systemField.isSelectable = selectable
    systemField.maximumNumberOfLines = 0
    systemField.cell?.isScrollable = false
    systemField.cell?.wraps = true
    systemField.lineBreakMode = selectable ? .byCharWrapping : .byWordWrapping
    systemField.alignment = selectable ? .left : .right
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
  func size(fitting width: CGFloat) -> NSSize {
    let size = intrinsicContentSize
    guard size.width > width, let cell = systemField.cell else { return size }
    let wrapped = cell.cellSize(forBounds: NSRect(x: 0, y: 0, width: width, height: 10_000))
    return NSSize(width: width, height: max(size.height, ceil(wrapped.height)))
  }

  public override var intrinsicContentSize: NSSize {
    // The field stays inside the row. Include its drawing inset in the width request.
    let size = systemField.intrinsicContentSize
    let width = max(size.width, systemField.cell?.cellSize.width ?? 0)
    return NSSize(width: text.isEmpty ? 0 : ceil(width), height: max(CGFloat(P.nameHeight), ceil(size.height)))
  }
}

/// A borderless button with the system link colour and keyboard focus.
@MainActor public final class TEWindowLink: NSButton {
  public init(_ title: String, finish: TEWindowFrame.Finish) {
    super.init(frame: .zero)
    self.title = title
    isBordered = false
    font = .systemFont(ofSize: 12)
    contentTintColor = .secondaryLabelColor
    setAccessibilityRole(.link)
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
  public override var acceptsFirstResponder: Bool { isEnabled }
  public override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }
  public override func updateTrackingAreas() {
    super.updateTrackingAreas()
    for area in trackingAreas where area.owner === self { removeTrackingArea(area) }
    addTrackingArea(NSTrackingArea(rect: bounds, options: [.activeInKeyWindow, .mouseEnteredAndExited, .inVisibleRect],
                                   owner: self, userInfo: nil))
  }
  public override func mouseEntered(with event: NSEvent) { contentTintColor = .linkColor }
  public override func mouseExited(with event: NSEvent) { contentTintColor = .secondaryLabelColor }
}
#endif
