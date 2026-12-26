// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanEngineClient
import ModelPlanSettings
import ModelPlanWire
import XCTest
@testable import ModelPlanAppIntegration

private let refusedTools = [SettingsConnectionTool.zai, .opencodego].map(\.rawValue)

/// The only request this scene answers is the first Done. Deliver the clear and the partial
/// receipt before returning from grant, as the app's client does.
private actor RefusedSignInClient: EngineClient {
    private weak var controller: ScopeConsentController?
    func attach(_ controller: ScopeConsentController) { self.controller = controller }
    nonisolated func isCurrent(_ context: EngineDeliveryContext) -> Bool { false }
    func grant(_ request: WireConsentGrantParams, userAction: EngineUserAction?, timeout: Duration?) async throws -> EngineRequestCompletion {
        let controller = try XCTUnwrap(controller)
        XCTAssertEqual(request.partial, true)
        XCTAssertEqual(request.allow, ["gemini.account_usage.saved_login", "opencodego.account_usage.api_key", "zai.account_usage.api_key"])
        XCTAssertTrue(request.deny.isEmpty)
        let refusals = try refusedTools.map { try WireConsentRefusal(tool: $0, reason: "reader_unavailable") }
        let receipt = try WireConsentReceipt(requestId: request.requestId, committed: true, committedGeneration: 2,
                                             code: .ok, refused: refusals)
        let floor = EngineConsentFloor(storeEpoch: "synthetic", generation: 2)
        await controller.clearAcceptedPrivateState()
        await controller.receiveAcceptedGrant(.init(receipt: receipt, committedAt: floor,
            delivery: .init(sessionID: "synthetic", floor: floor, revision: 1), supersededByLaterConsent: false))
        return .init(requestID: .string(request.requestId))
    }

    func start() throws -> EngineDeliveryContext { throw EngineClientError.unsupportedCapability }
    func retry() throws -> EngineDeliveryContext { throw EngineClientError.unsupportedCapability }
    func stop() {}
    func subscribeRows(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func consent(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func refresh(_ request: WireRefreshRequestParams, timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func history(_ query: WireHistoryQueryParams, timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func cockpit(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func publication(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func pluginInstall(_ request: WirePluginInstallParams, timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
    func diagnostics(timeout: Duration?) throws -> EngineRequestCompletion { throw EngineClientError.unsupportedCapability }
}

@MainActor final class DesignCapture3634: XCTestCase {
    private func facts(saved: Bool) throws -> WireConsentFacts {
        func scope(_ tool: SettingsConnectionTool, _ path: String, _ route: RowsRoute, state: WireConsentState = .unset) throws -> WireConsentScope {
            try .init(scope: tool.rawValue + ".account_usage." + path, tool: tool.rawValue, route: route, detected: true, retired: false, state: state,
                      defaultCheck: false, cleanupPending: false)
        }
        return try .init(consentTextVersion: 17, scopes: [
            scope(.zai, "api_key", .apiKeyApi),
            scope(.zai, "saved_login", .savedLoginApi),
            scope(.opencodego, "api_key", .apiKeyApi),
            scope(.opencodego, "opencode_store", .savedLoginApi),
            scope(.gemini, "saved_login", .savedLoginApi, state: saved ? .allowed : .unset)
        ])
    }

    func testHostedDesignCapture3634FirstRun() async throws {
        let path = try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"])
        let output = URL(fileURLWithPath: path, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let app = NSApplication.shared
        let original = app.appearance
        defer { app.appearance = original }
        for (finish, theme, appearance) in [("silver", SettingsTheme.day, NSAppearance.Name.aqua), ("black", .night, .darkAqua)] {
            app.appearance = NSAppearance(named: appearance)
            for (locale, language) in [("en-US", SettingsLanguage.english), ("zh-CN", .chinese)] {
                try await capture(theme: theme, language: language, suffix: "\(finish)-\(locale)", output: output)
            }
        }
    }

    private func capture(theme: SettingsTheme, language: SettingsLanguage, suffix: String, output: URL) async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: profile, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: profile) }
        let store = try SettingsStore(url: profile.appendingPathComponent("preferences.json"))
        try await store.update {
            $0.language = language
            $0.followsSystemLanguage = false
            $0.te.appearance = theme
        }
        let client = RefusedSignInClient()
        let entry = ScopeConsentEntry(client: client, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1,
                      consentTextVersion: 17, allow: intent.allowIDs, deny: intent.denyIDs, partial: intent.partial)
        })
        entry.markImage = { ScopeConsentMarks.image(for: $0) }
        let controller = entry.controller
        await client.attach(controller)
        // Keep the scan at the instant the reader answers, including during deferred layout.
        controller.clock = { Date(timeIntervalSince1970: 0) }
        let page = SettingsFirstRunController(editor: SettingsEditor(store: store), scopeConsentEntry: entry)
        page.presence = FirstRunPresenceDetector(home: profile.path, searchDirectories: []) { _ in false }
        await page.present()
        defer { page.close() }
        let window = try XCTUnwrap(page.window)
        let root = try XCTUnwrap(window.contentView)
        entry.acceptedFacts(try facts(saved: false))
        try button("firstRun.done", in: root).performClick(nil)
        try await g1Wait("the partial save message") { page.errorMessage != nil }
        entry.acceptedFacts(try facts(saved: true))
        let message = try XCTUnwrap(page.errorMessage)
        XCTAssertEqual(controller.firstRunRefusals.map(\.tool), refusedTools)
        XCTAssertTrue(controller.firstRunSavedOthers)

        try await picture("after-refusal-\(suffix)", page: page, controller: controller, ticked: false, output: output)
        for tool in refusedTools { try button("scope.firstRun.optin." + tool, in: root).performClick(nil) }
        XCTAssertNotEqual(page.errorMessage, message)
        XCTAssertEqual(controller.firstRunChoiceIntent()?.allowIDs, [
            "opencodego.account_usage.api_key", "opencodego.account_usage.opencode_store",
            "zai.account_usage.api_key", "zai.account_usage.saved_login"
        ])
        XCTAssertEqual(controller.firstRunChoiceIntent()?.denyIDs, [])
        try await picture("box-ticked-\(suffix)", page: page, controller: controller, ticked: true, output: output)
        for tool in refusedTools { try button("scope.firstRun.optin." + tool, in: root).performClick(nil) }
        XCTAssertEqual(page.errorMessage, message)
        try await picture("box-unticked-\(suffix)", page: page, controller: controller, ticked: false, output: output)
    }

    private func control(_ id: String, in view: NSView) -> NSView? {
        if view.accessibilityIdentifier() == id { return view }
        for child in view.subviews {
            if let found = control(id, in: child) { return found }
        }
        return nil
    }

    private func button(_ id: String, in root: NSView) throws -> NSButton {
        let button = try XCTUnwrap(control(id, in: root) as? NSButton, id)
        XCTAssertTrue(button.isEnabled, id)
        return button
    }

    private func picture(_ name: String, page: SettingsFirstRunController, controller: ScopeConsentController,
                         ticked: Bool, output: URL) async throws {
        let window = try XCTUnwrap(page.window)
        let root = try XCTUnwrap(window.contentView)
        let scroll = try XCTUnwrap(root.subviews.first as? NSScrollView)
        let document = try XCTUnwrap(scroll.documentView)
        // The app normally caps the window at the display height. Let the wrapped labels settle
        // and fit the entire document so a short runner display cannot cut off the footer.
        for _ in 0..<3 {
            root.layoutSubtreeIfNeeded()
            try await Task.sleep(for: .milliseconds(100))
            let height = ceil(document.fittingSize.height)
            if height > root.bounds.height {
                window.setContentSize(NSSize(width: root.bounds.width, height: height))
            }
        }
        scroll.contentView.scroll(to: .zero)
        root.layoutSubtreeIfNeeded()
        window.displayIfNeeded()
        let message = try XCTUnwrap(control("firstRun.status", in: root) as? NSTextField)
        XCTAssertEqual(message.stringValue, try XCTUnwrap(page.errorMessage))
        var visible: [NSView] = [message, try button("firstRun.done", in: root)]
        for tool in refusedTools {
            let row = try button("scope.firstRun.tool." + tool, in: root)
            let box = try button("scope.firstRun.optin." + tool, in: root)
            XCTAssertEqual(row.state, ticked ? .on : .off)
            XCTAssertEqual(box.state, row.state)
            XCTAssertEqual(controller.isFirstRunRefused(tool), !ticked)
            let id = "scope.firstRun." + (ticked ? "reads." : "status.") + tool
            let status = try XCTUnwrap(control(id, in: root) as? NSTextField, id)
            XCTAssertFalse(status.stringValue.isEmpty, id)
            if !ticked { XCTAssertEqual(controller.firstRunToolStatus(tool), .notSaved) }
            visible += [row, box, status]
        }
        if !ticked { XCTAssertNil(controller.firstRunChoiceIntent()) }
        for view in visible {
            XCTAssertFalse(view.isHiddenOrHasHiddenAncestor, name)
            XCTAssertFalse(view.bounds.isEmpty, name)
            XCTAssertTrue(root.bounds.contains(view.convert(view.bounds, to: root)), name)
        }

        let chrome = try XCTUnwrap(root.superview)
        let bounds = chrome.bounds
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(bounds.width * 2),
            pixelsHigh: Int(bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.size = bounds.size
        chrome.cacheDisplay(in: bounds, to: bitmap)
        let samples = (1...9).flatMap { row in
            (1...9).compactMap { column in
                bitmap.colorAt(x: bitmap.pixelsWide * column / 10, y: bitmap.pixelsHigh * row / 10)
            }
        }
        XCTAssertTrue(samples.contains { $0 != samples.first }, "\(name) is blank")
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
            .write(to: output.appendingPathComponent(name + ".png"))
    }
}
