// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanTEShell
@_spi(DockResourceChecks) @testable import ModelPlanAppIntegration

/// Both old installations completed onboarding before the first launch with a shared store.
enum FirstStartFiles {
    static func official() throws -> Data {
        try settings(edge: "left", theme: "night", language: "zh-CN")
    }

    static func community() throws -> Data {
        try settings(edge: "right", theme: "day", language: "en")
    }

    private static func settings(edge: String, theme: String, language: String) throws -> Data {
        var onboarding = OnboardingState()
        onboarding.next()
        let progress = try JSONSerialization.jsonObject(with: JSONEncoder().encode(onboarding))
        let preferences: [String: Any] = [
            "dockEdge": edge, "theme": theme, "language": language, "onboarding": progress,
            "showDock": true, "autoHide": false, "motion": "off", "openAtLogin": false
        ]
        return try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "preferences": preferences])
    }

    static func seed(_ support: URL, official: Data?, community: Data?) throws {
        // Only Native owns legacy Core. A conflicting file beside the official settings must be ignored.
        for (group, settings, favourite) in [("Beta07", official, "official-model"), ("Native", community, "community-model")] {
            let folder = support.appendingPathComponent("ModelPlan/" + group)
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            try settings?.write(to: folder.appendingPathComponent("settings-v1.json"))
            let core = try JSONSerialization.data(withJSONObject: ["schemaVersion": 1, "favouriteModelIDs": [favourite]])
            try core.write(to: folder.appendingPathComponent("community-v1.json"))
        }
    }
}

@MainActor final class DesignCapture3864: XCTestCase {
    func testHostedDesignCapture3864FirstStart() async throws {
        guard let path = ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"] else {
            throw XCTSkip("Requires the hosted design capture output directory")
        }
        let output = URL(fileURLWithPath: path, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        try await capture(.official, name: "official", finish: .black, general: "通用", into: output)
        try await capture(.neutral, name: "community", finish: .silver, general: "General", into: output)
    }

    private func capture(_ edition: ProductionEdition, name: String, finish: TEWindowFrame.Finish,
                         general: String, into output: URL) async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("first-start-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        try FirstStartFiles.seed(profile, official: FirstStartFiles.official(), community: FirstStartFiles.community())
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: ["en"], edition: edition)
        let now = Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970))
        let member = WP15Rows.Member.tight
        let rows = try WP15Rows.snapshot([member], base: now, sessionForecastKnown: false)
        let app = EngineRowsEntry.make(configuration: .init(executableURL: profile.appendingPathComponent("synthetic-helper"),
            applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: store, createsNativePanels: false, bundleURL: profile.appendingPathComponent("Synthetic.app"),
            dockEnvironment: normalEntryTestEnvironment, edition: edition, deadlineNow: { now },
            makeClient: { _, target in WP15Engine(store: target, rows: rows) },
            isolatedResetNotificationLedger: profile.appendingPathComponent("reset-notifications.json"), activateSettings: {})
        await app.prepare()
        app.allowDockPresentation()
        await app.composition.start()
        do {
            let dock = app.composition.dock
            for _ in 0..<1000 where dock.dockView.presentedReadingsForChecks[member.ref] == nil {
                try await Task.sleep(for: .milliseconds(10))
            }
            _ = try XCTUnwrap(dock.dockView.presentedReadingsForChecks[member.ref], "The widget never drew its reading")
            try await Task.sleep(for: .milliseconds(600))
            dock.refreshPresence()
            let placement = try XCTUnwrap(dock.edgePresentation?.placement)
            XCTAssertEqual(placement.edge, edition == .official ? .left : .right)
            let painted = try XCTUnwrap(dock.edgePresentation?.paintedFrame)
            let display = try XCTUnwrap(normalEntryTestEnvironment().displays.first)
            XCTAssertTrue(display.frame.contains(painted))
            XCTAssertTrue(edition == .official ? painted.midX < display.frame.midX : painted.midX > display.frame.midX)
            try drawDisplay(display, widget: dock.dockView, at: painted,
                            to: output.appendingPathComponent("first-start-\(name)-display.png"))

            await app.settingsHost.present(paneID: "general", origin: .userInitiated)
            let window = try XCTUnwrap(app.settingsHost.window)
            let frame = try XCTUnwrap(window.contentView as? TEWindowFrame)
            XCTAssertEqual(frame.selectedSection, "section-general")
            XCTAssertEqual(frame.finish, finish)
            XCTAssertTrue(frame.navigationKeys.contains { $0.title == general })
            try await Task.sleep(for: .milliseconds(500))
            _ = try await SettingsWindowCaptureTests.captureWindow(window, frame: frame, key: "section-general",
                file: "first-start-\(name)-general.png", into: output)
        } catch {
            await stop(app)
            throw error
        }
        await stop(app)
    }

    private func stop(_ app: EngineDockMenuApplication) async {
        app.settingsHost.suspend()
        await app.composition.stop()
        app.composition.dock.close()
    }

    // Draw only the synthetic display and the actual widget at the host's painted frame.
    private func drawDisplay(_ display: DockDisplayArea, widget: NSView, at frame: CGRect, to file: URL) throws {
        XCTAssertEqual(widget.bounds.width, frame.width, accuracy: 1)
        XCTAssertEqual(widget.bounds.height, frame.height, accuracy: 1)
        let area = display.frame
        let context = try XCTUnwrap(CGContext(data: nil, width: Int(area.width), height: Int(area.height),
            bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.setFillColor(CGColor(gray: 0.36, alpha: 1))
        context.fill(area)
        context.setFillColor(CGColor(gray: 0.52, alpha: 1))
        context.fill(display.usableFrame)
        context.translateBy(x: frame.minX, y: frame.maxY)
        context.scaleBy(x: 1, y: -1)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        widget.draw(widget.bounds)
        let bitmap = NSBitmapImageRep(cgImage: try XCTUnwrap(context.makeImage()))
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        try png.write(to: file)
    }
}
