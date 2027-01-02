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
  private let split = SettingsSplitView()
  private let detail = NSView()
  private let continuation = SettingsContinuation()
  private var sidebar: SettingsSidebar?
  public var navigationTable: NSTableView? { sidebar?.table }
  private var settings: Bool { surface.id == "settings" }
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
    if settings {
      let sidebar = SettingsSidebar(parts: navigation, titles: navigationTitles)
      self.sidebar = sidebar
      sidebar.select = { [weak self] index in
        guard let self else { return }
        let id = navigation[index].id
        selectedSection = id
        onSelectSection?(id)
      }
      split.isVertical = true
      split.dividerStyle = .thin
      split.addArrangedSubview(sidebar)
      split.addArrangedSubview(detail)
      split.setHoldingPriority(.required, forSubviewAt: 0)
      addSubview(split)
      detail.addSubview(bodyScroll)
      detail.addSubview(continuation)
      continuation.setAccessibilityIdentifier("settings.continuation")
      continuation.setAccessibilityElement(false)
      NSWorkspace.shared.notificationCenter.addObserver(self, selector: #selector(updateContinuation),
                                                         name: NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, object: nil)
      bodyScroll.contentView.postsBoundsChangedNotifications = true
      NotificationCenter.default.addObserver(self, selector: #selector(updateContinuation),
                                             name: NSView.boundsDidChangeNotification, object: bodyScroll.contentView)
      NotificationCenter.default.addObserver(self, selector: #selector(updateContinuation),
                                             name: NSScroller.preferredScrollerStyleDidChangeNotification, object: nil)
    } else {
      addSubview(bodyScroll)
    }
    statusLine.isHidden = true
    statusLine.setAccessibilityIdentifier("settings.status")
    addSubview(statusLine)
    for part in navigation where !settings {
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
    window.appearance = settings ? nil : palette.appearance
    window.isReleasedWhenClosed = false
    window.standardWindowButton(.zoomButton)?.isEnabled = false
    window.contentMinSize = minimumContentSize
    if settings {
      let outer = NSRect(x: 0, y: 0, width: surface.width, height: surface.height)
      window.contentMinSize = window.contentRect(forFrameRect: outer).size
      window.contentMaxSize = window.contentMinSize
    }
    window.setContentSize(window.contentMinSize)
    window.initialFirstResponder = (navigationTable as NSView?) ?? navigationKeys.first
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
    if !settings {
      fitWindow(animate: false)
      DispatchQueue.main.async { [weak self] in self?.fitWindow(animate: false) }
    }
    if text != nil { NSAccessibility.post(element: statusLine, notification: .valueChanged) }
  }

  private var navigationWidth: CGFloat {
    if settings { return SettingsSplitView.navigationWidth }
    return navigation.compactMap { $0.rect.x + $0.rect.w }.max().map { $0 + 16 } ?? 0
  }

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
    // The Settings window keeps one size whatever the page asks for (#4058). It is still fitted, so that content left
    // outside it is put back.
    let wholeHeight = settings ? window.contentMinSize.height
      : max(minimumContentSize.height, min(requestedBodyHeight + statusRoom, tallest))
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
    guard selectedSection != id, let index = navigation.firstIndex(where: { $0.id == id }) else { return }
    selectedSection = id
    navigationTable?.selectRowIndexes(IndexSet(integer: index), byExtendingSelection: false)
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
    let height = max(0, bounds.height - room)
    if sidebar != nil {
      split.frame = bounds
      split.adjustSubviews()
      bodyScroll.frame = NSRect(x: 0, y: room, width: detail.bounds.width, height: height)
      continuation.frame = NSRect(x: 0, y: room, width: detail.bounds.width, height: 16)
    } else {
      bodyScroll.frame = NSRect(x: navWidth, y: 0, width: max(0, bounds.width - navWidth), height: height)
    }
    if room > 0 {
      statusLine.frame = NSRect(x: navWidth + CGFloat(WindowDesign.Page.padLeft), y: bounds.height - room,
                                width: statusSize.width, height: statusSize.height)
    }
    let body = NSSize(width: bodyScroll.frame.width, height: max(bodyScroll.frame.height, requestedBodyHeight ?? 0))
    if bodyView.frame.size != body || bodyView.frame.origin != .zero { bodyView.frame = NSRect(origin: .zero, size: body) }
    updateContinuation()
    for (key, part) in zip(navigationKeys, navigation) {
      let r = part.rect
      key.frame = NSRect(x: r.x, y: r.y - titlebarHeight, width: r.w, height: r.h)
      key.state = part.id == selectedSection ? .on : .off
      key.setAccessibilityValue(part.id == selectedSection ? 1 : 0)
    }
  }

  @objc private func updateContinuation() {
    guard settings else { return }
    let clip = bodyScroll.contentView
    continuation.isHidden = NSScroller.preferredScrollerStyle != .overlay || clip.bounds.maxY >= bodyView.bounds.height - 0.5
    continuation.needsDisplay = true
  }

  public override func viewDidChangeEffectiveAppearance() {
    super.viewDidChangeEffectiveAppearance()
    continuation.needsDisplay = true
    navigationTable?.needsDisplay = true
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

/// The sidebar cells are labels and icons. Route the whole row to the table and select
/// on the press, before a page change can move focus into the detail column.
@MainActor private final class SettingsSidebarTable: NSTableView {
  /// Set while the keyboard drives the sidebar. The list has no focus ring, so the selected row carries the cue.
  private(set) var keyboardFocus = false { didSet { redrawRows() } }

  func redrawRows() {
    enumerateAvailableRowViews { row, _ in row.needsDisplay = true }
  }

  override func becomeFirstResponder() -> Bool {
    let accepted = super.becomeFirstResponder()
    if accepted { keyboardFocus = NSApp.currentEvent?.type == .keyDown }
    return accepted
  }

  override func resignFirstResponder() -> Bool {
    let accepted = super.resignFirstResponder()
    if accepted { keyboardFocus = false }
    return accepted
  }

  override func keyDown(with event: NSEvent) {
    keyboardFocus = true
    super.keyDown(with: event)
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    super.hitTest(point) == nil ? nil : self
  }

  override func mouseDown(with event: NSEvent) {
    let index = row(at: convert(event.locationInWindow, from: nil))
    guard index >= 0 else { return }
    window?.makeFirstResponder(self)
    keyboardFocus = false
    selectRowIndexes(IndexSet(integer: index), byExtendingSelection: false)
  }
}

@MainActor private final class SettingsSidebar: NSVisualEffectView, NSTableViewDataSource, NSTableViewDelegate {
  let table: NSTableView = SettingsSidebarTable()
  private let parts: [TELayout.Part]
  private let titles: [String: String]
  private let symbols = ["gearshape", "circle.lefthalf.filled", "chart.pie", "bell", "creditcard",
                         "lock.shield", "waveform.path.ecg", "info.circle"]
  var select: ((Int) -> Void)?

  init(parts: [TELayout.Part], titles: [String: String]) {
    self.parts = parts
    self.titles = titles
    super.init(frame: .zero)
    material = .sidebar
    blendingMode = .withinWindow
    table.style = .sourceList
    // The source list's automatic selection fills the entire row, including the group gap.
    table.selectionHighlightStyle = .none
    // A ring around the whole list would cross the last row; the selected row shows keyboard focus instead.
    table.focusRingType = .none
    table.headerView = nil
    table.backgroundColor = .clear
    table.intercellSpacing = .zero
    table.allowsEmptySelection = false
    table.allowsMultipleSelection = false
    let column = NSTableColumn(identifier: .init("page"))
    column.width = 163
    table.addTableColumn(column)
    table.dataSource = self
    table.delegate = self
    addSubview(table)
    table.reloadData()
    table.selectRowIndexes(IndexSet(integer: 0), byExtendingSelection: false)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

  /// The highlight's colour follows the window's key state, which does not redraw a row by itself.
  override func viewDidMoveToWindow() {
    super.viewDidMoveToWindow()
    let center = NotificationCenter.default
    let names = [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification]
    for name in names { center.removeObserver(self, name: name, object: nil) }
    guard let window else { return }
    for name in names { center.addObserver(self, selector: #selector(redrawRows), name: name, object: window) }
  }

  @objc private func redrawRows() { (table as? SettingsSidebarTable)?.redrawRows() }

  override func layout() {
    super.layout()
    table.frame = NSRect(x: 0, y: bounds.height - 12 - 249, width: bounds.width, height: 249)
  }

  func numberOfRows(in tableView: NSTableView) -> Int { parts.count }
  func tableView(_ tableView: NSTableView, heightOfRow row: Int) -> CGFloat { row == 5 ? 39 : 30 }

  func tableView(_ tableView: NSTableView, rowViewForRow row: Int) -> NSTableRowView? {
    let view = SettingsSidebarRow()
    view.setAccessibilityIdentifier(parts[row].id)
    return view
  }

  func tableView(_ tableView: NSTableView, viewFor column: NSTableColumn?, row: Int) -> NSView? {
    let name = titles[parts[row].id] ?? parts[row].id
    let cell = SettingsSidebarCell(symbol: NSImage(systemSymbolName: symbols[row], accessibilityDescription: nil))
    let label = systemLabel(name, size: 13)
    label.frame = NSRect(x: 42, y: 6, width: 114, height: 18)
    cell.addSubview(label)
    cell.textField = label
    cell.setAccessibilityLabel(name)
    return cell
  }

  func tableViewSelectionDidChange(_ notification: Notification) {
    if table.selectedRow >= 0 { select?(table.selectedRow) }
  }
}

/// The selected row's icon takes the row's colour as it is. Blended with the sidebar's material, its white all but
/// vanishes into the highlight in light appearance.
@MainActor private final class SettingsSidebarSelectedIcon: NSImageView {
  override var allowsVibrancy: Bool { false }
}

/// Measured from the top, like the highlight, so the taller row with the group gap keeps them together.
@MainActor private final class SettingsSidebarCell: NSTableCellView {
  override var isFlipped: Bool { true }

  /// One view for each state, so that neither changes its answer about vibrancy. An unselected row has the system's own.
  private let plainIcon = NSImageView()
  private let selectedIcon = SettingsSidebarSelectedIcon()
  private let symbol: NSImage?
  private var selectedColor: NSColor?

  init(symbol: NSImage?) {
    self.symbol = symbol
    super.init(frame: .zero)
    for icon in [plainIcon, selectedIcon] {
      icon.frame = NSRect(x: 19, y: 7, width: 16, height: 16)
      icon.setAccessibilityElement(false)
      addSubview(icon)
    }
    plainIcon.image = symbol
    colorSelectedIcon(.selectedMenuItemTextColor)
    show(selected: false)
  }

  required init?(coder: NSCoder) { fatalError("init(coder:) is unsupported") }

  /// A view without vibrancy draws a template symbol black whatever its tint, so the selected icon's image carries the
  /// row's colour itself.
  func colorSelectedIcon(_ color: NSColor) {
    guard color != selectedColor else { return }
    selectedColor = color
    let image = symbol?.withSymbolConfiguration(.init(paletteColors: [color]))
    image?.isTemplate = false
    selectedIcon.image = image
  }

  func show(selected: Bool) {
    plainIcon.isHidden = selected
    selectedIcon.isHidden = !selected
    imageView = selected ? selectedIcon : plainIcon
  }
}

@MainActor final class SettingsSidebarRow: NSTableRowView {
  // With the list's own highlight off, AppKit does not redraw a row whose selection changes.
  override var isSelected: Bool {
    didSet {
      showSelectionOnIcon()
      needsDisplay = true
    }
  }

  /// A row can be selected before its cell arrives.
  override func didAddSubview(_ subview: NSView) {
    super.didAddSubview(subview)
    showSelectionOnIcon()
  }

  private func showSelectionOnIcon() {
    for case let cell as SettingsSidebarCell in subviews { cell.show(selected: isSelected) }
  }

  var showsKeyboardFocus: Bool {
    guard isSelected, let table = superview as? SettingsSidebarTable else { return false }
    return table.keyboardFocus && window?.firstResponder === table
  }
  // The extra nine points after Privacy are a gap, outside its 30-point cell.
  var selectionRect: NSRect { NSRect(x: 8, y: 1, width: 148, height: 28) }

  override func drawBackground(in dirtyRect: NSRect) {
    guard isSelected else { return }
    let active = window?.isKeyWindow == true && NSApp.isActive
    let color = active ? NSColor.controlAccentColor : .unemphasizedSelectedContentBackgroundColor
    color.setFill()
    NSBezierPath(roundedRect: selectionRect, xRadius: 7, yRadius: 7).fill()
    guard showsKeyboardFocus else { return }
    (active ? NSColor.selectedMenuItemTextColor : .keyboardFocusIndicatorColor).setStroke()
    let ring = NSBezierPath(roundedRect: selectionRect.insetBy(dx: 2, dy: 2), xRadius: 5, yRadius: 5)
    ring.lineWidth = 1.5
    ring.stroke()
  }

  override func draw(_ dirtyRect: NSRect) {
    super.draw(dirtyRect)
    guard let cell = subviews.first as? NSTableCellView else { return }
    let active = window?.isKeyWindow == true && NSApp.isActive
    let color: NSColor = isSelected ? (active ? .selectedMenuItemTextColor : .unemphasizedSelectedTextColor) : .labelColor
    cell.textField?.textColor = color
    cell.imageView?.contentTintColor = color
    if isSelected { (cell as? SettingsSidebarCell)?.colorSelectedIcon(color) }
  }
}

@MainActor private final class SettingsSplitView: NSSplitView {
  static let navigationWidth: CGFloat = 164
  // AppKit can readjust the split after the first hosted stack measures itself.
  // Keep both panes in place on every adjustment, including that first pass.
  override func adjustSubviews() {
    guard arrangedSubviews.count == 2 else { return }
    let width = Self.navigationWidth
    let sidebar = NSRect(x: 0, y: 0, width: width - dividerThickness, height: bounds.height)
    let detail = NSRect(x: width, y: 0, width: max(0, bounds.width - width), height: bounds.height)
    if arrangedSubviews[0].frame != sidebar { arrangedSubviews[0].frame = sidebar }
    if arrangedSubviews[1].frame != detail { arrangedSubviews[1].frame = detail }
  }

  override func layout() {
    super.layout()
    adjustSubviews()
  }

  override func hitTest(_ point: NSPoint) -> NSView? {
    let hit = super.hitTest(point)
    return hit === self ? nil : hit
  }
}

@MainActor private final class SettingsContinuation: NSView {
  override func hitTest(_ point: NSPoint) -> NSView? { nil }
  override func draw(_ dirtyRect: NSRect) {
    let background = NSColor.windowBackgroundColor
    if NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency {
      background.setFill()
      bounds.fill()
    } else {
      NSGradient(starting: background, ending: background.withAlphaComponent(0))?.draw(in: bounds, angle: 90)
    }
    let arrow = NSBezierPath()
    arrow.move(to: NSPoint(x: bounds.midX - 4, y: 10))
    arrow.line(to: NSPoint(x: bounds.midX, y: 6))
    arrow.line(to: NSPoint(x: bounds.midX + 4, y: 10))
    NSColor.secondaryLabelColor.setStroke()
    arrow.stroke()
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
      view.scrollToVisible(view.bounds.insetBy(dx: 0, dy: -16))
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
