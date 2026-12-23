// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import AppKit

@MainActor final class TEWindowLabel: NSTextField {
  override func draw(_ dirtyRect: NSRect) {
    TEWindowDrawing.printText { super.draw(dirtyRect) }
  }
}

/// Read-only value text on the right of a settings row (the prototype's `ro`).
@MainActor public final class TEWindowValueText: NSView {
  typealias P = WindowDesign.Page
  private let palette: TEWindowPalette
  public private(set) var text: String

  public init(_ text: String, finish: TEWindowFrame.Finish) {
    self.text = text
    palette = TEWindowPalette(finish: finish)
    super.init(frame: .zero)
    setAccessibilityRole(.staticText)
    setAccessibilityLabel(text)
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

  /// An empty string draws nothing and takes no width; a value that is not known yet is empty, never "0".
  public func setText(_ value: String) {
    text = value
    setAccessibilityLabel(value)
    invalidateIntrinsicContentSize()
    (superview as? TESettingsPage)?.invalidateRowSizes()
    needsDisplay = true
  }

  private var ink: NSAttributedString {
    TEWindowDrawing.text(text, size: P.nameSize,
                         color: palette.ink2)
  }

  public override var isFlipped: Bool { false }
  public override var intrinsicContentSize: NSSize {
    text.isEmpty ? NSSize(width: 0, height: P.nameHeight) : NSSize(width: ink.size().width, height: P.nameHeight)
  }

  public override func draw(_ dirtyRect: NSRect) {
    guard !text.isEmpty else { return }
    let label = ink
    TEWindowDrawing.text(label, in: bounds, leading: true)
  }
}

/// An underlined text link on a settings row (the prototype's `a.lk`); it takes keyboard focus and shows a print-colour ring.
@MainActor public final class TEWindowLink: NSButton {
  typealias P = WindowDesign.Page
  private let palette: TEWindowPalette

  public init(_ title: String, finish: TEWindowFrame.Finish) {
    palette = TEWindowPalette(finish: finish)
    super.init(frame: .zero)
    self.title = title
    isBordered = false
    focusRingType = .none
    setAccessibilityRole(.link)
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
  public override var wantsDefaultClipping: Bool { false }
  public override var acceptsFirstResponder: Bool { isEnabled }
  public override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }
  public override var isFlipped: Bool { false }
  public override func becomeFirstResponder() -> Bool { needsDisplay = true; return super.becomeFirstResponder() }
  public override func resignFirstResponder() -> Bool { needsDisplay = true; return super.resignFirstResponder() }

  private var ink: NSAttributedString {
    TEWindowDrawing.text(title, size: P.nameSize, color: palette.ink)
  }

  public override var intrinsicContentSize: NSSize { NSSize(width: ink.size().width, height: P.nameHeight) }

  public override func draw(_ dirtyRect: NSRect) {
    let label = ink
    TEWindowDrawing.text(label, in: bounds, leading: true)
    palette.ink3.setFill()
    NSRect(x: 0, y: P.linkUnderlineOffset - P.linkUnderlineWidth, width: bounds.width, height: P.linkUnderlineWidth).fill()
    if window?.firstResponder === self { TEWindowDrawing.focus(bounds.insetBy(dx: -2, dy: -2), ink: palette.ink) }
  }
}
#endif
