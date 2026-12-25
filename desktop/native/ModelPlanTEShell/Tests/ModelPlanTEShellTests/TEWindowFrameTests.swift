// SPDX-License-Identifier: MIT
import AppKit
import Metal
import ModelPlanShellInterface
import QuartzCore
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
    try writeKeyShadowPictures(device: device, to: out)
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
}

/// #3291, pictures for the look that chooses a level. Nothing here changes a value of the app.
extension TEWindowFrameTests {
  @MainActor
  private func writeKeyShadowPictures(device: MTLDevice, to out: URL) throws {
    let renderer = try TEShellRenderer(device: device)
    for theme in TEShellScene.themes {
      let scene = try TEShellScene.bundled(theme)
      try writeKeyShadowLevels(scene, theme: theme, renderer: renderer, to: out)
      renderer.parameterOverrides = [:]
      try writeOuterShadows(scene, theme: theme, renderer: renderer, to: out)
    }
  }

  /// The cast shadow of the keys at three heights, each beside the reference and the state before, at 2x on the Deck,
  /// Glance and the widget. The middle level is the value of this head.
  @MainActor
  private func writeKeyShadowLevels(_ scene: TEShellScene, theme: String, renderer: TEShellRenderer, to out: URL) throws {
    let height = "shadow.key.capHeight"
    let head = try XCTUnwrap(scene.params[height])
    let strength = try XCTUnwrap(scene.uniforms["uFinish820"]?.first)
    let before = 1.6
    let levels: [Double] = [before, head - 0.2, head, head + 0.2]
    let titles: [String] = [
      "reference (rebuilt)", String(format: "before: %.1f", before), String(format: "level 1: %.1f", head - 0.2),
      String(format: "level 2: %.1f (this head)", head), String(format: "level 3: %.1f", head + 0.2),
    ]
    for surface in ["deck", "glance", "widget"] {
      // The approved reference page is not in this repository. Its silver samples under the All key (178, 185, 193) are
      // what this shader draws at a key height of 4 and a shadow strength of 0.16: the shadow of that render, taken at
      // that strength over a render without it.
      renderer.parameterOverrides = [height: 0, "shadow.key.root": 0]
      let bare = try shadowPlate(surface, scene, theme: theme, scale: 2, renderer: renderer)
      renderer.parameterOverrides = [height: 4]
      let tall = try shadowPlate(surface, scene, theme: theme, scale: 2, renderer: renderer)
      let rebuilt = try shadowBody(mixed(bare, tall, share: 0.16 / strength), surface, scene, scale: 2)
      var bodies: [CGImage] = [rebuilt]
      for level in levels {
        renderer.parameterOverrides = [height: level]
        let image = try shadowPlate(surface, scene, theme: theme, scale: 2, renderer: renderer)
        let body = try shadowBody(image, surface, scene, scale: 2)
        bodies.append(body)
      }
      let cell = CGSize(width: bodies[0].width, height: bodies[0].height)
      try writeSheet("key-shadow-\(surface)-\(theme)", cell: cell, rows: [""], columns: titles, to: out) { context, _, column in
        context.draw(bodies[column], in: CGRect(origin: .zero, size: cell))
      }
    }
  }

  /// The shadow around the Deck and Glance under the same lamp, with the keys of this head: the present contact line and
  /// one at 0.34, on a light, a dark and an uneven wallpaper. A docked widget has no shadow.
  @MainActor
  private func writeOuterShadows(_ scene: TEShellScene, theme: String, renderer: TEShellRenderer, to out: URL) throws {
    let dark = theme == "black"
    let deckRadius = try XCTUnwrap(scene.uniforms["uPlateR"]?.first)
    let walls = ["light", "dark", "photo"]
    for surface in ["deck", "glance"] {
      let radius = CGFloat(surface == "deck" ? deckRadius : 12)
      for scale in [1, 2] {
        let image = try shadowPlate(surface, scene, theme: theme, scale: scale, renderer: renderer)
        let body = try shadowBody(image, surface, scene, scale: scale)
        let size = CGSize(width: body.width / scale, height: body.height / scale)
        let owner = NSPanel(contentRect: CGRect(origin: CGPoint(x: 300, y: 300), size: size),
                            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        owner.isReleasedWhenClosed = false
        defer { owner.close() }
        // The app's own panel lays out both casts; their values are read from its layers.
        let panel = TEOuterShadowPanel()
        defer { panel.detach() }
        panel.place(under: owner, radius: radius, cast: .window(dark: dark))
        let margin = TEOuterShadowPanel.Cast.window(dark: dark).margin
        let points = CGSize(width: size.width + 2 * margin, height: size.height + 2 * margin)
        let cell = CGSize(width: points.width * CGFloat(scale), height: points.height * CGFloat(scale))
        let titles = [String(format: "present: contact %.2f", panel.casts[0].shadowOpacity), "contact 0.34"]
        try writeSheet("outer-shadow-\(surface)-\(theme)-\(scale)x", cell: cell, rows: walls, columns: titles, to: out) { context, row, column in
          context.scaleBy(x: CGFloat(scale), y: CGFloat(scale))
          let bounds = CGRect(origin: .zero, size: points)
          let hull = CGRect(origin: CGPoint(x: margin, y: margin), size: size)
          drawWallpaper(walls[row], in: bounds, context: context)
          context.saveGState()
          context.addRect(bounds)
          context.addPath(CGPath(roundedRect: hull, cornerWidth: radius, cornerHeight: radius, transform: nil))
          context.clip(using: .evenOdd)
          for (index, cast) in panel.casts.enumerated() {
            guard let path = cast.shadowPath else { continue }
            let opacity = column == 1 && index == 0 ? CGFloat(0.34) : CGFloat(cast.shadowOpacity)
            context.saveGState()
            // Offset and blur are in device pixels; the blur Quartz takes is twice a layer's shadowRadius.
            context.setShadow(offset: CGSize(width: cast.shadowOffset.width * CGFloat(scale),
                                             height: cast.shadowOffset.height * CGFloat(scale)),
                              blur: cast.shadowRadius * 2 * CGFloat(scale), color: CGColor(gray: 0, alpha: opacity))
            context.setFillColor(CGColor(gray: 0, alpha: 1))
            context.addPath(path)
            context.fillPath()
            context.restoreGState()
          }
          context.restoreGState()
          context.draw(body, in: hull)
        }
      }
    }
  }

  @MainActor
  private func shadowPlate(_ surface: String, _ scene: TEShellScene, theme: String, scale: Int,
                           renderer: TEShellRenderer) throws -> TEShellImage {
    if surface == "deck" { return try renderer.render(scene, dpr: Double(scale)) }
    let request: TECompactPlate.Request
    if surface == "glance" {
      request = .init(surface: .glance, size: CGSize(width: 368, height: 424), radius: 12, dark: theme == "black",
                      scale: CGFloat(scale),
                      keys: [CGRect(x: 196, y: 20, width: 76, height: 24), CGRect(x: 280, y: 20, width: 76, height: 24)],
                      glass: CGRect(x: 10, y: 50, width: 348, height: 364), cells: [])
    } else {
      request = .init(surface: .widget(dockedTo: nil), size: CGSize(width: 56, height: 264), radius: 9, dark: theme == "black",
                      scale: CGFloat(scale), keys: [CGRect(x: 4, y: 4, width: 48, height: 18)], glass: nil,
                      cells: (0..<4).map { CGRect(x: 0, y: 26 + 58 * $0, width: 56, height: 56) })
    }
    return try TECompactPlate.render(request, using: renderer)
  }

  /// The body alone: the Deck render has a pad around it.
  private func shadowBody(_ image: TEShellImage, _ surface: String, _ scene: TEShellScene, scale: Int) throws -> CGImage {
    let full = try image.cgImage()
    guard surface == "deck" else { return full }
    let origin = try XCTUnwrap(scene.uniforms["uOrigin"])
    let box = CGRect(x: origin[0] * Double(scale), y: origin[1] * Double(scale),
                     width: scene.size[0] * Double(scale), height: scene.size[1] * Double(scale))
    return try XCTUnwrap(full.cropping(to: box))
  }

  private func mixed(_ base: TEShellImage, _ shaded: TEShellImage, share: Double) -> TEShellImage {
    let rgba: [UInt8] = zip(base.rgba, shaded.rgba).map { pair -> UInt8 in
      let from = Double(pair.0), to = Double(pair.1)
      return UInt8(max(0, min(255, (from + (to - from) * share).rounded())))
    }
    return TEShellImage(width: base.width, height: base.height, rgba: rgba)
  }

  /// No photograph is in the repository: an uneven picture made here stands in for one, the same in every run.
  private func drawWallpaper(_ name: String, in rect: CGRect, context: CGContext) {
    if name != "photo" {
      context.setFillColor(CGColor(gray: name == "light" ? 0.92 : 0.12, alpha: 1))
      context.fill(rect)
      return
    }
    let bands = 48
    for band in 0..<bands {
      let t = CGFloat(band) / CGFloat(bands - 1)
      context.setFillColor(CGColor(srgbRed: 0.2 + 0.65 * t, green: 0.35 + 0.35 * t, blue: 0.62 - 0.35 * t, alpha: 1))
      context.fill(CGRect(x: rect.minX, y: rect.minY + rect.height * CGFloat(band) / CGFloat(bands),
                          width: rect.width, height: rect.height / CGFloat(bands) + 1))
    }
    var seed: UInt64 = 3291
    func next() -> Double {
      seed = seed &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
      return Double(seed >> 40) / Double(1 << 24)
    }
    context.saveGState()
    context.clip(to: rect)
    for _ in 0..<60 {
      let radius = CGFloat(12 + next() * 70)
      let x = rect.minX + CGFloat(next()) * rect.width, y = rect.minY + CGFloat(next()) * rect.height
      let red = next(), green = next(), blue = next()
      context.setFillColor(CGColor(srgbRed: red, green: green, blue: blue, alpha: 0.45))
      context.fillEllipse(in: CGRect(x: x - radius, y: y - radius, width: 2 * radius, height: 2 * radius))
    }
    context.restoreGState()
  }

  /// A grid of equal cells, each under its title. `draw` starts at the lower left corner of its cell, in pixels.
  @MainActor
  private func writeSheet(_ name: String, cell: CGSize, rows: [String], columns: [String], to out: URL,
                          draw: (CGContext, Int, Int) -> Void) throws {
    let gap: CGFloat = 16, band: CGFloat = 32
    let width = max(cell.width, 320)
    let size = CGSize(width: CGFloat(columns.count) * (width + gap) + gap,
                      height: CGFloat(rows.count) * (cell.height + band + gap) + gap)
    let space = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB))
    let context = try XCTUnwrap(CGContext(data: nil, width: Int(size.width), height: Int(size.height), bitsPerComponent: 8,
                                          bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    context.setFillColor(CGColor(gray: 0.5, alpha: 1))
    context.fill(CGRect(origin: .zero, size: size))
    context.interpolationQuality = .none
    for (row, rowName) in rows.enumerated() {
      let top = size.height - gap - CGFloat(row) * (cell.height + band + gap)
      for (column, columnName) in columns.enumerated() {
        let x = gap + CGFloat(column) * (width + gap)
        let title = rowName.isEmpty ? columnName : "\(rowName), \(columnName)"
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
        (title as NSString).draw(at: CGPoint(x: x, y: top - band + 6),
                                 withAttributes: [.font: NSFont.systemFont(ofSize: 18), .foregroundColor: NSColor.black])
        NSGraphicsContext.restoreGraphicsState()
        context.saveGState()
        context.translateBy(x: x + ((width - cell.width) / 2).rounded(), y: top - band - cell.height)
        draw(context, row, column)
        context.restoreGState()
      }
    }
    let image = try XCTUnwrap(context.makeImage())
    let data = try XCTUnwrap(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
    try data.write(to: out.appendingPathComponent(name + ".png"))
  }
}
