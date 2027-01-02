// SPDX-License-Identifier: MIT
// The TE widget after a ZCode quota timeout that follows a good read (#2592): S, M and L, silver and black, en and zh-CN,
// at 2x. The engine's rows are synthetic; the hosted app draws them through its normal entry, headless. Staged by the
// Design-captures registry into the integration target.
import AppKit
import ImageIO
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanWire
@_spi(DockResourceChecks) @testable import ModelPlanAppIntegration

@MainActor final class DesignCapture2592: XCTestCase {
    private static let member = "2592259225922592"
    /// The picture is taken 11 minutes after the good read; the automatic read 10 minutes after it timed out.
    private let read = Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970) - 660)
    private var now: Date { read.addingTimeInterval(660) }

    func testHostedDesignCapture2592WidgetTimeout() async throws {
        let out = URL(fileURLWithPath: try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"]),
                      isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        let rows = try timedOutRows()
        for (finish, appearance) in [("silver", SettingsTheme.day), ("black", .night)] {
            for (sizeName, size) in [("small", SettingsSize.small), ("medium", .medium), ("large", .large)] {
                for (locale, language) in [("en-US", SettingsLanguage.english), ("zh-CN", .chinese)] {
                    try await capture(rows, size: size, language: language, appearance: appearance,
                                      to: out.appendingPathComponent("widget-timeout-\(finish)-\(sizeName)-\(locale).png"))
                }
            }
        }
    }

    private func capture(_ rows: WireRowsSnapshot, size: SettingsSize, language: SettingsLanguage,
                         appearance: SettingsTheme, to file: URL) async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("design-2592-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await settings.update { p in
            p.showDock = true; p.dockEdge = .right; p.size = size; p.language = language
            p.te.appearance = appearance; p.showPercentages = true
            for _ in 0..<16 { p.onboarding.next() }
        }
        let screen = DockDisplayArea(id: "primary", frame: CGRect(x: 0, y: 0, width: 1440, height: 900),
            visibleFrame: CGRect(x: 0, y: 80, width: 1440, height: 795), backingScale: 2)
        let wall = now
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/modelplan"),
            applicationVersion: "synthetic", allowedEnvironment: [:]), settingsStore: settings, createsNativePanels: false,
            dockEnvironment: { .init(displays: [screen], layouts: [], primaryDisplayID: "primary", pointer: CGPoint(x: 600, y: 450)) },
            deadlineNow: { wall }, makeClient: { _, store in WP15Engine(store: store, rows: rows) }, activateSettings: {})
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        let view = app.composition.dock.dockView
        for _ in 0..<1000 where view.presentedReadingsForChecks[Self.member] == nil {
            try await Task.sleep(for: .milliseconds(10))
        }
        let reading = view.presentedReadingsForChecks[Self.member]
        var image: CGImage?
        if reading != nil { image = try draw(view) }
        app.composition.dock.close()
        await app.composition.stop()
        // The picture is evidence only when the widget shows the kept numbers, and shows them as old.
        let shown = try XCTUnwrap(reading, "The widget never drew the kept reading")
        XCTAssertNotNil(shown.remainingPercent)
        XCTAssertEqual(shown.dataState, .stale)
        XCTAssertTrue(shown.readoutDimmed)
        let writer = try XCTUnwrap(CGImageDestinationCreateWithURL(file as CFURL, "public.png" as CFString, 1, nil))
        CGImageDestinationAddImage(writer, try XCTUnwrap(image), nil)
        XCTAssertTrue(CGImageDestinationFinalize(writer), "Could not write \(file.lastPathComponent)")
    }

    private func draw(_ view: DockInstrumentView) throws -> CGImage {
        let scale: CGFloat = 2
        let context = try XCTUnwrap(CGContext(data: nil, width: Int(view.bounds.width * scale),
            height: Int(view.bounds.height * scale), bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: view.bounds.height * scale)
        context.scaleBy(x: scale, y: -scale)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        TECompactPlate.withFinishedPictures { view.draw(view.bounds) }
        return try XCTUnwrap(context.makeImage())
    }

    /// One object of a checked-in file under schema/app-cli.
    private func schema(_ name: String) throws -> [String: Any] {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/" + name).standardizedFileURL
        return try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
    }

    /// One pasted ZCode key: both windows read, then kept through a timeout, as the engine publishes them.
    private func timedOutRows() throws -> WireRowsSnapshot {
        let scopes = try XCTUnwrap(schema("provider-descriptors.json")["scopes"] as? [[String: Any]])
        let provider = try XCTUnwrap(scopes.first { $0["id"] as? String == "zai.account_usage.api_key" }?["owner"] as? String)
        var root = try schema("captures/WireRowsSnapshot.json")
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        var row = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        var account = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
        let template = try XCTUnwrap((account["windows"] as? [[String: Any]])?.first)
        let stamp = { (date: Date) in ISO8601DateFormatter().string(from: date) }
        func window(_ id: String, role: String, seconds: Int, en: String, zh: String, remaining: Int) -> [String: Any] {
            var value = template
            for key in ["modelScope", "displayEnds", "nextChangeAt", "full"] { value.removeValue(forKey: key) }
            let reset = stamp(read.addingTimeInterval(TimeInterval(seconds)))
            value["id"] = id; value["role"] = role; value["durationSeconds"] = seconds
            value["label"] = ["en": en, "zh": zh]; value["limitKey"] = "main"; value["poolKey"] = "main"
            value["remainingPercent"] = remaining; value["resetsAt"] = reset; value["validUntil"] = reset
            value["displayUntil"] = reset; value["observedAt"] = stamp(read); value["current"] = false
            return value
        }
        for key in ["quotaDisplay", "activity", "resetCards", "credits", "today", "nextChangeAt"] { account.removeValue(forKey: key) }
        account["route"] = "api_key_api"; account["subscriptionRef"] = Self.member; account["accountLocator"] = Self.member
        account["plan"] = ["id": "pro", "name": ["en": "Pro", "zh": "Pro"]]
        account["valueState"] = "retained"; account["observedAt"] = stamp(read)
        account["freshUntil"] = stamp(read.addingTimeInterval(600))
        account["lastFailure"] = ["code": "timeout", "at": stamp(read.addingTimeInterval(600)), "class": "nothing_to_do",
                                  "text": ["en": "Can't reach the service", "zh": "连不上服务"],
                                  "nextStep": ["en": "No action needed; it retries on its own", "zh": "会自动重试，不用处理"]]
        account["windows"] = [window("session:18000:main:main", role: "session", seconds: 18_000, en: "5 hours", zh: "5小时", remaining: 75),
                              window("weekly:604800:main:main", role: "weekly", seconds: 604_800, en: "Weekly", zh: "每周", remaining: 55)]
        row.removeValue(forKey: "quotaDisplay")
        row["id"] = provider; row["order"] = 1; row["vendorKey"] = provider
        row["name"] = ["en": "ZCode / GLM", "zh": "ZCode / GLM"]
        row["consent"] = "allowed"; row["surfaces"] = ["dock", "menu", "settings"]; row["state"] = "stale"
        row["reason"] = ["code": "stale_reading", "text": ["en": "A retained reading is shown", "zh": "正在显示保留的旧读数"]]
        row["nextStep"] = ["action": "refresh", "text": ["en": "Refresh when permitted", "zh": "在允许时刷新"],
                           "availableAt": NSNull(), "disabledReason": NSNull()]
        row["expiresAt"] = NSNull(); row["stateAfterExpiry"] = NSNull()
        row["accounts"] = [account]
        projection["rows"] = [row]; projection["resetEvents"] = []; projection["forecasts"] = []
        root["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
    }
}
