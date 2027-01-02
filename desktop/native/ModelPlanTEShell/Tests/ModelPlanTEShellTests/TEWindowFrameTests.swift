// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@testable import ModelPlanTEShell

final class TEWindowFrameTests: XCTestCase {
  @MainActor
  func testWindowTextUsesSystemFonts() {
    for (weight, style): (Double, NSFont.Weight) in [(500, .regular), (600, .semibold)] {
      let label = TEWindowDrawing.text("通用 General", size: 11, weight: weight, color: .labelColor)
      XCTAssertEqual(label.attribute(.font, at: 0, effectiveRange: nil) as? NSFont, .systemFont(ofSize: 11, weight: style))
      XCTAssertEqual(label.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor, .labelColor)
    }
  }

  @MainActor
  func testWindowAndControlsUseAppKit() throws {
    let surface = try Self.surface("settings")
    let frame = TEWindowFrame(surface: surface, finish: .black)
    let window = frame.makeWindow(title: "Settings")
    defer { window.close() }
    XCTAssertFalse(window.styleMask.contains(.fullSizeContentView))
    XCTAssertEqual(window.titleVisibility, .visible)
    XCTAssertTrue(window.isOpaque)
    XCTAssertNil(window.appearance)
    XCTAssertEqual(window.frame.size, NSSize(width: 640, height: 580))
    XCTAssertEqual(frame.navigationTable?.numberOfRows, 8)
    XCTAssertEqual(frame.navigationTable?.style, .sourceList)
    XCTAssertFalse(frame.subviews.contains { $0 is NSImageView })
    XCTAssertTrue(type(of: TEWindowFrame.makeKey("Done", style: .primary, finish: .black)) == NSButton.self)
    XCTAssertTrue(type(of: TEWindowFrame.makePopup(["A", "B"], selected: 1, finish: .black)) == NSPopUpButton.self)
    let rocker = TEWindowRocker(labels: ["Off", "On"], selected: 1, finish: .black)
    XCTAssertTrue(type(of: rocker.focusView) == NSSegmentedControl.self)
    XCTAssertEqual(rocker.selectedSegment, 1)
  }

  /// An initially empty value sits level with its row's name once its text arrives.
  @MainActor
  func testAValueSitsLevelWithItsRow() throws {
    let page = TESettingsPage(finish: .silver)
    let value = TEWindowValueText("", finish: .silver)
    page.setGroups([.init(id: "g", title: "G", rows: [.init(id: "r", title: "Architecture", controls: [value])])])
    page.frame = NSRect(x: 0, y: 0, width: 464, height: 200)
    for text in ["Apple silicon", "Sessions 35 days · Daily totals 371 days"] {
      value.setText(text)
      page.layoutSubtreeIfNeeded()
      let field = try XCTUnwrap(value.subviews.first as? NSTextField)
      XCTAssertEqual(field.frame, value.bounds, text)
      XCTAssertLessThanOrEqual(try XCTUnwrap(field.cell).cellSize.width, field.frame.width + 0.5, text)
      let name = try XCTUnwrap(page.subviews.compactMap { $0 as? NSTextField }.first { $0.stringValue == "Architecture" })
      XCTAssertEqual(value.frame.midY, name.frame.midY, accuracy: 1, text)
    }
  }

  @MainActor
  func testImportControlsHaveEqualSpaceOnBothSidesOfTheRunRow() throws {
    for state in ["idle", "running", "failed"] {
      let page = TESettingsPage(finish: .silver)
      let key = TEWindowFrame.makeKey("Remove", style: .grey, finish: .silver)
      let progress = NSProgressIndicator()
      progress.style = .bar
      progress.controlSize = .small
      let controls: [NSView] = state == "running" ? [progress, key] : [key]
      page.setGroups([.init(id: "historyImport", title: "Import", rows: [
        .init(id: "historyImport", title: "Days"),
        .init(id: "historyImportRun", title: "", controls: controls),
        .init(id: "historyImportStatus", title: "", note: state)
      ])])
      page.frame.size = NSSize(width: 464, height: 300)
      page.layoutSubtreeIfNeeded()
      let before = try XCTUnwrap(page.separators.first)
      let after = try XCTUnwrap(page.separators.last)
      let box = key.alignmentRect(forFrame: key.frame)
      XCTAssertEqual(box.minY - before.minY, 4, state)
      XCTAssertEqual(after.minY - box.maxY, 4, state)
      if state == "running" { XCTAssertEqual(progress.frame.midY, box.midY, accuracy: 1) }
    }
  }

  /// No column of either table cuts its words off.
  @MainActor
  func testPicturesExposeOneSelectionAndUseArrowsAndSpaceInBothLanguages() throws {
    for (kind, labels) in [(SettingsPictures.Kind.finish, ["Follow System", "Silver", "Black"]),
                           (.finish, ["跟随系统", "银", "黑"]),
                           (.size, ["Small", "Medium", "Large"]), (.size, ["小", "中", "大"]),
                           (.position, ["Left", "Right", "Floating"]), (.position, ["左", "右", "浮动"])] {
      var choices: [Int] = []
      let group = SettingsPictures(kind: kind, name: labels[0], labels: labels) { choices.append($0) }
      group.frame.size = group.intrinsicContentSize
      group.layoutSubtreeIfNeeded()
      let buttons = group.subviews.compactMap { $0 as? NSButton }
      XCTAssertEqual(group.accessibilityRole(), .radioGroup)
      XCTAssertEqual(buttons.map { $0.accessibilityLabel() ?? "" }, labels)
      XCTAssertTrue(buttons.allSatisfy { $0.accessibilityRole() == .radioButton })
      if kind != .finish {
        XCTAssertTrue(buttons.allSatisfy { $0.image?.size == NSSize(width: 50, height: 36) })
        XCTAssertEqual(buttons[1].frame.minX - buttons[0].frame.maxX, 6)
        for button in buttons {
          let data = try XCTUnwrap(button.image?.tiffRepresentation)
          let bitmap = try XCTUnwrap(NSBitmapImageRep(data: data))
          let x = kind == .size || button.tag == 2 ? 25 : (button.tag == 0 ? 11 : 39)
          let column = (12...23).compactMap { bitmap.colorAt(x: x * bitmap.pixelsWide / 50, y: $0 * bitmap.pixelsHigh / 36) }
          XCTAssertGreaterThan(Set(column).count, 2, "the header, cells and their dividers are visible")
          if kind == .position {
            XCTAssertGreaterThan(try XCTUnwrap(bitmap.colorAt(x: bitmap.pixelsWide / 2, y: bitmap.pixelsHigh / 4)).alphaComponent, 0)
          }
        }
      }
      func press(_ index: Int, _ code: UInt16) throws {
        buttons[index].keyDown(with: try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
          timestamp: 0, windowNumber: 0, context: nil, characters: "", charactersIgnoringModifiers: "",
          isARepeat: false, keyCode: code)))
      }
      try press(0, 124)
      XCTAssertEqual(buttons.map(\.state), [.off, .on, .off])
      XCTAssertTrue(group.focusView === buttons[1])
      try press(1, 49)
      try press(1, 123)
      buttons[2].performClick(nil)
      XCTAssertEqual(choices, [1, 1, 0, 2])
      XCTAssertEqual(buttons.compactMap { $0.accessibilityValue() as? Int }, [0, 0, 1])
    }
  }

  @MainActor
  func testLongDiagnosticsReasonGrowsWithoutMovingTheTimeColumn() throws {
    let reason = "The reader could not open the local file. Check the account and grant access in System Settings."
    let table = TEWindowTable(heading: "2 subscriptions", rows: [
      .init(name: "Codex", status: reason, time: "12:34", failure: true),
      .init(name: "Claude Code", status: "OK", time: "12:35")
    ], history: false, finish: .silver)
    table.frame.size.width = 432
    table.frame.size.height = table.intrinsicContentSize.height
    table.layoutSubtreeIfNeeded()
    let rows = table.subviews.dropFirst()
    let first = try XCTUnwrap(rows.first)
    let last = try XCTUnwrap(rows.last)
    XCTAssertGreaterThan(first.frame.height, last.frame.height)
    XCTAssertEqual(first.subviews.last?.frame.maxX, last.subviews.last?.frame.maxX)
    XCTAssertEqual(first.frame.maxY, last.frame.minY)
  }

  @MainActor
  func testRefreshHistoryUsesSpareScopeWidthForTheWholeResult() throws {
    let result = "Subscription or engine unavailable · 2 more"
    let table = TEWindowTable(heading: "Refresh history", rows: [
      .init(name: "Refresh", status: result, time: "10:12"),
      .init(name: "Refresh", status: "Refresh started: 3", time: "10:13")
    ], history: true, finish: .silver)
    table.frame.size.width = 432
    table.frame.size.height = table.intrinsicContentSize.height
    table.layoutSubtreeIfNeeded()
    let rows = table.subviews.dropFirst()
    let first = try XCTUnwrap(rows.first)
    let last = try XCTUnwrap(rows.last)
    let status = try XCTUnwrap(first.subviews.last as? NSTextField)
    XCTAssertEqual(status.stringValue, result)
    XCTAssertLessThanOrEqual(try XCTUnwrap(status.cell).cellSize.width, status.bounds.width)
    XCTAssertEqual(status.frame.minX, last.subviews.last?.frame.minX)
    XCTAssertEqual(first.subviews.first?.frame, last.subviews.first?.frame)
    XCTAssertEqual(status.frame.maxX, table.bounds.width)
  }

  @MainActor
  func testNoTableColumnCutsItsWordsOff() throws {
    func labels(_ view: NSView) -> [NSTextField] {
      view.subviews.flatMap { labels($0) } + [view as? NSTextField].compactMap { $0 }
    }
    for (method, state) in [("Local sign-in", "OK · pay as you go"), ("本机登录", "正常 · 按量付费")] {
      let readers = TEWindowTable(heading: "4 subscriptions", rows: [
        .init(name: "Claude Code", method: method, status: state, time: "12/15"),
        .init(name: "Antigravity", method: "Status line", status: "Can't read", time: "23:59", failure: true),
      ], history: false, finish: .silver)
      let history = TEWindowTable(heading: "1 entry", rows: [.init(name: "All subscriptions", status: state, time: "23:59")],
                                  history: true, finish: .silver)
      for table in [readers, history] {
        table.frame = NSRect(x: 0, y: 0, width: 432, height: table.intrinsicContentSize.height)
        table.layoutSubtreeIfNeeded()
        let found = labels(table)
        XCTAssertGreaterThan(found.count, 3)
        for label in found {
          XCTAssertLessThanOrEqual(try XCTUnwrap(label.cell).cellSize.width, label.frame.width + 0.5, label.stringValue)
        }
      }
    }
  }

  @MainActor
  func testD831WindowRetainsSystemChromeAndOrdersItsNineNavigationKeys() throws {
    let surface = try Self.surface("settings")
    let frame = TEWindowFrame(surface: surface, finish: .silver)
    let widgetLevel = NSWindow.Level(rawValue: NSWindow.Level.floating.rawValue + 2)
    let window = frame.makeWindow(title: "Settings", above: widgetLevel)
    XCTAssertGreaterThan(window.level.rawValue, widgetLevel.rawValue)
    XCTAssertEqual(window.contentView?.bounds.width, 640)
    XCTAssertNotNil(window.standardWindowButton(.closeButton))
    XCTAssertNotNil(window.standardWindowButton(.miniaturizeButton))
    XCTAssertEqual(window.standardWindowButton(.zoomButton)?.isEnabled, false)
    let table = try XCTUnwrap(frame.navigationTable)
    XCTAssertEqual(table.numberOfRows, 8)
    XCTAssertEqual(table.style, .sourceList)
    XCTAssertFalse(table.allowsMultipleSelection)
    XCTAssertFalse(table.allowsEmptySelection)
    XCTAssertTrue(window.initialFirstResponder === table)

    frame.layout()
    XCTAssertEqual(frame.bodyView.enclosingScrollView?.superview?.frame.minX, 164)
    XCTAssertEqual(table.selectedRow, 0)
    frame.selectSection("section-about")
    frame.layout()
    XCTAssertEqual(frame.selectedSection, "section-about")
    XCTAssertEqual(table.selectedRow, 7)
    frame.selectSection("section-privacy")
    frame.layoutSubtreeIfNeeded()
    let privacy = try XCTUnwrap(table.rowView(atRow: 5, makeIfNecessary: true) as? SettingsSidebarRow)
    let other = try XCTUnwrap(table.rowView(atRow: 4, makeIfNecessary: true) as? SettingsSidebarRow)
    XCTAssertTrue(privacy.isSelected)
    XCTAssertEqual(privacy.selectionRect, other.selectionRect)
    XCTAssertEqual(privacy.frame.height - other.frame.height, 9)
    let cell = try XCTUnwrap(table.view(atColumn: 0, row: 5, makeIfNecessary: true) as? NSTableCellView)
    // Both in the row's coordinates: the cell has its own, and measuring in those hid a 9 pt offset.
    for index in 0..<table.numberOfRows {
      let row = try XCTUnwrap(table.rowView(atRow: index, makeIfNecessary: true) as? SettingsSidebarRow)
      let cell = try XCTUnwrap(table.view(atColumn: 0, row: index, makeIfNecessary: true) as? NSTableCellView)
      row.layoutSubtreeIfNeeded()
      XCTAssertEqual(try XCTUnwrap(cell.imageView).allowsVibrancy, index != table.selectedRow,
                     "row \(index): the selected icon alone leaves the vibrancy")
      for view in [try XCTUnwrap(cell.textField) as NSView, try XCTUnwrap(cell.imageView)] {
        XCTAssertEqual(row.convert(view.bounds, from: view).midY, row.selectionRect.midY, accuracy: 0.5, "row \(index)")
      }
    }

    let primary = TEWindowFrame.makeKey("Done", style: .primary, finish: .silver)
    frame.bodyView.addSubview(primary)
    frame.setDefaultKey(primary)
    XCTAssertTrue(window.defaultButtonCell === primary.cell)
    frame.setDefaultKey(nil)
    XCTAssertNil(window.defaultButtonCell)
    frame.setBodyHeight(435, reduceMotion: true)
    XCTAssertEqual(window.frame.height, 580)
    let closed = expectation(forNotification: NSWindow.willCloseNotification, object: window)
    window.cancelOperation(nil)
    wait(for: [closed], timeout: 1)
  }

  /// A page the app opens in the open window, or another row, takes the highlight from the old row.
  @MainActor
  func testTheSidebarRedrawsBothRowsWhenTheSelectionMovesAndMarksKeyboardFocusOnTheRow() throws {
    let frame = TEWindowFrame(surface: try Self.surface("settings"), finish: .silver)
    let window = frame.makeWindow(title: "Settings")
    defer { window.close() }
    frame.layoutSubtreeIfNeeded()
    let table = try XCTUnwrap(frame.navigationTable)
    XCTAssertEqual(table.focusRingType, .none)
    let rows = try (0..<table.numberOfRows).map {
      try XCTUnwrap(table.rowView(atRow: $0, makeIfNecessary: true) as? SettingsSidebarRow)
    }
    let cells = try (0..<table.numberOfRows).map {
      try XCTUnwrap(table.view(atColumn: 0, row: $0, makeIfNecessary: true) as? NSTableCellView)
    }
    // The selected icon alone leaves the sidebar's vibrancy. Every other keeps it, also once it loses the selection.
    func checkIcons(selected: Int) {
      for (index, cell) in cells.enumerated() {
        let shown = cell.subviews.compactMap { $0 as? NSImageView }.filter { !$0.isHidden }
        XCTAssertEqual(shown.count, 1, "row \(index)")
        XCTAssertEqual(shown.first?.allowsVibrancy, index != selected, "row \(index) with row \(selected) selected")
        // The selected icon's image carries its colour; the others stay templates for the sidebar to tint.
        XCTAssertEqual(shown.first?.image?.isTemplate, index != selected, "row \(index) with row \(selected) selected")
        XCTAssertTrue(shown.first === cell.imageView, "row \(index): the row's colour goes to the icon on screen")
      }
    }
    checkIcons(selected: 0)
    func move(from old: Int, to new: Int, _ change: () throws -> Void) rethrows {
      for row in rows { row.needsDisplay = false }
      try change()
      XCTAssertTrue(rows[old].needsDisplay, "the old row \(old) is drawn again")
      XCTAssertTrue(rows[new].needsDisplay, "the new row \(new) is drawn again")
      XCTAssertEqual(rows.indices.filter { rows[$0].isSelected }, [new])
      checkIcons(selected: new)
    }
    move(from: 0, to: 6) { frame.selectSection("section-diag") }
    move(from: 6, to: 4) { table.selectRowIndexes(IndexSet(integer: 4), byExtendingSelection: false) }

    XCTAssertTrue(window.makeFirstResponder(table))
    XCTAssertFalse(rows[4].showsKeyboardFocus, "no ring until a key is used")
    let down = String(UnicodeScalar(NSDownArrowFunctionKey)!)
    try move(from: 4, to: 5) {
      table.keyDown(with: try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero,
        modifierFlags: [.numericPad, .function], timestamp: 0, windowNumber: window.windowNumber, context: nil,
        characters: down, charactersIgnoringModifiers: down, isARepeat: false, keyCode: 125)))
    }
    XCTAssertEqual(rows.indices.filter { rows[$0].showsKeyboardFocus }, [5])
  }

  /// #3151: the content left taller than its window (the title and the window buttons cut off at the top) is put right,
  /// also when the content already has the height that is asked for.
  @MainActor
  func testAWindowLeftBehindItsContentIsFittedAgain() throws {
    let frame = TEWindowFrame(surface: try Self.surface("settings"), finish: .silver)
    let window = frame.makeWindow(title: "Settings")
    defer { window.close() }
    frame.maximumContentHeight = 900
    frame.setBodyHeight(507, reduceMotion: true)
    XCTAssertEqual(window.frame.height, 580, accuracy: 0.5)
    frame.setFrameSize(NSSize(width: 640, height: 522))
    frame.setBodyHeight(522, reduceMotion: true)
    XCTAssertEqual(window.frame.height, 580, accuracy: 0.5)
    XCTAssertEqual(frame.bounds.height, window.contentMinSize.height, accuracy: 0.5)
  }

  /// #4291: content of the right height that lies outside its window (the navigation and the top of the page cut off, an
  /// empty strip below) is put back, by the height that is asked for again and by the second look after a layout pass.
  /// The Settings window keeps its one size whatever height is asked for (#4058).
  @MainActor
  func testContentOutOfPlaceIsPutBackIntoItsWindow() async throws {
    let frame = TEWindowFrame(surface: try Self.surface("settings"), finish: .silver)
    let window = frame.makeWindow(title: "Settings")
    defer { window.close() }
    frame.maximumContentHeight = 900
    frame.setBodyHeight(507, reduceMotion: true)
    XCTAssertEqual(frame.frame.origin, .zero)
    frame.setFrameOrigin(NSPoint(x: 0, y: 300))
    XCTAssertEqual(frame.frame.minY, 300, "the window itself puts it back, so this proves nothing")
    frame.setBodyHeight(507, reduceMotion: true)
    XCTAssertEqual(frame.frame.origin, .zero)
    XCTAssertEqual(frame.frame.height, window.contentMinSize.height, accuracy: 0.5)
    XCTAssertEqual(window.contentRect(forFrameRect: window.frame).height, window.contentMinSize.height, accuracy: 0.5)
    XCTAssertEqual(window.frame.height, 580, accuracy: 0.5)

    frame.setBodyHeight(620, reduceMotion: true)
    frame.setFrameOrigin(NSPoint(x: 0, y: 113))
    for _ in 0..<100 where frame.frame.origin != .zero { try await Task.sleep(for: .milliseconds(10)) }
    XCTAssertEqual(frame.frame.origin, .zero, "the second look also puts it back")
    XCTAssertEqual(frame.frame.height, window.contentMinSize.height, accuracy: 0.5)
  }

  /// #3151: a page taller than the display keeps the window at the display's height; the right side scrolls as one, and a
  /// control reached below the fold scrolls into view.
  @MainActor
  func testAPageTallerThanTheDisplayScrollsAsOne() throws {
    let frame = TEWindowFrame(surface: try Self.surface("settings"), finish: .silver)
    let window = frame.makeWindow(title: "Settings")
    defer { window.close() }
    frame.maximumContentHeight = 600
    frame.layoutSubtreeIfNeeded()
    let page = NSView()
    page.frame = frame.bodyView.bounds
    page.autoresizingMask = [.width, .height]
    frame.bodyView.addSubview(page)
    frame.setBodyHeight(1200, reduceMotion: true)
    frame.layoutSubtreeIfNeeded()
    XCTAssertEqual(window.frame.height, 580, accuracy: 0.5)
    XCTAssertEqual(frame.bodyView.frame.height, 1200, accuracy: 0.5)
    let clip = try XCTUnwrap(frame.bodyView.superview as? NSClipView)
    XCTAssertEqual(clip.bounds.minY, 0, accuracy: 0.5, "a page starts at its top")
    let hint = try XCTUnwrap(clip.enclosingScrollView?.superview?.subviews.first {
      $0.accessibilityIdentifier() == "settings.continuation"
    })
    XCTAssertEqual(hint.isHidden, NSScroller.preferredScrollerStyle != .overlay)
    XCTAssertNil(hint.hitTest(NSPoint(x: 10, y: 10)))
    clip.scroll(to: NSPoint(x: 0, y: frame.bodyView.bounds.height - clip.bounds.height))
    XCTAssertTrue(hint.isHidden)
    frame.scrollBodyToTop()
    let low = TEWindowFrame.makeKey("Low", style: .grey, finish: .silver)
    low.frame = NSRect(x: 8, y: 20, width: 80, height: 24)  // near the bottom: the document view is not flipped
    page.addSubview(low)
    // Not `visibleRect`: since macOS 14 it reaches past the bounds of a view that does not clip.
    func inSight() -> Bool { clip.bounds.insetBy(dx: -1, dy: -1).contains(clip.convert(low.bounds, from: low)) }
    XCTAssertFalse(inSight())
    XCTAssertTrue(window.makeFirstResponder(low))
    XCTAssertTrue(inSight(), "the key that took the focus is scrolled to")
    frame.scrollBodyToTop()
    XCTAssertEqual(clip.bounds.minY, 0, accuracy: 0.5)
    frame.setFrameSize(NSSize(width: 640, height: 330))
    frame.layoutSubtreeIfNeeded()
    XCTAssertLessThan(clip.bounds.height, 340)
    XCTAssertEqual(frame.bodyView.bounds.height, 1200)
    XCTAssertEqual(hint.isHidden, NSScroller.preferredScrollerStyle != .overlay)
  }

  @MainActor
  func testWindowAppearanceTracksTheSavedThemeAndUsesNativeTrafficLights() throws {
    _ = NSApplication.shared
    let surface = try Self.surface("settings")
    for finish in TEWindowFrame.Finish.allCases {
      let frame = TEWindowFrame(surface: surface, finish: finish)
      let window = frame.makeWindow(title: "Settings")
      defer { window.close() }
      frame.layoutSubtreeIfNeeded()
      XCTAssertNil(window.appearance)
      let close = try XCTUnwrap(window.standardWindowButton(.closeButton))
      XCTAssertFalse(close.isDescendant(of: frame))
      XCTAssertTrue(window.styleMask.contains(.titled))
    }
    let rocker = TEWindowRocker(labels: ["关", "开"], selected: 1)
    XCTAssertEqual(rocker.fittingSize, rocker.focusView.intrinsicContentSize)
  }

  @MainActor
  func testD831PrimaryKeyAndRockerExposeNativeValues() throws {
    let primary = TEWindowFrame.makeKey("Done", style: .primary, finish: .silver)
    XCTAssertEqual(primary.keyEquivalent, "\r")
    let secondary = TEWindowFrame.makeKey("Back", style: .grey, finish: .black)
    XCTAssertTrue(secondary.keyEquivalent.isEmpty)
    let rocker = TEWindowRocker(labels: ["Left", "Right"], selected: 0)
    rocker.selectDetent(1)
    XCTAssertEqual(rocker.selectedSegment, 1)
  }

  static func surface(_ id: String) throws -> TELayout.Surface {
    let desktop = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    let url = desktop.appendingPathComponent("shared/te/layout/windows.layout.json")
    return try XCTUnwrap(TELayout.decode(Data(contentsOf: url)).surfaces.first { $0.id == id })
  }
}

extension TEWindowFrameTests {
  @MainActor
  func testTheStatusLineTakesRoomUnderThePageOnlyWhileItSaysSomething() throws {
    let frame = TEWindowFrame(surface: try Self.surface("settings"), finish: .silver)
    let window = frame.makeWindow(title: "Settings")
    defer { window.close() }
    frame.maximumContentHeight = 900
    frame.setBodyHeight(500, reduceMotion: true)
    frame.layoutSubtreeIfNeeded()
    let quiet = window.frame.height
    let line = try XCTUnwrap(frame.subviews.first { $0.accessibilityIdentifier() == "settings.status" } as? NSTextField)
    XCTAssertTrue(line.isHidden)

    let sentence = "Could not save this change. The saved settings are retained."
    frame.setStatus(sentence)
    frame.layoutSubtreeIfNeeded()
    XCTAssertEqual(frame.statusText, sentence)
    XCTAssertEqual(line.stringValue, sentence)
    XCTAssertFalse(line.isHidden)
    XCTAssertEqual(window.frame.height, quiet)
    let scroll = try XCTUnwrap(frame.bodyView.enclosingScrollView)
    XCTAssertLessThan(scroll.frame.height, frame.bounds.height)
    XCTAssertGreaterThanOrEqual(line.frame.minY, frame.bounds.height - scroll.frame.height - 0.5)
    XCTAssertLessThanOrEqual(line.frame.maxY, frame.bounds.height)

    frame.setStatus(nil)
    frame.layoutSubtreeIfNeeded()
    XCTAssertTrue(line.isHidden)
    XCTAssertEqual(window.frame.height, quiet, accuracy: 0.5)
  }

  @MainActor
  func testARowLeavesTheHostsOwnEnabledStateAlone() {
    let page = TESettingsPage(finish: .silver)
    let own = TEWindowFrame.makeKey("Remove", style: .grey, finish: .silver)
    let plain = TEWindowFrame.makeKey("Open", style: .grey, finish: .silver)
    own.isEnabled = false
    plain.isEnabled = false
    var row = TESettingsRow(id: "r", title: "Row", controls: [own, plain])
    row.hostEnabled = [own]
    page.setGroups([.init(id: "g", title: "G", rows: [row])])
    page.frame = NSRect(x: 0, y: 0, width: 464, height: 200)
    page.layoutSubtreeIfNeeded()
    XCTAssertFalse(own.isEnabled)
    XCTAssertTrue(plain.isEnabled)
    page.update(row: "r", enabled: false)
    page.layoutSubtreeIfNeeded()
    XCTAssertFalse(plain.isEnabled)
  }
}

