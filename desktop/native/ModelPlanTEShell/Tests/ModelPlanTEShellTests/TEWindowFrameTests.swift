// SPDX-License-Identifier: MIT
import AppKit
import Metal
import XCTest
@testable import ModelPlanTEShell

final class TEWindowFrameTests: XCTestCase {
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
  func testD831CaptureFourWindowFramesWhenRequested() throws {
    guard let destination = ProcessInfo.processInfo.environment["TESHELL_WINDOW_FRAME_OUTPUT"] else {
      throw XCTSkip("Set TESHELL_WINDOW_FRAME_OUTPUT to capture offscreen AppKit window proofs")
    }
    let device = try XCTUnwrap(MTLCreateSystemDefaultDevice())
    let out = URL(fileURLWithPath: destination, isDirectory: true)
    try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
    let surface = try Self.surface("settings")
    let titles = ["section-general": "通用", "section-appearance": "外观", "section-widget": "额度条",
                  "section-notify": "通知", "section-subs": "订阅", "section-models": "模型",
                  "section-privacy": "数据与隐私", "section-diag": "诊断", "section-about": "关于"]
    for finish in TEWindowFrame.Finish.allCases {
      for dark in [false, true] {
        let frame = try TEWindowFrame(surface: surface, finish: finish, device: device, navigationTitles: titles)
        let window = frame.makeWindow(title: "通用")
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        window.setContentSize(NSSize(width: 640, height: 475))
        // A style fixture for the controls. The Settings editor and its data are supplied by the app host.
        addControlFixture(to: frame.bodyView, finish: finish)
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
        try data.write(to: out.appendingPathComponent(finish.rawValue + (dark ? "-dark.png" : "-light.png")))
        window.close()
      }
    }
  }

  @MainActor
  private func addControlFixture(to body: NSView, finish: TEWindowFrame.Finish) {
    let rows: [(String, NSView)] = [
      ("开机时启动", TEWindowRocker(labels: ["关", "开"], selected: 0)),
      ("语言", TEWindowFrame.makeKey("跟随系统", style: .light, finish: finish)),
      ("打开完整面板", TEWindowFrame.makeKey("录制", style: .grey, finish: finish)),
      ("自动检查更新", TEWindowRocker(labels: ["关", "开"], selected: 1)),
      ("重新显示提示与导览", TEWindowFrame.makeKey("重新显示", style: .primary, finish: finish)),
    ]
    let stack = NSStackView()
    stack.orientation = .vertical
    stack.alignment = .leading
    stack.spacing = 12
    stack.translatesAutoresizingMaskIntoConstraints = false
    body.addSubview(stack)
    NSLayoutConstraint.activate([stack.topAnchor.constraint(equalTo: body.topAnchor, constant: 20),
      stack.leadingAnchor.constraint(equalTo: body.leadingAnchor, constant: 8),
      stack.trailingAnchor.constraint(equalTo: body.trailingAnchor, constant: -24)])
    for (name, control) in rows {
      let label = NSTextField(labelWithString: name)
      label.textColor = finish == .silver ? .darkGray : .white
      let row = NSStackView(views: [label, NSView(), control])
      row.alignment = .centerY
      row.distribution = .fill
      stack.addArrangedSubview(row)
      row.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
      row.heightAnchor.constraint(equalToConstant: 28).isActive = true
      control.widthAnchor.constraint(equalToConstant: 108).isActive = true
      control.heightAnchor.constraint(equalToConstant: 24).isActive = true
    }
  }
}
