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
  public var onClear: (() -> Void)?

  public init(text: String, empty: Bool = false, finish: TEWindowFrame.Finish) {
    self.text = text
    isEmpty = empty
    palette = TEWindowPalette(finish: finish)
    super.init(frame: .zero)
    setAccessibilityRole(.staticText)
    setAccessibilityLabel(text)
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

  public func setText(_ value: String, empty: Bool) {
    text = value
    isEmpty = empty
    setAccessibilityLabel(value)
    invalidateIntrinsicContentSize()
    needsDisplay = true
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
    NSSize(width: max(P.lcdMinWidth, ceil(P.lcdPad + ink.size().width + (showsClear ? P.lcdGap + clearMark.size().width : 0) + P.lcdPad)),
           height: P.lcdHeight)
  }

  public override func draw(_ dirtyRect: NSRect) {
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
    let point = convert(event.locationInWindow, from: nil)
    if showsClear, point.x >= bounds.maxX - P.lcdPad - clearMark.size().width - P.lcdGap { onClear?() } else { super.mouseDown(with: event) }
  }
}
#endif
