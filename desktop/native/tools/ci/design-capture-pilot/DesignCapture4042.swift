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
        try await store.update { $0.language = language }
        let application = EngineRowsEntry.make(configuration: .init(executableURL: profile.appendingPathComponent("not-launched"),
                applicationVersion: "synthetic", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: store, createsNativePanels: false, activateSettings: {})
        let editor = application.settingsHost.application.editor
        await editor.reload()
        var context = editor.context
        let tools = GeneratedProviders.catalogue.providers.prefix(4)
        XCTAssertEqual(tools.count, 4)
        context.subscriptions = tools.map { tool in
            SettingsSubscription(id: tool.id, name: SettingsScopeConsentView.toolName(tool.id),
                                 plan: "Pro", source: .fresh, tool: tool.id)
        }
        editor.update(context: context)
        let presence = PulseDockPresence(currentPolicy: { .accessory }, setPolicy: { _ in }, activate: {})
        let preview = try SettingsFramePreview(editor: editor, presence: presence, consentEntry: application.scopeConsentEntry)
        defer { preview.hide() }
        preview.show(paneID: "subscriptions")
        let frame = try XCTUnwrap(preview.hostWindow.contentView as? TEWindowFrame)
        XCTAssertEqual(frame.selectedSection, "section-subs")
        for _ in 0..<10 { await Task.yield(); frame.layoutSubtreeIfNeeded() }
        func identifiers(_ view: NSView) -> [String] {
            [view.accessibilityIdentifier()].compactMap { $0 } + view.subviews.flatMap(identifiers)
        }
        let ids = identifiers(frame)
        for item in context.subscriptions {
            XCTAssertTrue(ids.contains("subscriptions.row." + item.id))
            XCTAssertFalse(ids.contains("subscriptions.management." + item.id))
        }
        preview.hostWindow.displayIfNeeded()
        let chrome = try XCTUnwrap(frame.superview)
        let bitmap = try XCTUnwrap(chrome.bitmapImageRepForCachingDisplay(in: chrome.bounds))
        chrome.cacheDisplay(in: chrome.bounds, to: bitmap)
        let name = "subscriptions-\(dark ? "dark" : "light")-\(language == .english ? "en" : "zh-CN").png"
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: URL(fileURLWithPath: out).appendingPathComponent(name))
    }
}
