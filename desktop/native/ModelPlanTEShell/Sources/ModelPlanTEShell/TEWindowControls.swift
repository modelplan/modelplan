// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import AppKit

typealias WindowDesign = TEDesignParams.WindowFrame

@MainActor struct TEWindowPalette {
  let finish: TEWindowFrame.Finish
  private var dark: Bool { finish == .black }
  var appearance: NSAppearance? { NSAppearance(named: dark ? .darkAqua : .aqua) }
  var ink: NSColor { .labelColor }
  var ink2: NSColor { .secondaryLabelColor }
  var ink3: NSColor { .tertiaryLabelColor }
}

@MainActor enum TEWindowDrawing {
  typealias T = WindowDesign.Typography

  static func text(_ title: String, size: CGFloat, weight: Double = T.controlWeight, color: NSColor) -> NSMutableAttributedString {
    let font = NSFont.systemFont(ofSize: size, weight: weight == T.titleWeight ? .semibold : .regular)
    return NSMutableAttributedString(string: title, attributes: [.font: font, .foregroundColor: color])
  }
}

/// AppKit handles input and accessibility. The lever machine keeps the detent selection consistent.
@MainActor public final class TEWindowRocker: NSView {
  private let segments: NSSegmentedControl
  private let machine: TELeverMachine
  private let size: NSSize
  public var onSelection: ((Int) -> Void)?
  public var selectedSegment: Int { segments.selectedSegment }
  /// The view that takes keyboard focus.
  public var focusView: NSView { segments }
  public var isEnabled: Bool {
    get { segments.isEnabled }
    set { segments.isEnabled = newValue }
  }

  public init(labels: [String], selected: Int, finish: TEWindowFrame.Finish = .silver) {
    var params = TEControlParameters.d26.lever
    params.positions = max(1, labels.count)
    machine = TELeverMachine(selected: selected, params: params, clock: TESystemClock())
    let control = NSSegmentedControl(labels: labels, trackingMode: .selectOne, target: nil, action: nil)
    segments = control
    size = control.intrinsicContentSize
    super.init(frame: NSRect(origin: .zero, size: size))
    segments.target = self
    segments.action = #selector(selectNativeSegment)
    segments.selectedSegment = machine.selected
    segments.frame = bounds
    segments.autoresizingMask = [.width, .height]
    addSubview(segments)
  }

  @available(*, unavailable) required init(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
  public override var intrinsicContentSize: NSSize { size }
  public override var fittingSize: NSSize { size }

  public func selectDetent(_ index: Int) {
    machine.setSelected(index)
    segments.selectedSegment = machine.selected
    segments.needsDisplay = true
  }

  @objc private func selectNativeSegment() {
    selectDetent(segments.selectedSegment)
    onSelection?(selectedSegment)
  }
}
@MainActor public final class SettingsSwitch: NSSwitch {
  private let change: (Bool) -> Void

  public init(name: String, on: Bool = false, change: @escaping (Bool) -> Void) {
    self.change = change
    super.init(frame: .zero)
    controlSize = .regular
    setAccessibilityLabel(name)
    state = on ? .on : .off
    target = self
    action = #selector(changed)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
  @objc private func changed() { change(state == .on) }
}

/// Native radio buttons with a shared selection and one tab stop.
@MainActor public final class SettingsPictures: NSView {
  public enum Kind { case finish, size, position }
  private let kind: Kind
  private let change: (Int) -> Void
  private var buttons: [PictureButton] = []
  private var selected = 0
  var focusView: NSView { buttons[selected] }

  public init(kind: Kind, name: String, labels: [String], change: @escaping (Int) -> Void) {
    self.kind = kind
    self.change = change
    super.init(frame: .zero)
    setAccessibilityElement(true)
    setAccessibilityRole(.radioGroup)
    setAccessibilityLabel(name)
    for (index, title) in labels.enumerated() {
      let button = PictureButton(title: title, target: self, action: #selector(choose(_:)))
      button.tag = index
      button.setButtonType(.radio)
      button.isBordered = false
      button.setAccessibilityLabel(title)
      button.setAccessibilityRole(.radioButton)
      button.image = Self.image(kind, index)
      button.imagePosition = .imageAbove
      button.move = { [weak self] delta in
        guard let self else { return }
        let next = (index + delta + buttons.count) % buttons.count
        choose(buttons[next])
        window?.makeFirstResponder(buttons[next])
      }
      addSubview(button)
      buttons.append(button)
    }
    selectDetent(0)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
  public override var intrinsicContentSize: NSSize {
    kind == .finish ? NSSize(width: 432, height: 90) : NSSize(width: 56 * CGFloat(buttons.count) - 6, height: 66)
  }

  public override func layout() {
    super.layout()
    let pitch = kind == .finish ? bounds.width / 3 : 56
    for (index, button) in buttons.enumerated() {
      button.frame = NSRect(x: CGFloat(index) * pitch, y: 0, width: kind == .finish ? pitch : 50, height: bounds.height)
    }
  }

  public func selectDetent(_ index: Int) {
    guard buttons.indices.contains(index) else { return }
    let previous = selected
    selected = index
    for button in buttons {
      let chosen = button.tag == index
      button.state = chosen ? .on : .off
      button.font = .systemFont(ofSize: 12, weight: chosen ? .semibold : .regular)
      button.setAccessibilityValue(chosen ? 1 : 0)
      button.needsDisplay = true
    }
    if previous != selected { (superview as? TESettingsPage)?.relinkKeyViews() }
  }

  @objc private func choose(_ sender: NSButton) {
    selectDetent(sender.tag)
    change(sender.tag)
  }

  private static func image(_ kind: Kind, _ index: Int) -> NSImage {
    let size = kind == .finish ? NSSize(width: 96, height: 60) : NSSize(width: 50, height: 36)
    return NSImage(size: size, flipped: true) { rect in
      if kind == .finish {
        NSBezierPath(roundedRect: rect, xRadius: 6, yRadius: 6).addClip()
        for dark in [false, true] where index == 0 || index == (dark ? 2 : 1) {
          NSGraphicsContext.saveGraphicsState()
          if index == 0 { NSRect(x: dark ? 48 : 0, y: 0, width: 48, height: 60).clip() }
          drawDeck(dark: dark)
          NSGraphicsContext.restoreGraphicsState()
        }
      } else {
        drawBar(kind, index, in: rect)
      }
      return true
    }
  }

  nonisolated private static func drawDeck(dark: Bool) {
    func fill(_ box: NSRect, _ color: NSColor, radius: CGFloat = 1) {
      color.setFill()
      NSBezierPath(roundedRect: box, xRadius: radius, yRadius: radius).fill()
    }
    let desktop = dark ? NSColor(srgbRed: 28/255, green: 29/255, blue: 33/255, alpha: 1)
                       : NSColor(srgbRed: 238/255, green: 239/255, blue: 237/255, alpha: 1)
    let body = dark ? NSColor(srgbRed: 48/255, green: 49/255, blue: 52/255, alpha: 1)
                    : NSColor(srgbRed: 213/255, green: 215/255, blue: 217/255, alpha: 1)
    let screen = NSColor(srgbRed: 9/255, green: 9/255, blue: 11/255, alpha: 1)
    let key = dark ? NSColor(white: 0.32, alpha: 1) : NSColor(white: 0.72, alpha: 1)
    fill(NSRect(x: 0, y: 0, width: 96, height: 60), desktop)
    fill(NSRect(x: 20, y: 4.5, width: 56, height: 51), body, radius: 4)
    fill(NSRect(x: 30, y: 9.5, width: 44, height: 34.5), screen, radius: 2)
    for i in 0..<3 {
      fill(NSRect(x: 34, y: 17 + 6 * CGFloat(i), width: 20 + 3 * CGFloat(i), height: 1), key.withAlphaComponent(0.35))
    }
    for i in 0..<7 { fill(NSRect(x: 22, y: 10 + 5 * CGFloat(i), width: 6, height: 4), key) }
    for i in 0..<4 {
      fill(NSRect(x: 30 + 9 * CGFloat(i), y: 6, width: 8, height: 2), key)
      for j in 0..<2 { fill(NSRect(x: 22 + 6 * CGFloat(i), y: 46 + 4 * CGFloat(j), width: 5, height: 3), key) }
    }
    fill(NSRect(x: 48, y: 46, width: 14, height: 7), screen)
    fill(NSRect(x: 66, y: 47.5, width: 5, height: 5),
         NSColor(srgbRed: 224/255, green: 97/255, blue: 78/255, alpha: 1), radius: 2.5)
  }

  nonisolated private static func drawBar(_ kind: Kind, _ index: Int, in rect: NSRect) {
    let scale: CGFloat = kind == .size ? [0.8, 1, 1.25][index] : 0.8
    let width = 10 * scale
    let height = 20 * scale
    var x = rect.midX - width / 2
    if kind == .position {
      let screen = rect.insetBy(dx: 6, dy: 6)
      QuotaBarIllustration.screen(screen)
      x = [screen.minX + 1, screen.maxX - width - 1, x][index]
    }
    QuotaBarIllustration.bar(NSRect(x: x, y: rect.midY - height / 2, width: width, height: height))
  }
}

/// The same miniature appears in the size, position and collapse controls.
public enum QuotaBarIllustration {
  public static func screen(_ rect: NSRect) {
    let outline = NSBezierPath(roundedRect: rect, xRadius: 3, yRadius: 3)
    NSColor.labelColor.withAlphaComponent(0.08).setFill()
    outline.fill()
    NSColor.separatorColor.setStroke()
    outline.stroke()
  }

  public static func bar(_ rect: NSRect) {
    let outline = NSBezierPath(roundedRect: rect, xRadius: 2, yRadius: 2)
    NSGraphicsContext.saveGraphicsState()
    outline.addClip()
    NSColor.secondaryLabelColor.setFill()
    rect.fill()
    let header = rect.height * 0.25
    let top = NSGraphicsContext.current?.isFlipped == true ? rect.minY : rect.maxY - header
    NSColor.labelColor.setFill()
    NSRect(x: rect.minX, y: top, width: rect.width, height: header).fill()
    NSColor.windowBackgroundColor.setFill()
    for index in 1...3 {
      let y = rect.minY + rect.height * CGFloat(index) / 4
      NSRect(x: rect.minX, y: y - 0.5, width: rect.width, height: 1).fill()
    }
    NSGraphicsContext.restoreGraphicsState()
  }
}

@MainActor private final class PictureButton: NSButton {
  override var isFlipped: Bool { false }
  var move: ((Int) -> Void)?
  override func keyDown(with event: NSEvent) {
    switch event.keyCode {
    case 123, 126: move?(-1)
    case 124, 125: move?(1)
    case 49: performClick(nil)
    default: super.keyDown(with: event)
    }
  }

  override func draw(_ dirtyRect: NSRect) {
    guard let image else { return }
    let preview = NSRect(x: bounds.midX - image.size.width / 2, y: bounds.height - image.size.height - 7,
                         width: image.size.width, height: image.size.height)
    image.draw(in: preview)
    if state == .on {
      let frame = image.size.width == 96 ? preview.insetBy(dx: -3, dy: -3) : preview.insetBy(dx: 1, dy: 1)
      let path = NSBezierPath(roundedRect: frame, xRadius: 9, yRadius: 9)
      NSColor.controlAccentColor.setStroke()
      path.lineWidth = 2
      path.stroke()
    }
    let text = TEWindowDrawing.text(title, size: 12, weight: state == .on ? 600 : 400, color: .labelColor)
    text.draw(at: NSPoint(x: bounds.midX - text.size().width / 2, y: 7))
    if window?.firstResponder === self {
      NSColor.keyboardFocusIndicatorColor.setStroke()
      NSBezierPath(roundedRect: bounds.insetBy(dx: 1, dy: 1), xRadius: 7, yRadius: 7).stroke()
    }
  }
}
#endif
