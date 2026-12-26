// SPDX-License-Identifier: MIT
import AppKit
import Metal
import XCTest
@testable import ModelPlanTEShell

final class TEWindowFrameTests: XCTestCase {
  @MainActor
  func testWindowTextSelectsFontsByRunAndWeight() throws {
    let original = TEWindowFrame.latinFont
    defer { TEWindowFrame.latinFont = original }
    TEWindowFrame.latinFont = { .monospacedSystemFont(ofSize: $0, weight: $1) }
    func face(_ text: String, _ index: Int, _ weight: Double) throws -> NSFont {
      let label = TEWindowDrawing.text(text, size: 11, weight: weight, color: .black)
      return try XCTUnwrap(label.attribute(.font, at: index, effectiveRange: nil) as? NSFont)
    }
    XCTAssertEqual(try face("清除…", 0, 500).fontName, "PingFangSC-Medium")
    XCTAssertEqual(try face("通用", 0, 600).fontName, "PingFangSC-Semibold")
    XCTAssertEqual(try face("清除…", 2, 500), TEWindowFrame.latinFont(11, .medium))
    XCTAssertEqual(try face("会话 35 天", 3, 500), TEWindowFrame.latinFont(11, .medium))
    XCTAssertEqual(try face("⌃ ⌥ M", 4, 700), TEWindowFrame.latinFont(11, .bold))
    XCTAssertEqual(try face("⌃ ⌥ M", 2, 700), NSFont.systemFont(ofSize: 11, weight: .medium))
  }

  @MainActor
  func testDisabledLinksUseTheSameMutedInkAsTheirRow() throws {
    TEWindowLook.forced = true
    defer { TEWindowLook.forced = nil }
    for finish in TEWindowFrame.Finish.allCases {
      let link = TEWindowLink("Third-party notices", finish: finish)
      let palette = TEWindowPalette(finish: finish)
      XCTAssertEqual(link.ink.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor, palette.ink)
      link.isEnabled = false
      XCTAssertEqual(link.ink.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor, palette.ink3)
    }
  }

  /// #3274: without the reserved bundle the frame draws nothing of its own: no Metal device, plate or drawn control.
  @MainActor
  func testWithoutTheReservedBundleTheWindowAndItsControlsAreTheSystems() throws {
    TEWindowLook.forced = false
    defer { TEWindowLook.forced = nil }
    let surface = try Self.surface("settings")
    let titlebar = try XCTUnwrap(surface.parts.first { $0.id == "titlebar" }?.rect.h)
    let frame = try TEWindowFrame(surface: surface, finish: .black, device: nil)
    let window = frame.makeWindow(title: "Settings")
    defer { window.close() }
    XCTAssertFalse(window.styleMask.contains(.fullSizeContentView))
    XCTAssertEqual(window.titleVisibility, .visible)
    XCTAssertTrue(window.isOpaque)
    XCTAssertEqual(window.appearance?.name, .darkAqua)
    XCTAssertEqual(frame.headerHeight, 0)
    XCTAssertEqual(frame.bounds.height, CGFloat(surface.height - titlebar))
    XCTAssertEqual(frame.navigationKeys.count, 9)
    XCTAssertTrue(frame.navigationKeys.allSatisfy { type(of: $0) == NSButton.self })
    frame.layout()
    XCTAssertEqual(frame.materialRenderCount, 0)
    XCTAssertNil(frame.materialError)
    XCTAssertTrue(type(of: TEWindowFrame.makeKey("Done", style: .primary, finish: .black)) == NSButton.self)
    XCTAssertTrue(type(of: TEWindowFrame.makePopup(["A", "B"], selected: 1, finish: .black)) == NSPopUpButton.self)
    let rocker = TEWindowRocker(labels: ["Off", "On"], selected: 1, finish: .black)
    XCTAssertTrue(type(of: rocker.focusView) == NSSegmentedControl.self)
    XCTAssertEqual(rocker.selectedSegment, 1)
  }

  /// #3274: the system look's value is exactly its place in the row, so its words sit level with the row's name. The
  /// value starts empty and without a size, as the pages build it.
  @MainActor
  func testWithoutTheReservedBundleAValueSitsLevelWithItsRow() throws {
    TEWindowLook.forced = false
    defer { TEWindowLook.forced = nil }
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

  /// #3274: the system's font is wider than the drawn one; no column of either table cuts its words off.
  @MainActor
  func testWithoutTheReservedBundleNoTableColumnCutsItsWordsOff() throws {
    TEWindowLook.forced = false
    defer { TEWindowLook.forced = nil }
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
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("Metal device required") }
    let surface = try Self.surface("settings")
    let frame = try TEWindowFrame(surface: surface, finish: .silver, device: device)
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
    let initial = frame.materialRenderCount
    frame.layout()
    frame.layout()
    XCTAssertEqual(frame.materialRenderCount, initial)
    frame.selectSection("section-about")
    frame.layout()
    XCTAssertEqual(frame.selectedSection, "section-about")
    XCTAssertGreaterThan(frame.materialRenderCount, initial)

    let primary = TEWindowFrame.makeKey("Done", style: .primary, finish: .silver)
    frame.bodyView.addSubview(primary)
    frame.setDefaultKey(primary)
    XCTAssertTrue(window.defaultButtonCell === primary.cell)
    frame.setDefaultKey(nil)
    XCTAssertNil(window.defaultButtonCell)
    frame.setBodyHeight(435, reduceMotion: true)
    XCTAssertEqual(frame.bounds.height, 475)
    let closed = expectation(forNotification: NSWindow.willCloseNotification, object: window)
    window.cancelOperation(nil)
    wait(for: [closed], timeout: 1)
  }

  /// #3151: the content left taller than its window (the title and the window buttons cut off at the top) is put right,
  /// also when the content already has the height that is asked for.
  @MainActor
  func testAWindowLeftBehindItsContentIsFittedAgain() throws {
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("Metal device required") }
    let frame = try TEWindowFrame(surface: try Self.surface("settings"), finish: .silver, device: device)
    let window = frame.makeWindow(title: "Settings")
    defer { window.close() }
    frame.maximumContentHeight = 900
    frame.setBodyHeight(507, reduceMotion: true)
    XCTAssertEqual(window.frame.height, 547, accuracy: 0.5)
    frame.setFrameSize(NSSize(width: 640, height: 562))
    frame.setBodyHeight(522, reduceMotion: true)
    XCTAssertEqual(window.frame.height, 562, accuracy: 0.5)
    XCTAssertEqual(frame.bounds.height, 562, accuracy: 0.5)
  }

  /// #3151: a page taller than the display keeps the window at the display's height; the right side scrolls as one, and a
  /// control reached below the fold scrolls into view.
  @MainActor
  func testAPageTallerThanTheDisplayScrollsAsOne() throws {
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("Metal device required") }
    let frame = try TEWindowFrame(surface: try Self.surface("settings"), finish: .silver, device: device)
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
    XCTAssertEqual(window.frame.height, 600, accuracy: 0.5)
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
  func testD831WindowAppearanceTracksItsMetalFinishAndPositionsNativeTrafficLights() throws {
    _ = NSApplication.shared
    let surface = try Self.surface("settings")
    for (finish, appearance): (TEWindowFrame.Finish, NSAppearance.Name) in [(.silver, .aqua), (.black, .darkAqua)] {
      let frame = try TEWindowFrame(surface: surface, finish: finish)
      let window = frame.makeWindow(title: "Settings")
      defer { window.close() }
      frame.layoutSubtreeIfNeeded()
      XCTAssertEqual(window.appearance?.name, appearance)
      let close = try XCTUnwrap(window.standardWindowButton(.closeButton))
      let parent = try XCTUnwrap(close.superview)
      let box = frame.convert(close.frame, from: parent)
      XCTAssertEqual(box.minX, 16, accuracy: 0.5)
      XCTAssertEqual(box.midY, 20, accuracy: 0.5)
    }
    let rocker = TEWindowRocker(labels: ["关", "开"], selected: 1)
    XCTAssertEqual(rocker.fittingSize.width, 92, accuracy: 0.5)
    XCTAssertEqual(rocker.fittingSize.height, 24, accuracy: 0.5)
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
  func testD831CaptureFourWindowFramesWhenRequested() async throws {
    guard let destination = ProcessInfo.processInfo.environment["TESHELL_WINDOW_FRAME_OUTPUT"] else {
      throw XCTSkip("Set TESHELL_WINDOW_FRAME_OUTPUT to capture AppKit window proofs")
    }
    let device = try XCTUnwrap(MTLCreateSystemDefaultDevice())
    let out = URL(fileURLWithPath: destination, isDirectory: true)
    try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
    let surface = try Self.surface("settings")
    let titles = ["section-general": "通用", "section-appearance": "外观", "section-widget": "额度条",
                  "section-notify": "通知", "section-subs": "订阅", "section-models": "模型",
                  "section-privacy": "数据与隐私", "section-diag": "诊断", "section-about": "关于"]
    let app = NSApplication.shared
    let appearance = app.appearance
    let policy = app.activationPolicy()
    defer {
      app.appearance = appearance
      app.setActivationPolicy(policy)
    }
    for finish in TEWindowFrame.Finish.allCases {
      for dark in [false, true] {
        app.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        let frame = try TEWindowFrame(surface: surface, finish: finish, device: device, navigationTitles: titles)
        let window = frame.makeWindow(title: "通用")
        defer { window.close() }
        window.setContentSize(NSSize(width: 640, height: 475))
        frame.layoutSubtreeIfNeeded()
        let fixture = addControlFixture(to: frame.bodyView, finish: finish)
        let name = finish.rawValue + (dark ? "-dark" : "-light")
        try capture(window, frame: frame, to: out, name: name)
        if finish == .silver && !dark {
          app.setActivationPolicy(.regular)
          window.center()
          window.makeKeyAndOrderFront(nil)
          app.activate()
          let clock = ContinuousClock()
          let deadline = clock.now.advanced(by: .seconds(2))
          while (!app.isActive || !window.isKeyWindow), clock.now < deadline {
            try await Task.sleep(for: .milliseconds(20))
          }
          window.makeFirstResponder(nil)
          if app.isActive && window.isKeyWindow {
            try capture(window, frame: frame, to: out, name: "frontmost")
          }

          frame.navigationKeys[1].highlight(true)
          fixture.primary.highlight(true)
          try capture(window, frame: frame, to: out, name: "pressed")
          fixture.primary.highlight(false)
          frame.navigationKeys[1].highlight(false)

          fixture.popup.nextKeyView = fixture.grey
          XCTAssertTrue(window.makeFirstResponder(fixture.popup))
          window.selectKeyView(following: fixture.popup)
          XCTAssertTrue(window.firstResponder === fixture.grey)
          try capture(window, frame: frame, to: out, name: "keyboard-focus")

          window.makeFirstResponder(nil)
          fixture.grey.isEnabled = false
          try capture(window, frame: frame, to: out, name: "disabled")
        }
      }
    }
  }

  @MainActor
  private func capture(_ window: NSWindow, frame: TEWindowFrame, to output: URL, name: String) throws {
    frame.layoutSubtreeIfNeeded()
    window.displayIfNeeded()
    XCTAssertNil(frame.materialError)
    let chrome = try XCTUnwrap(window.contentView?.superview)
    chrome.layoutSubtreeIfNeeded()
    let bounds = chrome.bounds
    let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil,
      pixelsWide: Int(bounds.width * 2), pixelsHigh: Int(bounds.height * 2), bitsPerSample: 8,
      samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
      bytesPerRow: 0, bitsPerPixel: 0))
    bitmap.size = bounds.size
    chrome.cacheDisplay(in: bounds, to: bitmap)
    let data = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
    try data.write(to: output.appendingPathComponent(name + ".png"))
  }

  @MainActor
  private func addControlFixture(to body: NSView, finish: TEWindowFrame.Finish)
    -> (popup: NSPopUpButton, grey: NSButton, primary: NSButton) {
    let popup = TEWindowFrame.makePopup(["跟随系统", "中文", "English"], selected: 0, finish: finish)
    let grey = TEWindowFrame.makeKey("录制", style: .grey, finish: finish)
    let primary = TEWindowFrame.makeKey("重新显示", style: .primary, finish: finish)
    let fixtures: [(NSView, CGFloat)] = [
      (TEWindowRocker(labels: ["关", "开"], selected: 1, finish: finish), 64),
      (popup, 100), (grey, 221),
      (TEWindowRocker(labels: ["关", "开"], selected: 1, finish: finish), 302),
      (TEWindowRocker(labels: ["正式", "测试"], selected: 1, finish: finish), 342), (primary, 423),
    ]
    for (control, top) in fixtures {
      let size = control.intrinsicContentSize
      XCTAssertEqual(size.height, 24)
      control.frame = NSRect(x: body.bounds.width - 24 - size.width, y: body.bounds.height - (top - 40) - size.height,
                             width: size.width, height: size.height)
      body.addSubview(control)
    }
    let labels: [(String, CGFloat)] = [
      ("启动", 44), ("开机时启动", 68), ("语言", 96), ("快捷键", 156),
      ("打开完整面板", 177), ("找到额度条", 217), ("更新", 277),
      ("自动检查更新", 298), ("更新通道", 338), ("提示与导览", 398), ("一次性提示和导览", 419),
    ]
    for (title, y) in labels {
      let label = NSTextField(labelWithString: title)
      label.textColor = TEWindowPalette(finish: finish).title
      label.font = .systemFont(ofSize: 12, weight: .medium)
      label.frame = NSRect(x: 8, y: body.bounds.height - (y - 40) - 16, width: 185, height: 16)
      body.addSubview(label)
    }
    return (popup, grey, primary)
  }

  /// #3151: a key the page's owner disabled (nothing to remove yet) stays disabled when the page places its rows.
  @MainActor
  func testTheStatusLineTakesRoomUnderThePageOnlyWhileItSaysSomething() throws {
    guard let device = MTLCreateSystemDefaultDevice() else { throw XCTSkip("Metal device required") }
    let frame = try TEWindowFrame(surface: try Self.surface("settings"), finish: .silver, device: device)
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

