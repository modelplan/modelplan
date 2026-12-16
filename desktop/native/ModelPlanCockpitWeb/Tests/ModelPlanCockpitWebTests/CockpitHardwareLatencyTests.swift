// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanShellInterface
import ModelPlanWire
import WebKit
import XCTest

@testable import ModelPlanCockpitWeb

/// P2-22: a press of the native shell through the real page and back, as the window will run it: the official bundle in a
/// WKWebView, the bridge, the delivery queue and the link. It proves the whole round trip and measures it
/// (`TE-HARDWARE-LATENCY`, plan budget: p95 at most 16 ms on a hosted Mac).
@MainActor final class CockpitHardwareLatencyTests: XCTestCase {
  private final class Messages: NSObject, WKScriptMessageHandler {
    var receive: (@MainActor (String) -> Void)?
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
      guard let raw = message.body as? String else { return }
      MainActor.assumeIsolated { receive?(raw) }
    }
  }
  @MainActor private final class Shell: HardwareShell {
    let layout: ShellLayout
    var onInput: ((HardwareInput) -> Void)?
    var frames: [(frame: HardwareFrame, at: ContinuousClock.Instant)] = []
    init(layout: ShellLayout) { self.layout = layout }
    func apply(_ frame: HardwareFrame) { frames.append((frame, .now)) }
  }
  private func wait(_ what: String, _ done: () -> Bool) async throws {
    let deadline = ContinuousClock.now + .seconds(HostedRunnerTiming.isHosted ? 60 : 20)
    while !done() {
      guard ContinuousClock.now < deadline else { XCTFail("no \(what)"); throw CancellationError() }
      try await Task.sleep(for: .milliseconds(1))
    }
  }

  func testAPressLightsItsLampThroughTheRealPage() async throws {
    var repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
    for _ in 0..<8 where !FileManager.default.fileExists(atPath: repo.appendingPathComponent("desktop/cockpit/build.mjs").path) {
      repo.deleteLastPathComponent()
    }
    let official = repo.appendingPathComponent("desktop/cockpit/.tmp/official")
    guard let manifest = FileManager.default.contents(atPath: official.appendingPathComponent("bundle-manifest.json").path) else {
      throw XCTSkip("Build the canonical official cockpit first (U11 native does)")
    }
    _ = NSApplication.shared
    let bundle = try VerifiedCockpitBundle(root: official, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
    let data = try JSONDecoder().decode(WireCockpitData.self,
      from: Data(contentsOf: repo.appendingPathComponent("schema/app-cli/captures/WireCockpitData.json")))
    let shell = Shell(layout: try ShellLayout.decode(Data(contentsOf: repo.appendingPathComponent("desktop/shared/te/layout/deck.layout.json"))))

    let bridge = CockpitBridgeState(context: try CockpitEngineContext(sessionID: UUID(), storeEpoch: "synthetic", generation: 1))
    let messages = Messages(), config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.setURLSchemeHandler(BundleScheme(bundle), forURLScheme: "modelplan-cockpit")
    config.userContentController.add(messages, name: "cockpit")
    let size = CGRect(x: 0, y: 0, width: 580, height: 528)
    let web = CockpitWebView(frame: size, configuration: config)
    let window = NSWindow(contentRect: size, styleMask: [.borderless], backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = web
    window.orderFrontRegardless()
    var failures: [CockpitWindowFailure] = []
    let delivery = CockpitPageDelivery(bridge: bridge, host: .init(
      web: { web }, ending: { false }, answered: {}, late: { _ in }, report: { failure, _, _ in failures.append(failure) },
      resendPlugins: {}, resend: { _ in }))
    defer {
      config.userContentController.removeScriptMessageHandler(forName: "cockpit")
      bridge.dispose()
      window.close()
    }
    delivery.hardware.connect(shell)
    var rendered = false
    let source = CockpitMessageSource(mainFrame: true, origin: "modelplan-cockpit://bundle")
    messages.receive = { raw in
      if delivery.hardware.receive(raw, source: source) { return }
      if (try? bridge.accept(raw, source: source)) == .rendered { rendered = true }
    }

    let page = try XCTUnwrap(URL(string: "modelplan-cockpit://bundle/index.html?pageId=\(bridge.pageID.uuidString)&skin=te&hardware=native"))
    web.load(URLRequest(url: page))
    try await wait("page") { !web.isLoading && web.url == page }
    delivery.send(try bridge.load(.init(theme: .day, locale: .en, profile: .full, skin: .teSilver),
      shell: .init(closed: false, attached: true, forcedClosed: false, tier: .tall)), bootstrap: true)
    try await wait("ready receipt") { bridge.ready }
    try await wait("first frame") { !shell.frames.isEmpty }
    delivery.send(try bridge.setVisibility(.init(visible: true, occluded: false, key: true)))
    delivery.send(try bridge.display(data, ticket: try XCTUnwrap(bridge.queryTicket)))
    try await wait("rendered receipt") { rendered }

    func press(_ part: String) async throws -> Double {
      let count = shell.frames.count, view = try XCTUnwrap(shell.frames.last).frame
      let start = ContinuousClock.now
      shell.onInput?(.init(context: view.context, viewRevision: view.viewRevision,
        event: .commit(.init(partId: part, pointerGen: delivery.hardware.nextPointerGen()))))
      try await wait("frame for \(part)") { shell.frames.count > count }
      XCTAssertEqual(shell.frames[count].frame.lamps.first { $0.partId == part + "-lamp" }?.state, .orange, "the frame shown answers this press")
      let (seconds, attoseconds) = (shell.frames[count].at - start).components
      return Double(seconds) * 1000 + Double(attoseconds) / 1e15
    }
    for part in ["key-page-usage", "key-page-quota"] { _ = try await press(part) }
    var samples: [Double] = []
    for index in 0..<200 {
      samples.append(try await press(index.isMultiple(of: 2) ? "key-page-usage" : "key-page-quota"))
      try await Task.sleep(for: .milliseconds(10))
    }
    XCTAssertEqual(failures, [])
    let sorted = samples.sorted(), p95 = sorted[Int((Double(sorted.count) * 0.95).rounded(.up)) - 1]
    print(String(format: "TE-HARDWARE-LATENCY n=%d median=%.2fms p95=%.2fms max=%.2fms", sorted.count, HostedRunnerTiming.median(samples), p95, sorted.last ?? 0))
    HostedRunnerTiming.enforce("p95 from a press to the frame the shell shows (ms)", measured: p95, atMost: 16)
  }
}
