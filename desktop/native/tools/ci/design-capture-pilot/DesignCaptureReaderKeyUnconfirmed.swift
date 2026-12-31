// SPDX-License-Identifier: MIT
// A pasted GLM key whose save was not confirmed (#4292): the row's key sheet, the dialog after a refused paste, the
// Settings row and its key entry, and the Deck. Silver and black, en-US and zh-CN. The sheet, the dialog and every
// sentence are the app's own, and its real backend holds two synthetic keys in memory; no Keychain is reached. Staged by
// the Design-captures registry into the integration target.
import AppKit
import ModelPlanEngineStore
import ModelPlanSettings
import ModelPlanWire
import XCTest
@testable import ModelPlanAppIntegration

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
