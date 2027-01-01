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
    let titlebar = try XCTUnwrap(surface.parts.first { $0.id == "titlebar" }?.rect.h)
    let frame = TEWindowFrame(surface: surface, finish: .black)
    let window = frame.makeWindow(title: "Settings")
    defer { window.close() }
    XCTAssertFalse(window.styleMask.contains(.fullSizeContentView))
    XCTAssertEqual(window.titleVisibility, .visible)
    XCTAssertTrue(window.isOpaque)
    XCTAssertEqual(window.appearance?.name, .darkAqua)
    XCTAssertEqual(frame.bounds.height, CGFloat(surface.height - titlebar))
    XCTAssertEqual(frame.navigationKeys.count, 9)
    XCTAssertTrue(frame.navigationKeys.allSatisfy { type(of: $0) == NSButton.self })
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

  /// No column of either table cuts its words off.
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
    let keys = frame.navigationKeys
    XCTAssertEqual(keys.count, 9)
    XCTAssertTrue(window.initialFirstResponder === keys[0])
    for index in 0..<8 { XCTAssertTrue(keys[index].nextKeyView === keys[index + 1]) }

    frame.layout()
    XCTAssertEqual(keys.first?.state, .on)
    frame.selectSection("section-about")
    frame.layout()
    XCTAssertEqual(frame.selectedSection, "section-about")
    XCTAssertEqual(keys.last?.state, .on)
    XCTAssertEqual(keys.first?.state, .off)

    let primary = TEWindowFrame.makeKey("Done", style: .primary, finish: .silver)
    frame.bodyView.addSubview(primary)
    frame.setDefaultKey(primary)
    XCTAssertTrue(window.defaultButtonCell === primary.cell)
    frame.setDefaultKey(nil)
    XCTAssertNil(window.defaultButtonCell)
    frame.setBodyHeight(435, reduceMotion: true)
    XCTAssertEqual(frame.bounds.height, 435)
    let closed = expectation(forNotification: NSWindow.willCloseNotification, object: window)
    window.cancelOperation(nil)
    wait(for: [closed], timeout: 1)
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
    XCTAssertEqual(window.contentRect(forFrameRect: window.frame).height, 507, accuracy: 0.5)
    frame.setFrameSize(NSSize(width: 640, height: 522))
    frame.setBodyHeight(522, reduceMotion: true)
    XCTAssertEqual(window.contentRect(forFrameRect: window.frame).height, 522, accuracy: 0.5)
    XCTAssertEqual(frame.bounds.height, 522, accuracy: 0.5)
  }

  /// #4291: content of the right height that lies outside its window (the navigation and the top of the page cut off, an
  /// empty strip below) is put back, by the height that is asked for again and by the second look after a layout pass.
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
    XCTAssertEqual(frame.frame.height, 507, accuracy: 0.5)
    XCTAssertEqual(window.contentRect(forFrameRect: window.frame).height, 507, accuracy: 0.5)

    frame.setBodyHeight(620, reduceMotion: true)
    frame.setFrameOrigin(NSPoint(x: 0, y: 113))
    for _ in 0..<100 where frame.frame.origin != .zero { try await Task.sleep(for: .milliseconds(10)) }
    XCTAssertEqual(frame.frame.origin, .zero, "the second look also puts it back")
    XCTAssertEqual(frame.frame.height, 620, accuracy: 0.5)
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
    XCTAssertEqual(window.contentRect(forFrameRect: window.frame).height, 600, accuracy: 0.5)
    XCTAssertEqual(frame.bodyView.frame.height, 1200, accuracy: 0.5)
    let clip = try XCTUnwrap(frame.bodyView.superview as? NSClipView)
    XCTAssertEqual(clip.bounds.minY, 0, accuracy: 0.5, "a page starts at its top")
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
  }

  @MainActor
  func testWindowAppearanceTracksTheSavedThemeAndUsesNativeTrafficLights() throws {
    _ = NSApplication.shared
    let surface = try Self.surface("settings")
    for (finish, appearance): (TEWindowFrame.Finish, NSAppearance.Name) in [(.silver, .aqua), (.black, .darkAqua)] {
      let frame = TEWindowFrame(surface: surface, finish: finish)
      let window = frame.makeWindow(title: "Settings")
      defer { window.close() }
      frame.layoutSubtreeIfNeeded()
      XCTAssertEqual(window.appearance?.name, appearance)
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
    XCTAssertGreaterThan(window.frame.height, quiet)
    let scroll = try XCTUnwrap(frame.bodyView.enclosingScrollView)
    XCTAssertEqual(scroll.frame.height, 500, accuracy: 0.5, "the page keeps its height")
    XCTAssertGreaterThanOrEqual(line.frame.minY, scroll.frame.maxY - 0.5)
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

