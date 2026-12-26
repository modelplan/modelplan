// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import AppKit

@MainActor final class TEWindowLabel: NSTextField {
  override func draw(_ dirtyRect: NSRect) {
    TEWindowDrawing.printText { super.draw(dirtyRect) }
  }
}

/// A standard label in the system's font, for the views that otherwise print their own text. The view around it
/// carries the accessible name.
@MainActor func systemLabel(_ text: String, size: CGFloat = NSFont.systemFontSize, color: NSColor = .labelColor,
                            weight: NSFont.Weight = .regular) -> NSTextField {
  let label = NSTextField(labelWithString: text)
  label.font = .systemFont(ofSize: size, weight: weight)
  label.textColor = color
  label.lineBreakMode = .byTruncatingTail
  label.setAccessibilityElement(false)
  return label
}

/// Read-only value text on the right of a settings row (the prototype's `ro`).
@MainActor public final class TEWindowValueText: NSView {
  typealias P = WindowDesign.Page
  private let palette: TEWindowPalette
  public private(set) var text: String
  private var systemField: NSTextField?

  public init(_ text: String, finish: TEWindowFrame.Finish) {
    self.text = text
    palette = TEWindowPalette(finish: finish)
    super.init(frame: .zero)
    setAccessibilityRole(.staticText)
    setAccessibilityLabel(text)
    if !TEWindowLook.isDrawn {
      let field = systemLabel(text, color: .secondaryLabelColor)
      addSubview(field)
      systemField = field
    }
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

  /// An empty string draws nothing and takes no width; a value that is not known yet is empty, never "0".
  public func setText(_ value: String) {
    text = value
    setAccessibilityLabel(value)
    systemField?.stringValue = value
    invalidateIntrinsicContentSize()
    (superview as? TESettingsPage)?.invalidateRowSizes()
    needsDisplay = true
  }

  private var ink: NSAttributedString {
    TEWindowDrawing.text(text, size: P.nameSize,
                         color: palette.ink2)
  }

  public override var isFlipped: Bool { false }
  /// The system look's field is exactly this view. An autoresizing mask would not do: the view has no size yet when
  /// the field is added, so the field would stay one label taller than it and its words would sit above the row.
  public override func layout() {
    super.layout()
    systemField?.frame = bounds
  }
  public override func setFrameSize(_ newSize: NSSize) {
    super.setFrameSize(newSize)
    if systemField != nil { needsLayout = true }
  }
  public override var intrinsicContentSize: NSSize {
    if let systemField {
      // The size the label's frame needs; its intrinsic size leaves out the inset it draws its words with.
      let size = systemField.cell?.cellSize ?? systemField.intrinsicContentSize
      return NSSize(width: text.isEmpty ? 0 : ceil(size.width), height: max(CGFloat(P.nameHeight), ceil(size.height)))
    }
    return text.isEmpty ? NSSize(width: 0, height: P.nameHeight) : NSSize(width: ink.size().width, height: P.nameHeight)
  }

  public override func draw(_ dirtyRect: NSRect) {
    guard systemField == nil, !text.isEmpty else { return }
    let label = ink
    TEWindowDrawing.text(label, in: bounds, leading: true)
  }
}

/// An underlined text link on a settings row (the prototype's `a.lk`); it takes keyboard focus and shows a print-colour ring.
@MainActor public final class TEWindowLink: NSButton {
  typealias P = WindowDesign.Page
  private let palette: TEWindowPalette
  /// The system look: a borderless button in the link colour, drawn and focused by AppKit.
  private let drawn: Bool

  public init(_ title: String, finish: TEWindowFrame.Finish) {
    palette = TEWindowPalette(finish: finish)
    let drawn = TEWindowLook.isDrawn
    self.drawn = drawn
    super.init(frame: .zero)
    self.title = title
    isBordered = false
    if drawn {
      focusRingType = .none
    } else {
      attributedTitle = NSAttributedString(string: title, attributes: [
        .font: NSFont.systemFont(ofSize: NSFont.systemFontSize), .foregroundColor: NSColor.linkColor,
        .underlineStyle: NSUnderlineStyle.single.rawValue,
      ])
    }
    setAccessibilityRole(.link)
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
  public override var wantsDefaultClipping: Bool { false }
  /// A link that cannot be pressed is drawn at the shared disabled opacity, as the window's other controls are. Only
  /// where it paints its own ink: AppKit's link already takes the system's disabled colour.
  public override var isEnabled: Bool {
    didSet { alphaValue = isEnabled || !drawn ? 1 : P.disabledControlOpacity; needsDisplay = true }
  }
  public override var acceptsFirstResponder: Bool { isEnabled }
  public override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }
  public override var isFlipped: Bool { drawn ? false : super.isFlipped }
  public override func becomeFirstResponder() -> Bool { needsDisplay = true; return super.becomeFirstResponder() }
  public override func resignFirstResponder() -> Bool { needsDisplay = true; return super.resignFirstResponder() }

  private var ink: NSAttributedString {
    TEWindowDrawing.text(title, size: P.nameSize, color: palette.ink)
  }

  public override var intrinsicContentSize: NSSize {
    drawn ? NSSize(width: ink.size().width, height: P.nameHeight) : super.intrinsicContentSize
  }

  public override func draw(_ dirtyRect: NSRect) {
    guard drawn else { return super.draw(dirtyRect) }
    let label = ink
    TEWindowDrawing.text(label, in: bounds, leading: true)
    palette.ink3.setFill()
    NSRect(x: 0, y: P.linkUnderlineOffset - P.linkUnderlineWidth, width: bounds.width, height: P.linkUnderlineWidth).fill()
    if window?.firstResponder === self { TEWindowDrawing.focus(bounds.insetBy(dx: -2, dy: -2), ink: palette.ink) }
  }
}
#endif
