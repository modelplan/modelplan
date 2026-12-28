// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import AppKit

/// With the system look every colour is the system's own, which follows the window's appearance.
struct TEWindowPalette {
  typealias S = WindowDesign.Silver
  typealias B = WindowDesign.Black

  let finish: TEWindowFrame.Finish
  private var dark: Bool { finish == .black }
  var appearance: NSAppearance? { NSAppearance(named: dark ? .darkAqua : .aqua) }
  @MainActor var title: NSColor { color(S.title, B.title, system: .windowFrameTextColor) }
  var seam: NSColor { color(S.controlSeam, B.controlSeam) }
  var highlight: NSColor { .white.withAlphaComponent(dark ? B.highlightOpacity : S.highlightOpacity) }
  var lightInk: NSColor { color(S.lightInk, B.lightInk) }
  var well: NSColor { color(S.well, B.well) }
  var wellShade: NSColor { color(S.wellShade, B.wellShade) }
  var rockerOn: NSColor { color(S.rockerOn, B.rockerOn) }
  var rockerOnInk: NSColor { color(S.rockerOnInk, B.rockerOnInk) }
  var rockerOffInk: NSColor { color(S.rockerOffInk, B.rockerOffInk) }
  @MainActor var ink: NSColor { color(S.ink, B.ink, system: .labelColor) }
  @MainActor var ink2: NSColor { color(S.ink2, B.ink2, system: .secondaryLabelColor) }
  @MainActor var ink3: NSColor { color(S.ink3, B.ink3, system: .tertiaryLabelColor) }
  @MainActor var groupLine: NSColor {
    TEWindowLook.isDrawn ? NSColor.black.withAlphaComponent(dark ? B.groupLineOpacity : S.groupLineOpacity) : .separatorColor
  }
  @MainActor var groupLight: NSColor {
    TEWindowLook.isDrawn ? NSColor.white.withAlphaComponent(dark ? B.groupLightOpacity : S.groupLightOpacity) : .clear
  }
  var lcdFace: NSColor { color(S.lcdFace, B.lcdFace) }
  var lcdInk: NSColor { color(S.lcdInk, B.lcdInk) }
  var lcdEmptyInk: NSColor { color(S.lcdEmptyInk, B.lcdEmptyInk) }
  var wellSideShade: NSColor { color(S.wellSideShade, B.wellSideShade) }
  var lcdLip: NSColor { .white.withAlphaComponent(dark ? 0.13 : 0.85) }

  func face(_ style: TEWindowFrame.KeyStyle) -> NSColor {
    switch style {
    case .light: color(S.lightFace, B.lightFace)
    case .grey: color(S.greyFace, B.greyFace)
    case .primary: color(S.primaryFace, B.primaryFace)
    }
  }

  /// The face while the key is held down (P2-39 review, round two, follow-up 3).
  func pressedFace(_ style: TEWindowFrame.KeyStyle) -> NSColor {
    switch style {
    case .light: color(S.pressedFace, B.pressedFace)
    case .grey: color(S.pressedGreyFace, B.pressedGreyFace)
    case .primary: color(S.pressedPrimaryFace, B.pressedPrimaryFace)
    }
  }

  func ink(_ style: TEWindowFrame.KeyStyle) -> NSColor {
    switch style {
    case .light: lightInk
    case .grey: color(S.greyInk, B.greyInk)
    case .primary: color(S.primaryInk, B.primaryInk)
    }
  }

  private func color(_ silver: [Double], _ black: [Double]) -> NSColor {
    Self.rgb(dark ? black : silver)
  }

  @MainActor private func color(_ silver: [Double], _ black: [Double], system: NSColor) -> NSColor {
    TEWindowLook.isDrawn ? color(silver, black) : system
  }

  static func rgb(_ rgb: [Double]) -> NSColor {
    return NSColor(srgbRed: rgb[0] / 255, green: rgb[1] / 255, blue: rgb[2] / 255, alpha: 1)
  }
}

@MainActor enum TEWindowDrawing {
  typealias K = WindowDesign.Key
  typealias T = WindowDesign.Typography

  // Match the prototype's Latin unicode-range, including punctuation embedded in Chinese.
  static func text(_ title: String, size: CGFloat = T.controlSize, weight: Double = T.controlWeight,
                   color: NSColor, tracking: Double = 0) -> NSMutableAttributedString {
    let style: NSFont.Weight = weight == WindowDesign.Page.lcdWeight ? .bold : weight == T.titleWeight ? .semibold : .medium
    guard TEWindowLook.isDrawn else {
      let font = NSFont.systemFont(ofSize: size, weight: weight == T.titleWeight ? .semibold : .regular)
      return NSMutableAttributedString(string: title, attributes: [.font: font, .foregroundColor: color])
    }
    let latin = TEWindowFrame.latinFont(size, style)
    let result = NSMutableAttributedString(string: title, attributes: [.font: latin, .foregroundColor: color])
    if tracking != 0 { result.addAttribute(.kern, value: tracking, range: NSRange(location: 0, length: result.length)) }
    let chinese = NSFont(name: style == .semibold ? T.titleCJKFont : T.controlCJKFont, size: size)
    var offset = 0
    for scalar in title.unicodeScalars {
      defer { offset += scalar.utf16.count }
      switch scalar.value {
      case 0...0xff, 0x2000...0x206f, 0x2190...0x2193, 0x2212, 0x2605: continue
      default:
        let fallback = NSFont.systemFont(ofSize: size, weight: .medium)
        let face = scalar == "⌃" || scalar == "⌥" ? fallback : chinese ?? fallback
        result.addAttribute(.font, value: face, range: NSRange(location: offset, length: scalar.utf16.count))
      }
    }
    return result
  }

  static func printText(_ body: () -> Void) {
    guard TEWindowLook.isDrawn else { return body() }
    let context = NSGraphicsContext.current?.cgContext
    context?.saveGState()
    context?.setShouldSmoothFonts(false)
    body()
    context?.restoreGState()
  }

  static func text(_ title: NSAttributedString, in rect: NSRect, leading: Bool = false) {
    let size = title.size()
    let origin = NSPoint(x: leading ? rect.minX : rect.midX - size.width / 2, y: rect.midY - size.height / 2 + K.textLift)
    printText { title.draw(at: origin) }
  }

  static func fill(_ rect: NSRect, radius: Double, color: NSColor) {
    color.setFill()
    NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius).fill()
  }

  static func focus(_ rect: NSRect, ink: NSColor) {
    let inset = rect.insetBy(dx: K.focusInset, dy: K.focusInset)
    let line = NSBezierPath(roundedRect: inset, xRadius: K.focusRadius, yRadius: K.focusRadius)
    line.lineWidth = K.focusWidth
    ink.setStroke()
    line.stroke()
  }

  static func clipped(_ rect: NSRect, radius: Double, draw: () -> Void) {
    NSGraphicsContext.saveGraphicsState()
    NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius).addClip()
    draw()
    NSGraphicsContext.restoreGraphicsState()
  }

  static func drawKey(_ rect: NSRect, radius: Double, palette: TEWindowPalette, style: TEWindowFrame.KeyStyle,
                      pressed: Bool, enabled: Bool, content: (NSColor) -> Void) {
    let ctx = NSGraphicsContext.current?.cgContext
    ctx?.saveGState()
    if !enabled {
      ctx?.setAlpha(K.disabledOpacity)
      ctx?.beginTransparencyLayer(auxiliaryInfo: nil)
    }
    NSGraphicsContext.saveGraphicsState()
    if !pressed {
      let shadow = NSShadow()
      shadow.shadowOffset = NSSize(width: 0, height: -K.shadowY)
      shadow.shadowBlurRadius = K.shadowBlur
      shadow.shadowColor = NSColor.black.withAlphaComponent(style == .light ? K.lightShadowOpacity : K.darkShadowOpacity)
      shadow.set()
      fill(rect, radius: radius, color: palette.face(style))
    }
    NSGraphicsContext.restoreGraphicsState()
    fill(rect.insetBy(dx: -K.seam, dy: -K.seam), radius: radius + K.seam, color: palette.seam)
    fill(rect, radius: radius, color: pressed ? palette.pressedFace(style) : palette.face(style))
    // Held down: no top highlight and no outer shadow, and (except the dark-faced primary) the same inner shade as the
    // selected section key.
    let darkPrimary = style == .primary && palette.finish == .silver
    if pressed && !darkPrimary {
      clipped(rect, radius: radius) {
        let shade = NSGradient(colors: [NSColor.black.withAlphaComponent(K.pressedInnerShade), NSColor.black.withAlphaComponent(0)])
        shade?.draw(in: NSRect(x: rect.minX, y: rect.maxY - K.insetShade, width: rect.width, height: K.insetShade), angle: 270)
      }
    }
    if !pressed {
      clipped(rect, radius: radius) {
        palette.highlight.setFill()
        NSRect(x: rect.minX, y: rect.maxY - K.highlight, width: rect.width, height: K.highlight).fill()
      }
    }
    content(pressed && darkPrimary ? palette.ink(style).withAlphaComponent(K.pressedInkOpacity) : palette.ink(style))
    if !enabled { ctx?.endTransparencyLayer() }
    ctx?.restoreGState()
  }
}

extension TEWindowDrawing {
  /// The popup face: a light key, the title and the prototype's chevron.
  static func drawPopup(_ ink: NSAttributedString, in bounds: NSRect, palette: TEWindowPalette, pressed: Bool, enabled: Bool,
                        focused: Bool) {
    let p = WindowDesign.Popup.self
    drawKey(bounds, radius: p.radius, palette: palette, style: .light, pressed: pressed, enabled: enabled) { color in
      let label = NSRect(x: bounds.minX + p.leftPad, y: bounds.minY, width: ink.size().width, height: bounds.height)
      text(ink, in: label, leading: true)
      // The prototype chevron: an 8 x 12 box, two round-capped arms (path points in box coordinates, y down).
      let x = label.maxX + p.gap
      let top = bounds.midY + p.arrowHeight / 2
      let q = p.chevron
      for arm in 0..<2 {
        let path = NSBezierPath()
        let base = arm * 6
        for point in 0..<3 {
          let at = NSPoint(x: x + q[base + point * 2], y: top - q[base + point * 2 + 1])
          if point == 0 { path.move(to: at) } else { path.line(to: at) }
        }
        path.lineWidth = p.strokeWidth
        path.lineCapStyle = .round
        path.lineJoinStyle = .round
        color.withAlphaComponent(p.arrowOpacity).setStroke()
        path.stroke()
      }
      if focused { focus(bounds, ink: color) }
    }
  }

  static func rockerWidths(_ labels: [String]) -> [CGFloat] {
    let r = WindowDesign.Rocker.self
    return labels.map { label in
      let ink = text(label, color: .black)
      return max(r.segmentMinWidth, round(ink.size().width + 2 * r.textPad))
    }
  }

  static func drawRocker(_ labels: [String], widths: [CGFloat], selected: Int, in bounds: NSRect, palette: TEWindowPalette,
                         focused: Bool) {
    let r = WindowDesign.Rocker.self
    fill(bounds.insetBy(dx: -r.outsideEdge, dy: -r.outsideEdge), radius: r.radius,
         color: .black.withAlphaComponent(r.outsideDark))
    fill(bounds, radius: r.radius, color: palette.well)
    clipped(bounds, radius: r.radius) {
      let fadeEnd = (r.upperShade - r.upperSolid) / r.upperShade
      let gradient = NSGradient(colors: [palette.well, palette.wellShade, palette.wellShade],
                                atLocations: [0, fadeEnd, 1], colorSpace: .sRGB)
      gradient?.draw(in: NSRect(x: bounds.minX, y: bounds.maxY - r.upperShade, width: bounds.width, height: r.upperShade), angle: 90)
    }
    clipped(bounds, radius: r.radius) {
      let side = NSGradient(colors: [palette.wellSideShade, palette.well])
      side?.draw(in: NSRect(x: bounds.minX, y: bounds.minY, width: r.sideShade, height: bounds.height), angle: 0)
      side?.draw(in: NSRect(x: bounds.maxX - r.sideShade, y: bounds.minY, width: r.sideShade, height: bounds.height), angle: 180)
    }
    var left = bounds.minX + r.inset
    for (index, width) in widths.enumerated() {
      let segment = NSRect(x: left, y: bounds.minY + r.inset, width: width, height: bounds.height - 2 * r.inset)
      let active = index == selected
      if active {
        fill(segment, radius: r.segmentRadius, color: palette.rockerOn)
        clipped(segment, radius: r.segmentRadius) {
          NSColor.black.withAlphaComponent(r.lowerDark).setFill()
          NSRect(x: left, y: segment.minY, width: width, height: r.lowerEdge).fill()
        }
      }
      let ink = active ? palette.rockerOnInk : palette.rockerOffInk
      text(text(index < labels.count ? labels[index] : "", color: ink), in: segment)
      left += width
    }
    if focused { focus(bounds, ink: palette.lightInk) }
  }
}

@MainActor final class TEWindowSectionKey: NSButton {
  let palette: TEWindowPalette
  var onHighlight: ((Bool) -> Void)?

  init(title: String, palette: TEWindowPalette, target: AnyObject, action: Selector) {
    self.palette = palette
    super.init(frame: .zero)
    self.title = title
    self.target = target
    self.action = action
    isBordered = false
    focusRingType = .none
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
  override var acceptsFirstResponder: Bool { isEnabled }
  override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }
  override func becomeFirstResponder() -> Bool { needsDisplay = true; return super.becomeFirstResponder() }
  override func resignFirstResponder() -> Bool { needsDisplay = true; return super.resignFirstResponder() }

  override var isFlipped: Bool { false }

  override func highlight(_ flag: Bool) {
    super.highlight(flag)
    onHighlight?(flag)
  }

  override func draw(_ dirtyRect: NSRect) {
    let t = WindowDesign.Typography.self
    let ink = palette.lightInk
    let legend = TEWindowDrawing.text(title, size: t.sectionSize, weight: t.sectionWeight, color: ink)
    let box = bounds.offsetBy(dx: t.sectionLegendInset, dy: 0)
    TEWindowDrawing.text(legend, in: box, leading: true)
    if window?.firstResponder === self { TEWindowDrawing.focus(bounds, ink: ink) }
  }
}

@MainActor final class TEWindowActionKey: NSButton {
  let palette: TEWindowPalette
  let style: TEWindowFrame.KeyStyle
  private var ink: NSAttributedString {
    TEWindowDrawing.text(title, color: palette.ink(style), tracking: WindowDesign.Typography.keyTracking)
  }

  init(title: String, style: TEWindowFrame.KeyStyle, palette: TEWindowPalette) {
    self.style = style
    self.palette = palette
    super.init(frame: .zero)
    self.title = title
    isBordered = false
    focusRingType = .none
    if style == .primary { keyEquivalent = "\r" }
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
  override var acceptsFirstResponder: Bool { isEnabled }
  override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }
  override var wantsDefaultClipping: Bool { false }
  override var isFlipped: Bool { false }
  override var intrinsicContentSize: NSSize {
    let k = WindowDesign.Key.self
    return NSSize(width: max(k.minimumWidth, ceil(ink.size().width + 2 * k.pad)), height: k.height)
  }

  override func becomeFirstResponder() -> Bool { needsDisplay = true; return super.becomeFirstResponder() }
  override func resignFirstResponder() -> Bool { needsDisplay = true; return super.resignFirstResponder() }

  override func draw(_ dirtyRect: NSRect) {
    TEWindowDrawing.drawKey(bounds, radius: WindowDesign.Key.radius, palette: palette, style: style,
                           pressed: cell?.isHighlighted == true, enabled: isEnabled) { color in
      TEWindowDrawing.text(ink, in: bounds)
      if window?.firstResponder === self { TEWindowDrawing.focus(bounds, ink: color) }
    }
  }
}

/// Paints the popup face while AppKit owns the menu, navigation and accessibility.
@MainActor final class TEWindowPopupKey: NSPopUpButton {
  let palette: TEWindowPalette
  private var ink: NSAttributedString { TEWindowDrawing.text(titleOfSelectedItem ?? "", color: palette.lightInk) }

  init(options: [String], selected: Int, palette: TEWindowPalette) {
    self.palette = palette
    super.init(frame: .zero, pullsDown: false)
    addItems(withTitles: options)
    selectItem(at: selected)
    isBordered = false
    focusRingType = .none
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }
  override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }
  override func becomeFirstResponder() -> Bool { needsDisplay = true; return super.becomeFirstResponder() }
  override func resignFirstResponder() -> Bool { needsDisplay = true; return super.resignFirstResponder() }
  override var wantsDefaultClipping: Bool { false }
  override var isFlipped: Bool { false }
  override var intrinsicContentSize: NSSize {
    let p = WindowDesign.Popup.self
    return NSSize(width: ceil(p.leftPad + ink.size().width + p.gap + p.arrowWidth + p.rightPad),
                  height: WindowDesign.Key.height)
  }
  override func selectItem(at index: Int) {
    let previous = titleOfSelectedItem
    super.selectItem(at: index)
    invalidateIntrinsicContentSize()
    if previous != titleOfSelectedItem { (superview as? TESettingsPage)?.invalidateRowSizes() }
  }

  override func draw(_ dirtyRect: NSRect) {
    TEWindowDrawing.drawPopup(ink, in: bounds, palette: palette, pressed: cell?.isHighlighted == true, enabled: isEnabled,
                              focused: window?.firstResponder === self)
  }
}

@MainActor private final class TEWindowRockerSegments: NSSegmentedControl {
  var palette = TEWindowPalette(finish: .silver)
  override var canBecomeKeyView: Bool { isEnabled && !isHiddenOrHasHiddenAncestor }
  override var wantsDefaultClipping: Bool { false }
  override var isFlipped: Bool { false }
  override func becomeFirstResponder() -> Bool { needsDisplay = true; return super.becomeFirstResponder() }
  override func resignFirstResponder() -> Bool { needsDisplay = true; return super.resignFirstResponder() }

  override func draw(_ dirtyRect: NSRect) {
    let indices = 0..<segmentCount
    TEWindowDrawing.drawRocker(indices.map { label(forSegment: $0) ?? "" }, widths: indices.map { width(forSegment: $0) },
                               selected: selectedSegment, in: bounds, palette: palette,
                               focused: window?.firstResponder === self)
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
  /// A disabled rocker ignores input and is drawn at the shared disabled opacity.
  public var isEnabled: Bool {
    get { segments.isEnabled }
    set {
      segments.isEnabled = newValue
      // A system control dims itself.
      alphaValue = newValue || !TEWindowLook.isDrawn ? 1 : WindowDesign.Page.disabledControlOpacity
    }
  }

  public init(labels: [String], selected: Int, finish: TEWindowFrame.Finish = .silver) {
    let r = WindowDesign.Rocker.self
    var params = TEControlParameters.d26.lever
    params.positions = max(1, labels.count)
    machine = TELeverMachine(selected: selected, params: params, clock: TESystemClock())
    let drawn = TEWindowLook.isDrawn
    let widths = drawn ? TEWindowDrawing.rockerWidths(labels) : []
    if drawn {
      let face = TEWindowRockerSegments(labels: labels, trackingMode: .selectOne, target: nil, action: nil)
      face.palette = TEWindowPalette(finish: finish)
      face.focusRingType = .none
      segments = face
      size = NSSize(width: widths.reduce(2 * r.inset, +), height: r.height)
    } else {
      let control = NSSegmentedControl(labels: labels, trackingMode: .selectOne, target: nil, action: nil)
      segments = control
      size = control.intrinsicContentSize
    }
    super.init(frame: NSRect(origin: .zero, size: size))
    segments.target = self
    segments.action = #selector(selectNativeSegment)
    segments.selectedSegment = machine.selected
    for (index, width) in widths.enumerated() { segments.setWidth(width, forSegment: index) }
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
#endif
