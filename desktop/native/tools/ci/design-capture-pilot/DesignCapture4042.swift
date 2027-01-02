// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanAppIntegration

#if CAPTURE_DECK_CONSENT_SIGN_IN
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb

private struct SignInFixture: Decodable {
    struct Tool: Decodable {
        let id: String, name: String, detected: Bool, quotaSources: [String], quotaLocations: [String]
    }
    let signIn: Tool
    let signInFile: String
}

extension G1SettingsJourneys {
    func testHostedDesignCapture4042() async throws {
        let tools = try JSONDecoder().decode(SignInFixture.self, from: edgeOutput(["deck-tools"]))
        let tool = tools.signIn
        try await edgeCaptures("consent-sign-in") { capture, suffix, locale, dark in
            try await edgeDeck(capture, area: "deck-waiting", suffix: suffix, locale: locale, dark: dark) { page in
                page.coordinator.detectedTools = [.init(id: tool.id, name: tool.name, detected: tool.detected,
                                                   quotaSources: tool.quotaSources, quotaLocations: tool.quotaLocations)]
                try await page.press("key-page-usage")
                try await page.press("key-sub-1")
                try await page.waitDOM("document.querySelector('[data-role=consent-title]')?.textContent.includes('\(tool.name)')")
                let picture = try await page.image("deck-consent-sign-in")
                // Every line is whole and on the glass, and the file is named once.
                try await page.waitDOM("""
                    (() => {
                      const glass = document.querySelector('[data-role=te-screen]').getBoundingClientRect();
                      const lines = Array.from(document.querySelectorAll(
                        '.te-screen-title, .te-focused-consent, [data-role=consent-title], .te-consent dt, .te-consent dd, .te-lower button'));
                      // One pixel of height is the rounding of a line box; a cut line differs by much more.
                      const whole = line => { const box = line.getBoundingClientRect();
                        return line.scrollWidth <= line.clientWidth && line.scrollHeight <= line.clientHeight + 1 && box.height > 0 &&
                          box.left >= glass.left && box.top >= glass.top && box.right <= glass.right && box.bottom <= glass.bottom; };
                      return lines.length === 13 && lines.every(whole) &&
                        document.querySelector('[data-role=te-screen]').textContent.split('\(tools.signInFile)').length === 2;
                    })()
                    """)
                return [picture]
            }
        }
    }
}
#else
import AppKit
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanWire
import ModelPlanShell

@MainActor final class DesignCapture4042: XCTestCase {
    func testLightEnglish() async throws { try await capture(.english, dark: false) }
    func testDarkEnglish() async throws { try await capture(.english, dark: true) }
    func testLightChinese() async throws { try await capture(.chinese, dark: false) }
    func testDarkChinese() async throws { try await capture(.chinese, dark: true) }

    func testFirstReading() async throws {
        for dark in [false, true] {
            for language in SettingsLanguage.allCases {
                try await capture(language, dark: dark, firstReading: true)
            }
        }
    }

    func testSubscriptionsAddEmpty() async throws {
        for dark in [false, true] {
            for language in [SettingsLanguage.english, .chinese] {
                try await capture(language, dark: dark, emptyAdd: true)
            }
        }
    }

    @MainActor private func views(_ view: NSView) -> [NSView] {
        [view] + view.subviews.flatMap { views($0) }
    }

    @MainActor private func capture(_ language: SettingsLanguage, dark: Bool, emptyAdd: Bool = false,
                                    firstReading: Bool = false) async throws {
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
        if emptyAdd {
            let entry = ScopeConsentEntry(client: application.composition.client, ready: { true })
            entry.markImage = application.scopeConsentEntry.markImage
            try await captureEmptyAdd(editor, entry: entry, language: language, dark: dark, out: out)
            return
        }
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
        if firstReading { context.subscriptions = [] }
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
        let waiting = SettingsConnectionTool.antigravity.rawValue
        let allowed = try WireConsentScope(scope: waiting + ".runtime_usage", tool: waiting, route: .runtimeRpc,
            detected: true, retired: false, state: .allowed, defaultCheck: true, cleanupPending: false)
        entry.acceptedFacts(try WireConsentFacts(consentTextVersion: 17, scopes: firstReading ? [allowed] : [detected, allowed]))
        // Supply the app's normal consent and row inputs. The manager decides which actions are available.
        let cause = ReaderCause.words("runtime_missing", tool: waiting)
        let hint = try XCTUnwrap(cause.nextStep)
        let reason = try RowsReason(code: .runtimeMissing, class: cause.kind, text: .init(en: cause.reason.english, zh: cause.reason.chinese))
        let name = SettingsScopeConsentView.toolName(waiting)
        let row = try RowsRow(id: waiting, kind: .tool, order: 0, name: .init(en: name.english, zh: name.chinese),
            surfaces: [.settings], consent: .allowed, state: .failed, reason: reason,
            nextStep: .init(action: .none, text: .init(en: hint.english, zh: hint.chinese)), accounts: [])
        entry.controller.receiveAcceptedRows(try WireRowsSnapshot(sequence: 1, projection: .init(
            rowsVersion: WireProtocol.rowsVersion, rows: [row], rowsSummary: .init(state: .ok, reason: reason, text: reason.text))))
        XCTAssertTrue(entry.controller.isToolReading(waiting))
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
        @MainActor func button(_ id: String) throws -> NSButton {
            try XCTUnwrap(views(frame).first { $0.accessibilityIdentifier() == id } as? NSButton, id)
        }
        if firstReading {
            try checkHint(frame, tool: waiting, hint: hint.value(language), open: false)
            try save(frame, prefix: "subscriptions-first-reading-closed", language: language, dark: dark, out: out)
            try button("subscriptions.details." + waiting).performClick(nil)
            for _ in 0..<10 { await Task.yield(); frame.layoutSubtreeIfNeeded() }
            try checkHint(frame, tool: waiting, hint: hint.value(language), open: true)
            try save(frame, prefix: "subscriptions-first-reading-open", language: language, dark: dark, out: out)
            return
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
        try checkHint(frame, tool: waiting, hint: hint.value(language), open: false)
        try save(frame, prefix: "subscriptions", language: language, dark: dark, out: out)
    }

    private func checkHint(_ frame: TEWindowFrame, tool: String, hint: String, open: Bool) throws {
        let controls = views(frame)
        func control(_ part: String) throws -> NSView {
            let id = "subscriptions." + part + "." + tool
            return try XCTUnwrap(controls.first { $0.accessibilityIdentifier() == id }, id)
        }
        let row = try control("row")
        let name = try control("name")
        let toggle = try XCTUnwrap(control("visible") as? NSSwitch)
        let status = try XCTUnwrap(control("status") as? NSTextField)
        XCTAssertEqual(toggle.state, .on)
        XCTAssertEqual(status.stringValue, hint)
        XCTAssertEqual(status.textColor, TEHostedLook(finish: frame.finish).color(.note))
        XCTAssertEqual(controls.contains { $0.accessibilityIdentifier() == "subscriptions.management." + tool }, open)
        for action in ["fix", "retry", "permissions", "update", "restore"] {
            XCTAssertFalse(controls.contains { $0.accessibilityIdentifier() == "subscriptions." + action + "." + tool })
        }
        let bounds = status.convert(status.bounds, to: row)
        let title = name.convert(name.bounds, to: row)
        XCTAssertEqual(bounds.minX + status.alignmentRectInsets.left, title.minX + name.alignmentRectInsets.left, accuracy: 1)
        XCTAssertFalse(bounds.intersects(title))
        XCTAssertFalse(bounds.intersects(toggle.convert(toggle.bounds, to: row)))
        XCTAssertTrue(row.bounds.insetBy(dx: -1, dy: -1).contains(bounds))
        let needed = try XCTUnwrap(status.cell).cellSize(forBounds: NSRect(x: 0, y: 0, width: bounds.width, height: 10_000))
        XCTAssertLessThanOrEqual(needed.height, bounds.height + 1, hint)
        let clip = try XCTUnwrap(frame.bodyView.superview as? NSClipView)
        XCTAssertTrue(clip.bounds.contains(clip.convert(status.bounds, from: status)), hint)
    }

    @MainActor private func captureEmptyAdd(_ editor: SettingsEditor, entry: ScopeConsentEntry,
                                            language: SettingsLanguage, dark: Bool, out: String) async throws {
        let codex = SettingsConnectionTool.codex.rawValue
        var context = editor.context
        context.subscriptions = [
            .init(id: "0000000000000011", name: SettingsScopeConsentView.toolName(codex),
                  source: .fresh, tool: codex, readRoute: .runtimeRpc)
        ]
        for number in 1...4 {
            let tool = "declared:sample\(number)"
            context.subscriptions.append(.init(id: tool, name: .init("Sample \(number)", "示例 \(number)"),
                                               source: .fresh, tool: tool))
        }
        editor.update(context: context)
        let login = try WireConsentScope(scope: codex + ".account_usage.saved_login", tool: codex, route: .savedLoginApi,
            detected: true, retired: false, state: .unset, defaultCheck: true, cleanupPending: false)
        let history = try WireConsentScope(scope: codex + ".local_history", tool: codex, route: .localLog,
            detected: true, retired: false, state: .unset, defaultCheck: true, cleanupPending: false)
        let runtime = try WireConsentScope(scope: codex + ".runtime_usage", tool: codex, route: .runtimeRpc,
            detected: true, retired: false, state: .unset, defaultCheck: true, cleanupPending: false)
        entry.acceptedFacts(try WireConsentFacts(consentTextVersion: 17, scopes: [login, history, runtime]))
        XCTAssertEqual(entry.controller.settingsTools.map(\.tool), [codex])

        let presence = PulseDockPresence(currentPolicy: { .accessory }, setPolicy: { _ in }, activate: {})
        let preview = try SettingsFramePreview(editor: editor, presence: presence, consentEntry: entry)
        defer { preview.hide() }
        let window = preview.hostWindow
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        let frame = try XCTUnwrap(window.contentView as? TEWindowFrame)
        let target = NSRect(x: 0, y: 0, width: 640, height: 580)
        frame.maximumContentHeight = window.contentRect(forFrameRect: target).height
        preview.show(paneID: "subscriptions")
        for _ in 0..<10 { await Task.yield(); frame.layoutSubtreeIfNeeded() }
        let controls = views(frame)
        for row in context.subscriptions {
            XCTAssertTrue(controls.contains { $0.accessibilityIdentifier() == "subscriptions.row." + row.id })
        }
        let add = try XCTUnwrap(controls.first { $0.accessibilityIdentifier() == "subscriptions.connect" } as? NSButton)
        XCTAssertTrue(add.isEnabled)
        add.performClick(nil)
        for _ in 0..<10 { await Task.yield(); frame.layoutSubtreeIfNeeded() }

        // Keep the scroll position chosen by Add.
        XCTAssertEqual(window.frame.size, target.size)
        let clip = try XCTUnwrap(frame.bodyView.superview as? NSClipView)
        for id in ["subscriptions.detected.heading", "subscriptions.detected.empty"] {
            let field = try XCTUnwrap(views(frame).first { $0.accessibilityIdentifier() == id } as? NSTextField, id)
            XCTAssertFalse(field.isHiddenOrHasHiddenAncestor || field.bounds.isEmpty, id)
            XCTAssertTrue(clip.bounds.contains(clip.convert(field.bounds, from: field)), id)
            XCTAssertTrue(field.visibleRect.contains(field.bounds), id)
        }
        try save(frame, prefix: "subscriptions-add-empty", language: language, dark: dark, out: out)

        // #4058: the end of the page, where the read access card closes, with its whole bottom border in sight.
        clip.scroll(to: NSPoint(x: 0, y: max(0, frame.bodyView.frame.height - clip.bounds.height)))
        frame.bodyView.enclosingScrollView?.reflectScrolledClipView(clip)
        frame.layoutSubtreeIfNeeded()
        let card = try XCTUnwrap(views(frame).compactMap { $0 as? SettingsSubscriptionsPane }.first)
        XCTAssertNotNil(card.permissionsHeading)
        XCTAssertGreaterThanOrEqual(clip.bounds.maxY, frame.bodyView.bounds.height - 0.5)
        let box = clip.convert(card.bounds, from: card)
        XCTAssertGreaterThan(box.maxY, clip.bounds.minY)
        XCTAssertLessThanOrEqual(box.maxY, clip.bounds.maxY + 0.5, "the card's bottom border is cut off")
        try save(frame, prefix: "subscriptions-add-empty-read-access-end", language: language, dark: dark, out: out)
    }

    @MainActor func save(_ frame: TEWindowFrame, prefix: String, language: SettingsLanguage,
                                 dark: Bool, out: String) throws {
        let window = try XCTUnwrap(frame.window)
        window.displayIfNeeded()
        let chrome = try XCTUnwrap(frame.superview)
        let bitmap = try XCTUnwrap(chrome.bitmapImageRepForCachingDisplay(in: chrome.bounds))
        chrome.cacheDisplay(in: chrome.bounds, to: bitmap)
        let name = "\(prefix)-\(dark ? "dark" : "light")-\(language == .english ? "en" : "zh-CN").png"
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
#endif
