// SPDX-License-Identifier: MIT
#if canImport(AppKit)
import AppKit
import ModelPlanShellInterface

/// Shared body and navigation for a native TE window. Hosts provide their own pane content.
@MainActor public final class TEWindowFrame: NSView {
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
  /// The one status line, under the page and outside what scrolls; there only while it says something (#3151).
  private let statusLine = NSTextField(wrappingLabelWithString: "")
  public private(set) var statusText: String?
  private let navigation: [TELayout.Part]
  public private(set) var navigationKeys: [NSButton] = []

  public override var isFlipped: Bool { true }

  public init(surface: TELayout.Surface, finish: Finish, navigationTitles: [String: String] = [:]) {
    self.surface = surface
    self.finish = finish
    palette = TEWindowPalette(finish: finish)
    navigation = surface.parts.filter { $0.kind == .key && $0.section == "navigation" }
      .sorted { ($0.focusIndex ?? Int.max) < ($1.focusIndex ?? Int.max) }
    selectedSection = navigation.first?.id
    super.init(frame: NSRect(x: 0, y: 0, width: surface.width, height: surface.height))
    wantsLayer = true
    layer?.masksToBounds = true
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
    statusLine.isHidden = true
    statusLine.setAccessibilityIdentifier("settings.status")
    addSubview(statusLine)
    for part in navigation {
      let button = NSButton(title: navigationTitles[part.id] ?? part.id, target: self, action: #selector(selectKey(_:)))
      button.setButtonType(.pushOnPushOff)
      button.bezelStyle = .recessed
      button.alignment = .left
      button.identifier = NSUserInterfaceItemIdentifier(part.id)
      button.setAccessibilityIdentifier(part.id)
      if let last = navigationKeys.last { last.nextKeyView = button }
      navigationKeys.append(button)
      addSubview(button)
    }
  }

  @available(*, unavailable) required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

  /// The layout measures from the top of the window, above the system content area.
  public var titlebarHeight: Double { surface.parts.first { $0.id == "titlebar" }?.rect.h ?? 0 }
  private var minimumContentSize: NSSize { NSSize(width: surface.width, height: surface.height - titlebarHeight) }
  private let windowStyle: NSWindow.StyleMask = [.titled, .closable, .miniaturizable]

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
    window.isReleasedWhenClosed = false
    window.standardWindowButton(.zoomButton)?.isEnabled = false
    window.contentMinSize = minimumContentSize
    window.setContentSize(window.contentMinSize)
    window.initialFirstResponder = navigationKeys.first
    window.title = title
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
    let display = (window.screen ?? NSScreen.main)?.visibleFrame
    let tallest = maximumContentHeight
      ?? display.map { window.contentRect(forFrameRect: $0).height } ?? .greatestFiniteMagnitude
    let wholeHeight = max(minimumContentSize.height, min(requestedBodyHeight + statusRoom, tallest))
    let shown = window.contentRect(forFrameRect: window.frame).height
    // The right height in the wrong place is no fit either: the top of the page would stay cut off (#4291).
    guard abs(bounds.height - wholeHeight) > 0.5 || abs(shown - wholeHeight) > 0.5 || !startsAtWindowOrigin else { return }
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
    if !startsAtWindowOrigin { setFrameOrigin(.zero) }
  }

  /// The content of a titled window lies at the window's lower left corner, under the title bar.
  private var startsAtWindowOrigin: Bool { abs(frame.minX) <= 0.5 && abs(frame.minY) <= 0.5 }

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
    sender.state = .on // A press on the selected key would let it out again.
    onSelectSection?(id)
  }

  public override func layout() {
    super.layout()
    let navWidth = navigationWidth
    let room = statusRoom
    bodyScroll.frame = NSRect(x: navWidth, y: 0, width: max(0, bounds.width - navWidth), height: max(0, bounds.height - room))
    if room > 0 {
      statusLine.frame = NSRect(x: navWidth + CGFloat(WindowDesign.Page.padLeft), y: bounds.height - room,
                                width: statusSize.width, height: statusSize.height)
    }
    let body = NSSize(width: bodyScroll.frame.width, height: max(bodyScroll.frame.height, requestedBodyHeight ?? 0))
    if bodyView.frame.size != body || bodyView.frame.origin != .zero { bodyView.frame = NSRect(origin: .zero, size: body) }
    for (key, part) in zip(navigationKeys, navigation) {
      let r = part.rect
      key.frame = NSRect(x: r.x, y: r.y - titlebarHeight, width: r.w, height: r.h)
      key.state = part.id == selectedSection ? .on : .off
      key.setAccessibilityValue(part.id == selectedSection ? 1 : 0)
    }
  }

  public static func makeKey(_ title: String, style: KeyStyle, finish: Finish) -> NSButton {
    let button = NSButton(title: title, target: nil, action: nil)
    if style == .primary { button.keyEquivalent = "\r" }
    return button
  }

  public static func makeReadout(_ text: String, empty: Bool = false, finish: Finish) -> TEWindowReadout {
    TEWindowReadout(text: text, empty: empty, finish: finish)
  }

  public static func makePopup(_ options: [String], selected: Int, finish: Finish) -> NSPopUpButton {
    let popup = NSPopUpButton(frame: .zero, pullsDown: false)
    popup.addItems(withTitles: options)
    popup.selectItem(at: selected)
    return popup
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
