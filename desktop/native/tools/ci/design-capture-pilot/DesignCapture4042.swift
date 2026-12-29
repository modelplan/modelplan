// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanWire
import ModelPlanShell
@testable import ModelPlanAppIntegration

@MainActor final class DesignCapture4042: XCTestCase {
    func testLightEnglish() async throws { try await capture(.english, dark: false) }
    func testDarkEnglish() async throws { try await capture(.english, dark: true) }
    func testLightChinese() async throws { try await capture(.chinese, dark: false) }
    func testDarkChinese() async throws { try await capture(.chinese, dark: true) }

    private func capture(_ language: SettingsLanguage, dark: Bool) async throws {
        let out = try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"])
        let app = NSApplication.shared
        let previous = app.appearance
        defer { app.appearance = previous }
        app.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let store = try EngineRowsEntry.makeSettingsStore(applicationSupport: profile, preferredLanguages: [language.rawValue])
        try await store.update {
            $0.language = language
            $0.followsSystemLanguage = false
            $0.te.appearance = dark ? .night : .day
        }
        let application = EngineRowsEntry.make(configuration: .init(executableURL: profile.appendingPathComponent("not-launched"),
                applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: store, createsNativePanels: false, activateSettings: {})
        let editor = application.settingsHost.application.editor
        await editor.reload()
        var context = editor.context
        let tools = Array(GeneratedProviders.catalogue.providers.prefix(4))
        XCTAssertEqual(tools.count, 4)
        let healthy = tools[0].id, failed = tools[1].id, paused = SettingsConnectionTool.kiro.rawValue, available = tools[3]
        context.subscriptions = [
            .init(id: healthy, name: SettingsScopeConsentView.toolName(healthy), plan: "Pro", source: .fresh, tool: healthy),
            .init(id: failed, name: SettingsScopeConsentView.toolName(failed), plan: "Pro", source: .unavailable,
                  cause: .words("timeout", tool: failed), tool: failed),
            .init(id: paused, name: SettingsScopeConsentView.toolName(paused), plan: "Pro", source: .unavailable,
                  cause: .words("never_read", tool: paused, lastCause: "not_signed_in"), tool: paused),
        ]
        editor.update(context: context)
        // Use the ready test seam so the detected tool has a real, enabled Add action.
        let entry = ScopeConsentEntry(client: application.composition.client, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1,
                      consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs,
                      stopHistory: intent.stopHistoryIDs, forget: intent.forgetIDs)
        })
        entry.markImage = application.scopeConsentEntry.markImage
        let scope = try XCTUnwrap(available.consentScopes.first { $0.hasSuffix(".runtime_usage") })
        let detected = try WireConsentScope(scope: scope, tool: available.id, route: .runtimeRpc,
            detected: true, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
        entry.acceptedFacts(try WireConsentFacts(consentTextVersion: 17, scopes: [detected]))
        entry.controller.onRetryTool = { _ in }
        let presence = PulseDockPresence(currentPolicy: { .accessory }, setPolicy: { _ in }, activate: {})
        let preview = try SettingsFramePreview(editor: editor, presence: presence, consentEntry: entry)
        defer { preview.hide() }
        preview.hostWindow.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        preview.show(paneID: "subscriptions")
        XCTAssertEqual(preview.hostWindow.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]), dark ? .darkAqua : .aqua)
        let frame = try XCTUnwrap(preview.hostWindow.contentView as? TEWindowFrame)
        XCTAssertEqual(frame.selectedSection, "section-subs")
        for _ in 0..<10 { await Task.yield(); frame.layoutSubtreeIfNeeded() }
        func views(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(views) }
        func button(_ id: String) throws -> NSButton {
            try XCTUnwrap(views(frame).first { $0.accessibilityIdentifier() == id } as? NSButton, id)
        }
        try button("subscriptions.connect").performClick(nil)
        for _ in 0..<10 { await Task.yield(); frame.layoutSubtreeIfNeeded() }
        frame.scrollBodyToTop()
        frame.layoutSubtreeIfNeeded()
        let ids = views(frame).map { $0.accessibilityIdentifier() }
        let retry = "subscriptions.fix." + failed
        let add = "subscriptions.add." + available.id
        let stopped = "subscriptions.status." + paused
        XCTAssertTrue(try button(retry).isEnabled)
        XCTAssertTrue(try button(add).isEnabled)
        XCTAssertTrue(ids.contains(stopped))
        XCTAssertTrue(try button("subscriptions.causeFix." + paused).isEnabled, "the paused row offers its own step while it is closed")
        let clip = try XCTUnwrap(frame.bodyView.superview as? NSClipView)
        for case let control as NSButton in views(frame.bodyView) where !control.isHiddenOrHasHiddenAncestor {
            let size = control.fittingSize
            XCTAssertGreaterThanOrEqual(control.bounds.width + 0.5, size.width,
                                        "\(control.title) \(control.bounds.width) < \(size.width)")
        }
        for id in [retry, stopped, add] {
            let control = try XCTUnwrap(views(frame).first { $0.accessibilityIdentifier() == id })
            XCTAssertTrue(clip.bounds.contains(clip.convert(control.bounds, from: control)), id)
        }
        for item in context.subscriptions {
            XCTAssertTrue(ids.contains("subscriptions.row." + item.id))
            XCTAssertFalse(ids.contains("subscriptions.management." + item.id))
            let label = try XCTUnwrap(views(frame).first { $0.accessibilityIdentifier() == "subscriptions.name." + item.id })
            XCTAssertGreaterThanOrEqual(label.bounds.width + 0.5, label.intrinsicContentSize.width, item.id)
            for part in ReaderCapability.allCases {
                let id = "subscriptions.cap." + part.rawValue + "." + item.id
                let cell = try XCTUnwrap(views(frame).first { $0.accessibilityIdentifier() == id })
                for case let word as NSTextField in views(cell) {
                    XCTAssertGreaterThanOrEqual(word.bounds.width + 0.5, word.intrinsicContentSize.width, word.stringValue)
                }
            }
        }
        preview.hostWindow.displayIfNeeded()
        let chrome = try XCTUnwrap(frame.superview)
        let bitmap = try XCTUnwrap(chrome.bitmapImageRepForCachingDisplay(in: chrome.bounds))
        chrome.cacheDisplay(in: chrome.bounds, to: bitmap)
        let name = "subscriptions-\(dark ? "dark" : "light")-\(language == .english ? "en" : "zh-CN").png"
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        let rendered = try XCTUnwrap(NSBitmapImageRep(data: png))
        // Sample the empty right-hand margin, away from the title bar and overlay scroller.
        let x = rendered.pixelsWide - Int(12 * CGFloat(rendered.pixelsWide) / chrome.bounds.width)
        let pixel = try XCTUnwrap(rendered.colorAt(x: x, y: rendered.pixelsHigh / 2)?.usingColorSpace(.sRGB))
        let brightness = (pixel.redComponent + pixel.greenComponent + pixel.blueComponent) / 3
        print("\(name) margin pixel \(x),\(rendered.pixelsHigh / 2): \(pixel)")
        XCTAssertTrue(dark ? brightness < 0.5 : brightness > 0.5, name)
        try png.write(to: URL(fileURLWithPath: out).appendingPathComponent(name))
    }
}
