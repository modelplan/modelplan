// SPDX-License-Identifier: MIT
// A pasted GLM key whose save was not confirmed (#4292): the row's key sheet, the dialog after a refused paste, the
// Settings row and its key entry, the Deck and its subscription manager. Silver and black, en-US and zh-CN. The sheet,
// the dialog and every sentence are the app's own, and its real backend holds two synthetic keys in memory; no Keychain
// is reached. Staged by the Design-captures registry into the integration target.
import AppKit
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanTEWindowLayout
import ModelPlanWire
import WebKit
import XCTest
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb

extension G1SettingsJourneys {
    func testHostedDesignCaptureReaderKeyUnconfirmed() async throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let saved = app.appearance
        defer { app.appearance = saved }
        // GLM was read with the earlier key, so its row keeps that reading.
        let rows = try DesignCapture3051(selector: NSSelectorFromString("testHostedDesignCapture3051WidgetStates"))
            .failureRows("key_save_unconfirmed", kept: true)
        var images: [[String: Any]] = []
        for (finish, dark) in [("silver", false), ("black", true)] {
            for (locale, language) in [("en-US", SettingsLanguage.english), ("zh-CN", .chinese)] {
                app.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
                let suffix = "\(finish)-\(locale)"
                let sheet = TEManagedSubscriptions.unconfirmedKeyAlert(.zai, language: language)
                XCTAssertNil(sheet.window.defaultButtonCell, "\(suffix): Return presses no button")
                XCTAssertEqual(sheet.buttons.map { $0.title }, language == .english ? ["Remove", "Cancel"] : ["移除", "取消"])
                XCTAssertNil(sheet.accessoryView, "\(suffix): nothing asks for another key")
                images.append(try await keySheet(capture, sheet, scenario: "sheet-unconfirmed-\(suffix)", locale: locale))
                let message = try await refusedPaste()
                let refused = TEManagedSubscriptions.keyResultAlert(message, language: language)
                images.append(try await keySheet(capture, refused, scenario: "dialog-paste-refused-\(suffix)", locale: locale))
                images += try await SettingsWindowCaptureTests(selector: NSSelectorFromString("testCaptureSettingsWindowWhenRequested"))
                    .drawUnconfirmedSave(rows, into: capture.output, dark: dark, locale: locale) { await unconfirmedSaveBackend() }
                images += try await SettingsWindowCaptureTests(selector: NSSelectorFromString("testCaptureSettingsWindowWhenRequested"))
                    .drawUnconfirmedSave(rows, into: capture.output, dark: dark, locale: locale, losesReply: true) { await lostReplyBackend() }
                app.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
                images += try await managerPictures(capture, rows, suffix: suffix, locale: locale, language: language, dark: dark)
                images += try await edgeDeck(capture, area: "unconfirmed", suffix: suffix, locale: locale, dark: dark)
            }
        }
        try capture.writeManifest([
            "subjectPR": try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_PR"].flatMap(Int.init)),
            "headSHA": capture.headSHA,
            "harnessSHA": try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"]),
            "runAttempt": capture.attempt, "area": "reader-key-unconfirmed", "captures": images
        ])
    }

    /// The Deck's subscription manager over the same row, closed and then opened by the focus the Deck sends. The page's own
    /// boxes tell whether the status, the button or the "API key" line is cut or overlaps; the verifier reports them.
    private func managerPictures(_ capture: HostedDesignCapture, _ rows: WireRowsSnapshot, suffix: String, locale: String,
                                 language: SettingsLanguage, dark: Bool) async throws -> [[String: Any]] {
        let app = try await SettingsWindowCaptureTests(selector: NSSelectorFromString("testCaptureSettingsWindowWhenRequested"))
            .launchWithGLMKeys(rows, dark: dark, english: language == .english, readerKeys: await unconfirmedSaveBackend())
        defer { app.settingsHost.suspend() }
        let root = CommunityCockpitEntryTests.repoRoot().appendingPathComponent("desktop/cockpit/.tmp/official")
        let manifest = try Data(contentsOf: root.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let layout = try TELayout.decode(Data(contentsOf: try XCTUnwrap(TEWindowLayoutResource.url)))
        let surface = try XCTUnwrap(layout.surfaces.first { $0.id == "subscriptions" })
        let panel = try XCTUnwrap(TEAuxiliaryPanel(bundle: bundle, surface: surface))
        defer { panel.close() }
        let editor = app.settingsHost.application.editor
        try await g1Wait("the GLM row reaches the app") { app.composition.store.snapshot.rows != nil }
        // The capture runs without native Dock panels, so the delivered account is projected through the host.
        let provider = EngineDockContentProvider(source: app.composition.provider)
        var context = editor.context
        context.subscriptions = provider.makeContent(.init(snapshot: nil, diagnostics: .init(), now: Date())).snapshot.subscriptions
        editor.update(context: context)
        await editor.reload()
        let tool = ReaderKeyProvider.zai.rawValue
        var images: [[String: Any]] = []
        for (name, focus) in [("subs-manager-row-unconfirmed", nil), ("subs-manager-open-unconfirmed", tool)] as [(String, String?)] {
            var state = TEManagedSubscriptions(entry: app.scopeConsentEntry, editor: editor, focus: focus).snapshot()
            let tools = try XCTUnwrap(state["subscriptionTools"] as? [[String: Any]])
            let row = try XCTUnwrap(tools.first { $0["tool"] as? String == tool })
            let member = try XCTUnwrap(row["id"] as? String)
            XCTAssertEqual(row["reason"] as? String, "key_save_unconfirmed")
            XCTAssertEqual(row["keyUnconfirmed"] as? Bool, true)
            XCTAssertTrue((row["actions"] as? [String])?.contains("key") == true, "\(suffix): the row offers the removal")
            state.merge(["version": 1, "locale": SettingsLanguage.resolve(preferredLanguages: [locale]).rawValue,
                         "theme": dark ? "night" : "day", "appearance": dark ? "night" : "day",
                         "reduceMotion": true, "motion": "on", "contrast": false, "channel": "stable", "canUpdate": false,
                         "keySounds": false, "haptics": false, "selfTest": false, "appVersion": "1.0.0"]) { _, new in new }
            XCTAssertTrue(panel.show(state: state))
            let window = try XCTUnwrap(panel.window)
            let browser = try XCTUnwrap(flatten(try XCTUnwrap(window.contentView)).compactMap { $0 as? WKWebView }.first)
            let arguments: [String: Any] = ["member": member, "opened": focus != nil,
                "reason": ReaderKeyStatus.unconfirmedReason.value(language),
                "button": language == .english ? "Remove saved keys…" : "移除已存密钥…",
                "keyName": language == .english ? "API key" : "API 密钥"]
            func measure() async throws -> [String]? {
                try await browser.callAsyncJavaScript(managerRowMeasured, arguments: arguments, in: nil, contentWorld: .page) as? [String]
            }
            try await g1Wait("\(name)-\(suffix) drawn", seconds: 20) { (try? await measure()) != nil }
            _ = try await browser.takeSnapshot(configuration: WKSnapshotConfiguration())
            var image = try await capture.capture(window, scenario: "\(name)-\(suffix)", locale: locale, scale: 2)
            image["file"] = "\(name)-\(suffix).png"
            image["geometryErrors"] = try await measure() ?? ["The row disappeared before its capture"]
            images.append(image)
        }
        return images
    }

    /// What the app says after a paste while the earlier save is unconfirmed.
    private func refusedPaste() async throws -> SettingsText {
        let entry = ReaderKeyEntry(provider: .zai, backend: await unconfirmedSaveBackend())
        entry.setTyped("synthetic")
        await entry.save()
        return try XCTUnwrap(entry.message)
    }

    /// The window behind the sheet is not pictured: the capture takes the sheet's own window.
    private func keySheet(_ capture: HostedDesignCapture, _ alert: NSAlert, scenario: String, locale: String) async throws -> [String: Any] {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 640, height: 480),
                              styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApplication.shared.activate(ignoringOtherApps: true)
        alert.beginSheetModal(for: window) { _ in }
        defer {
            window.endSheet(alert.window)
            window.orderOut(nil)
        }
        try await g1Wait("the \(scenario) sheet") { window.attachedSheet === alert.window }
        return try await capture.capture(alert.window, scenario: scenario, locale: locale, scale: 1, activate: false)
    }
}

/// What is wrong with the drawn row: nil while it is not drawn, and an empty list when nothing is cut or overlaps.
private let managerRowMeasured = """
const row = [...document.querySelectorAll('[data-role=te-sub-manager] [data-sub-row]')].find(node => node.dataset.subRow === member);
if (!row || (row.dataset.expanded === 'true') !== opened || document.fonts.status !== 'loaded') return null;
const status = row.querySelector('.te-sub-status > span'), key = row.querySelector('.te-sub-row-action button');
if (status?.textContent.trim() !== reason || key?.textContent.trim() !== button) return null;
const line = opened ? [...(row.nextElementSibling?.querySelectorAll('dl > div') ?? [])]
  .find(node => node.querySelector('dt').textContent.trim() === keyName && node.querySelector('dd').textContent.trim() === reason) : null;
if (opened && !line) return null;
const problems = [];
const words = node => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect(); };
const whole = (name, node) => {
  const box = node.getBoundingClientRect(), text = words(node);
  if (!box.width || !box.height) problems.push(name + ' is not drawn');
  if (node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight ||
      text.left < box.left - 1 || text.right > box.right + 1 || text.top < box.top - 1 || text.bottom > box.bottom + 1) problems.push(name + ' is cut');
  if (box.left < 0 || box.top < 0 || box.right > innerWidth || box.bottom > innerHeight) problems.push(name + ' lies outside the glass');
};
const parts = [['the status', status], ['the button', key]];
if (line) parts.push(['the API key line name', line.querySelector('dt')], ['the API key line', line.querySelector('dd')]);
for (const [name, node] of parts) whole(name, node);
const boxes = [['the name', row.querySelector('.te-sub-name')], ...parts].map(([name, node]) => [name, node.getBoundingClientRect()]);
boxes.forEach(([a, x], index) => boxes.slice(index + 1).forEach(([b, y]) => {
  if (x.left < y.right && y.left < x.right && x.top < y.bottom && y.top < x.bottom) problems.push(a + ' overlaps ' + b);
}));
return problems;
"""
