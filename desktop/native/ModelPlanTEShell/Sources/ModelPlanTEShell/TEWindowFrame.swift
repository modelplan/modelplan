// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import AppKit
import Metal
import ModelPlanShellInterface

/// Shared body and navigation for a native TE window. Hosts provide their own pane content.
@MainActor public final class TEWindowFrame: NSView {
  /// The app supplies the same checked variable font as the Deck. Standalone shell tools have no app bundle.
  public static var latinFont: (CGFloat, NSFont.Weight) -> NSFont = { .systemFont(ofSize: $0, weight: $1) }
  public enum Finish: String, CaseIterable, Sendable { case silver, black }
  public enum KeyStyle: Sendable { case light, grey, primary }

  public let bodyView = NSView()
  /// The whole right side scrolls as one when a page is taller than the display allows (#3151).
  private let bodyScroll = NSScrollView()
  private var requestedBodyHeight: CGFloat?
  /// The tallest content the window may take; nil means what fits the window's display.
  public var maximumContentHeight: CGFloat?
  public private(set) var selectedSection: String?
  public var onSelectSection: ((String) -> Void)?
  public let finish: Finish
  let surface: TELayout.Surface
  private let palette: TEWindowPalette
  private var pressedSection: String?
  /// Nil with the system look, which draws no plate and needs nothing from the reserved bundle.
  private let renderer: TEShellRenderer?
  private let template: TEShellScene?
  private let drawn: Bool
  private let plate = NSImageView()
  private let windowTitle = TEWindowLabel(labelWithString: "")
  /// The one status line, under the page and outside what scrolls; there only while it says something (#3151).
  private let statusLine = NSTextField(wrappingLabelWithString: "")
  public private(set) var statusText: String?
  private let navigation: [TELayout.Part]
  public private(set) var navigationKeys: [NSButton] = []
  private(set) var materialRenderCount = 0
  private(set) var materialError: Error?
  private var cachedPlate: PlateKey?
  private struct PlateKey: Equatable {
    let width, height, scale: Double
    let selection: String?
    let pressed: String?
  }

  public override var isFlipped: Bool { true }

  public init(surface: TELayout.Surface, finish: Finish, device: MTLDevice? = MTLCreateSystemDefaultDevice(),
              navigationTitles: [String: String] = [:]) throws {
    self.surface = surface
    self.finish = finish
    palette = TEWindowPalette(finish: finish)
    let drawn = TEWindowLook.isDrawn
    self.drawn = drawn
    if drawn {
      renderer = try TEShellRenderer(device: device)
      template = try TEShellScene.bundled(finish.rawValue)
    } else {
      renderer = nil
      template = nil
    }
    navigation = surface.parts.filter { $0.kind == .key && $0.section == "navigation" }
      .sorted { ($0.focusIndex ?? Int.max) < ($1.focusIndex ?? Int.max) }
    selectedSection = navigation.first?.id
    super.init(frame: NSRect(x: 0, y: 0, width: surface.width, height: surface.height))
    wantsLayer = true
    layer?.masksToBounds = true
    plate.imageScaling = .scaleAxesIndependently
    plate.setAccessibilityElement(false)
    if drawn { addSubview(plate) }
    let clip = TEWindowTopClipView()
    clip.drawsBackground = false
    bodyScroll.contentView = clip
    bodyScroll.documentView = bodyView
    bodyScroll.drawsBackground = false
    bodyScroll.borderType = .noBorder
    bodyScroll.hasVerticalScroller = true
    bodyScroll.autohidesScrollers = true
    bodyScroll.scrollerStyle = .overlay
    addSubview(bodyScroll)
    windowTitle.alignment = .center
    windowTitle.textColor = palette.title
    windowTitle.setAccessibilityElement(false) // The window itself exposes the title.
    if drawn { addSubview(windowTitle) }
    statusLine.isHidden = true
    statusLine.setAccessibilityIdentifier("settings.status")
    addSubview(statusLine)
    for part in navigation {
      let button = sectionKey(part.id, title: navigationTitles[part.id] ?? part.id)
      button.identifier = NSUserInterfaceItemIdentifier(part.id)
      button.setAccessibilityIdentifier(part.id)
      if let last = navigationKeys.last { last.nextKeyView = button }
      navigationKeys.append(button)
      addSubview(button)
    }
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

  /// The drawn key prints its legend on the plate; the system one is a standard button that stays pushed in.
  private func sectionKey(_ id: String, title: String) -> NSButton {
    guard drawn else {
      let button = NSButton(title: title, target: self, action: #selector(selectKey(_:)))
      button.setButtonType(.pushOnPushOff)
      button.bezelStyle = .recessed
      button.alignment = .left
      return button
    }
    let button = TEWindowSectionKey(title: title, palette: palette, target: self, action: #selector(selectKey(_:)))
    button.onHighlight = { [weak self] down in
      guard let self else { return }
      let newValue = down ? id : nil
      guard self.pressedSection != newValue else { return }
      self.pressedSection = newValue
      self.needsLayout = true
    }
    return button
  }

  /// The strip the drawn title bar takes off the top of the content; a system title bar is not part of the content.
  private var titlebarHeight: Double { surface.parts.first { $0.id == "titlebar" }?.rect.h ?? 0 }
  public var headerHeight: CGFloat { drawn ? CGFloat(titlebarHeight) : 0 }
  /// How far the system look moves everything up, into the strip it does not draw.
  private var lift: Double { drawn ? 0 : titlebarHeight }
  private var minimumContentSize: NSSize { NSSize(width: surface.width, height: surface.height - lift) }
  private var windowStyle: NSWindow.StyleMask {
    drawn ? [.titled, .closable, .miniaturizable, .fullSizeContentView] : [.titled, .closable, .miniaturizable]
  }

  public func makeWindow(title: String, above widgetLevel: NSWindow.Level? = nil) -> NSWindow {
    let window = TEFrameWindow(contentRect: NSRect(origin: .zero, size: minimumContentSize), styleMask: windowStyle,
                               backing: .buffered, defer: false)
    install(in: window, title: title)
    if let widgetLevel { window.level = NSWindow.Level(rawValue: widgetLevel.rawValue + 1) }
    return window
  }

  public func install(in window: NSWindow, title: String) {
    window.contentView = self
    window.styleMask = windowStyle
    window.appearance = palette.appearance
    if drawn {
      window.titlebarAppearsTransparent = true
      window.titleVisibility = .hidden
      window.backgroundColor = .clear
      window.isOpaque = false
    }
    window.isReleasedWhenClosed = false
    window.standardWindowButton(.zoomButton)?.isEnabled = false
    window.contentMinSize = minimumContentSize
    window.setContentSize(window.contentMinSize)
    window.initialFirstResponder = navigationKeys.first
    setTitle(title, in: window)
    positionTrafficLights()
  }

  public func setTitle(_ title: String, in window: NSWindow) {
    window.title = title
    setLegend(title)
  }

  public func setLegend(_ title: String) {
    // #3274: a system title bar shows the window's own title, so the page's name goes there.
    if !drawn { window?.title = title }
    let t = WindowDesign.Typography.self
    let legend = TEWindowDrawing.text(title, size: t.titleSize, weight: t.titleWeight, color: palette.title)
    let style = NSMutableParagraphStyle()
    style.alignment = .center
    legend.addAttribute(.paragraphStyle, value: style, range: NSRange(location: 0, length: legend.length))
    windowTitle.attributedStringValue = legend
  }

  public static func noticeText(_ text: String) -> NSAttributedString {
    TEWindowDrawing.text(text, size: WindowDesign.Page.nameSize, color: .textColor)
  }

  public func setDefaultKey(_ button: NSButton?) {
    window?.defaultButtonCell?.keyEquivalent = ""
    window?.defaultButtonCell = button?.cell as? NSButtonCell
    button?.keyEquivalent = "\r"
  }

  public func setBodyHeight(_ height: CGFloat, reduceMotion: Bool) {
    guard let window, height.isFinite, height >= 0 else { return }
    requestedBodyHeight = height
    needsLayout = true
    fitWindow(animate: window.isVisible && !reduceMotion)
    // A height that arrives from inside a layout pass can leave the window behind its content, which cuts the title and
    // the window buttons off at the top; look again once that pass has ended.
    DispatchQueue.main.async { [weak self] in self?.fitWindow(animate: false) }
  }

  /// Says `text` in ink under the page, in the page's column, and gives it room; nil takes the line away.
  public func setStatus(_ text: String?) {
    guard text != statusText else { return }
    statusText = text
    statusLine.attributedStringValue = TEWindowDrawing.text(text ?? "", size: WindowDesign.Page.noteSize, color: palette.ink)
    statusLine.isHidden = text == nil
    needsLayout = true
    fitWindow(animate: false)
    DispatchQueue.main.async { [weak self] in self?.fitWindow(animate: false) }
    if text != nil { NSAccessibility.post(element: statusLine, notification: .valueChanged) }
  }

  private var navigationWidth: CGFloat { navigation.compactMap { $0.rect.x + $0.rect.w }.max().map { $0 + 16 } ?? 0 }

  private var statusSize: NSSize {
    typealias P = WindowDesign.Page
    let width = max(1, CGFloat(surface.width) - navigationWidth - P.padLeft - P.padRight)
    let height = statusLine.cell?.cellSize(forBounds: NSRect(x: 0, y: 0, width: width, height: 10_000)).height ?? 0
    return NSSize(width: width, height: ceil(height))
  }

  /// What the line takes off the bottom of the window, its margin included.
  private var statusRoom: CGFloat { statusText == nil ? 0 : statusSize.height + CGFloat(WindowDesign.Page.padBottom) }

  private func fitWindow(animate: Bool) {
    guard let window, window.contentView === self, let requestedBodyHeight else { return }
    let header = headerHeight
    let display = (window.screen ?? NSScreen.main)?.visibleFrame
    let tallest = maximumContentHeight
      ?? display.map { window.contentRect(forFrameRect: $0).height } ?? .greatestFiniteMagnitude
    let wholeHeight = max(minimumContentSize.height, min(requestedBodyHeight + header + statusRoom, tallest))
    let shown = window.contentRect(forFrameRect: window.frame).height
    guard abs(bounds.height - wholeHeight) > 0.5 || abs(shown - wholeHeight) > 0.5 else { return }
    let content = NSRect(x: 0, y: 0, width: surface.width, height: wholeHeight)
    let size = window.frameRect(forContentRect: content).size
    var frame = NSRect(x: window.frame.minX, y: window.frame.maxY - size.height, width: size.width, height: size.height)
    // A window that grows downwards stays on its display.
    if maximumContentHeight == nil, window.isVisible, let display, frame.minY < display.minY, size.height > window.frame.height {
      frame.origin.y = display.minY
    }
    window.setFrame(frame, display: true, animate: animate)
    // The content follows the window, whatever the window made of the request.
    let actual = window.contentRect(forFrameRect: window.frame).height
    if abs(bounds.height - actual) > 0.5 { setFrameSize(NSSize(width: surface.width, height: actual)) }
  }

  /// A new page starts at its top.
  public func scrollBodyToTop() {
    bodyScroll.contentView.scroll(to: .zero)
    bodyScroll.reflectScrolledClipView(bodyScroll.contentView)
  }

  public func selectSection(_ id: String) {
    guard selectedSection != id, navigation.contains(where: { $0.id == id }) else { return }
    selectedSection = id
    needsLayout = true
  }

  @objc private func selectKey(_ sender: NSButton) {
    guard let id = sender.identifier?.rawValue else { return }
    selectSection(id)
    if !drawn { sender.state = .on } // A press on the selected key would let it out again.
    onSelectSection?(id)
  }

  public override func viewDidChangeBackingProperties() {
    super.viewDidChangeBackingProperties()
    needsLayout = true
  }

  public override func layout() {
    super.layout()
    let top = headerHeight
    typealias T = WindowDesign.Typography
    windowTitle.frame = NSRect(x: T.titleInset, y: T.titleTop, width: max(0, bounds.width - 2 * T.titleInset),
                               height: T.titleHeight)
    positionTrafficLights()
    let navWidth = navigationWidth
    let room = statusRoom
    bodyScroll.frame = NSRect(x: navWidth, y: top, width: max(0, bounds.width - navWidth), height: max(0, bounds.height - top - room))
    if room > 0 {
      statusLine.frame = NSRect(x: navWidth + CGFloat(WindowDesign.Page.padLeft), y: bounds.height - room,
                                width: statusSize.width, height: statusSize.height)
    }
    let body = NSSize(width: bodyScroll.frame.width, height: max(bodyScroll.frame.height, requestedBodyHeight ?? 0))
    if bodyView.frame.size != body || bodyView.frame.origin != .zero { bodyView.frame = NSRect(origin: .zero, size: body) }
    for (key, part) in zip(navigationKeys, navigation) {
      let r = part.rect
      key.frame = NSRect(x: r.x, y: r.y - lift, width: r.w, height: r.h)
      if !drawn { key.state = part.id == selectedSection ? .on : .off }
      key.setAccessibilityValue(part.id == selectedSection ? 1 : 0)
    }
    guard drawn else { return }
    let key = PlateKey(width: bounds.width, height: bounds.height, scale: Double(window?.backingScaleFactor ?? 2),
                       selection: selectedSection, pressed: pressedSection)
    if key != cachedPlate, key.width > 0, key.height > 0 {
      cachedPlate = key
      do {
        try renderPlate(key)
        materialError = nil
      } catch {
        materialError = error
      }
    }
  }

  private func positionTrafficLights() {
    guard drawn, let window, let close = window.standardWindowButton(.closeButton), let parent = close.superview else { return }
    let first = convert(close.frame, from: parent)
    let offset = NSPoint(x: WindowDesign.Traffic.left - first.minX, y: WindowDesign.Traffic.centerY - first.midY)
    guard offset != .zero else { return }
    for kind: NSWindow.ButtonType in [.closeButton, .miniaturizeButton, .zoomButton] {
      guard let button = window.standardWindowButton(kind), let container = button.superview else { continue }
      let current = convert(button.frame, from: container)
      button.frame = convert(current.offsetBy(dx: offset.x, dy: offset.y), to: container)
    }
  }

  private func renderPlate(_ key: PlateKey) throws {
    guard let renderer, let template else { return }
    let pad = 64.0
    let size = [key.width, key.height]
    let canvas = size.map { $0 + 2 * pad }
    var uniforms = template.uniforms
    uniforms["uCanvas"] = canvas
    uniforms["uOrigin"] = [pad, pad]
    uniforms["uDevice"] = size
    uniforms["uPlateR"] = [WindowDesign.Plate.radius]
    uniforms["uKnob"] = [-1000, -1000, 0, 0]
    uniforms["uThumb"] = [0, 0, 0, 0]
    let keys = navigation.prefix(TEShellUniforms.partSlots)
    let screens = surface.parts.filter { $0.kind == .lcd }.prefix(TEShellUniforms.partSlots - keys.count)
    func box(_ part: TELayout.Part) -> [Double] {
      let r = part.rect
      return [r.x, r.y, r.w, r.h]
    }
    uniforms["uNB"] = [Double(keys.count)]
    uniforms["uB"] = keys.flatMap(box)
    uniforms["uBP"] = keys.flatMap { part in
      [WindowDesign.Key.radius, 0, part.id == key.selection ? 1 : 0, part.id == key.pressed ? WindowDesign.Key.pressDepth : 0]
    }
    uniforms["uNW"] = [Double(screens.count)]
    uniforms["uW"] = screens.flatMap(box)
    uniforms["uWP"] = Array(repeating: [9.0, 3, 7, 4], count: screens.count).flatMap { $0 }
    let scene = TEShellScene(theme: template.theme, source: template.source, browser: template.browser, size: size,
                             pixels: canvas.map { Int(($0 * key.scale).rounded()) }, dpr: key.scale,
                             uniforms: uniforms, params: try template.params(of: "window"))
    let selectionLamps = surface.parts.filter {
      $0.kind == .lamp && key.selection != nil && $0.parent == key.selection
    }
    let animator = TEShellAnimator(clock: TEManualClock())
    animator.reduceMotion = true
    animator.setLamps(Dictionary(uniqueKeysWithValues: selectionLamps.map { ($0.id, .orange) }))
    let bitmap = try renderer.render(scene, frame: animator.nextFrame() ?? .rest, layout: surface)
    plate.image = NSImage(data: try bitmap.pngData())
    plate.frame = NSRect(x: -pad, y: -pad, width: canvas[0], height: canvas[1])
    materialRenderCount += 1
  }

  public static func makeKey(_ title: String, style: KeyStyle, finish: Finish) -> NSButton {
    guard TEWindowLook.isDrawn else {
      let button = NSButton(title: title, target: nil, action: nil)
      if style == .primary { button.keyEquivalent = "\r" }
      return button
    }
    return TEWindowActionKey(title: title, style: style, palette: TEWindowPalette(finish: finish))
  }

  public static func makeReadout(_ text: String, empty: Bool = false, finish: Finish) -> TEWindowReadout {
    TEWindowReadout(text: text, empty: empty, finish: finish)
  }

  public static func makePopup(_ options: [String], selected: Int, finish: Finish) -> NSPopUpButton {
    guard TEWindowLook.isDrawn else {
      let popup = NSPopUpButton(frame: .zero, pullsDown: false)
      popup.addItems(withTitles: options)
      popup.selectItem(at: selected)
      return popup
    }
    return TEWindowPopupKey(options: options, selected: selected, palette: TEWindowPalette(finish: finish))
  }
}

/// Top-anchored: a page taller than the window starts at its first row.
private final class TEWindowTopClipView: NSClipView {
  override var isFlipped: Bool { true }
}

private final class TEFrameWindow: NSWindow {
  /// A control reached by keyboard below the fold scrolls into view.
  override func makeFirstResponder(_ responder: NSResponder?) -> Bool {
    let made = super.makeFirstResponder(responder)
    if made, let view = responder as? NSView, let frame = contentView as? TEWindowFrame, view.isDescendant(of: frame.bodyView) {
      view.scrollToVisible(view.bounds)
    }
    return made
  }

  override func cancelOperation(_ sender: Any?) { performClose(sender) }

  /// Command-W closes the window. A menu bar app has no Close item in a main menu to carry the shortcut.
  override func performKeyEquivalent(with event: NSEvent) -> Bool {
    if event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command, event.charactersIgnoringModifiers == "w" {
      performClose(nil)
      return true
    }
    return super.performKeyEquivalent(with: event)
  }
}

#endif
