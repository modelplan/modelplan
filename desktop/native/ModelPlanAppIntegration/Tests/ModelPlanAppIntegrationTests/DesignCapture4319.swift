// SPDX-License-Identifier: MIT
// Issue #4078: the Subscriptions page after adding a removed subscription again is refused. The press is the one the
// row's button makes and the sheet's "Allow Reading" is pressed; nothing on the page is opened or revealed from here.
// The window keeps the size the app gives it. Silver and black, en and zh-CN, 2x. It always runs, as the check that the
// answer and "Local sign-in" are in sight and whole; the design-captures workflow sets the output directory and keeps
// the pictures.
import AppKit
import XCTest
import ModelPlanEngineClient
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanWire
@testable import ModelPlanAppIntegration

@MainActor final class DesignCapture4319: XCTestCase {
    func testHostedDesignCapture4319RefusedReAdd() async throws {
        let kept = ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"]
        let out = URL(fileURLWithPath: kept ?? NSTemporaryDirectory() + "readd-pictures-" + UUID().uuidString, isDirectory: true)
        if kept == nil { addTeardownBlock { try? FileManager.default.removeItem(at: out) } }
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        let application = NSApplication.shared, appearance = application.appearance
        defer { application.appearance = appearance }
        for finish in TEWindowFrame.Finish.allCases {
            application.appearance = NSAppearance(named: finish == .black ? .darkAqua : .aqua)
            for language in [SettingsLanguage.english, .chinese] {
                try await picture(finish, language, out)
            }
        }
    }

    private func picture(_ finish: TEWindowFrame.Finish, _ language: SettingsLanguage, _ out: URL) async throws {
        let english = language == .english
        let file = "readd-refused-\(finish.rawValue)-\(english ? "en" : "zh").png"
        let id = "0000000000000011"
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("readd-capture-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let refused = try EngineClientError.rpc(code: -32021, context: WireErrorContext(sessionId: "synthetic"))
        let (manager, entry, client) = try await TEManagedSubscriptionsTests.manager(.denied, error: refused,
                                                                                     language: language, directory: root)
        defer { client.finishInspection() }
        _ = try await manager.editor.store.update {
            $0.followsSystemLanguage = false
            $0.te.appearance = finish == .black ? .night : .day
        }
        await manager.editor.reload()
        try await manager.editor.commit(TESurfaceEdit.removedSubscription("codex", true))
        manager.announce = { _, _ in }
        let page = try SubscriptionPage(manager, entry: entry)
        defer { page.close() }
        XCTAssertNil(page.find("subscriptions.row." + id), "\(file): the list with the removed row starts closed")

        manager.perform(tool: id, action: "allow", window: page.window)
        let sheet = try XCTUnwrap(page.window.attachedSheet, "\(file): the permission sheet")
        page.window.endSheet(sheet, returnCode: .alertFirstButtonReturn)
        try await page.wait { page.find("subscriptions.notice." + id) != nil }

        let window = page.window
        let frame = try XCTUnwrap(window.contentView as? TEWindowFrame, "\(file): the new window")
        // The window follows the taller list; give that change time to end.
        try await Task.sleep(for: .milliseconds(600))
        frame.layoutSubtreeIfNeeded()
        window.displayIfNeeded()
        let chrome = try XCTUnwrap(frame.superview, file)
        let bounds = chrome.bounds
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(bounds.width * 2),
            pixelsHigh: Int(bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.size = bounds.size
        chrome.cacheDisplay(in: bounds, to: bitmap)
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: out.appendingPathComponent(file))

        // Written first, so a failed check still leaves its picture.
        let notice = try XCTUnwrap(page.find("subscriptions.notice." + id) as? NSTextField, file)
        XCTAssertEqual(notice.stringValue, english ? "Reading was not allowed. Try again." : "没有允许读取，请再试一次", file)
        let allow = try XCTUnwrap(page.find("subscriptions.allow." + id) as? NSButton, "\(file): the way to try again")
        XCTAssertTrue(allow.isEnabled, file)
        let clip = try XCTUnwrap(frame.bodyView.superview as? NSClipView, file)
        for view in [notice, allow] as [NSView] {
            XCTAssertTrue(clip.bounds.insetBy(dx: -1, dy: -1).contains(clip.convert(view.bounds, from: view)),
                          "\(file): in sight")
        }
        let needed = try XCTUnwrap(notice.cell).cellSize(forBounds: NSRect(x: 0, y: 0, width: notice.bounds.width, height: 10_000))
        XCTAssertLessThanOrEqual(needed.height, notice.bounds.height + 1, "\(file): cut off: \(notice.stringValue)")
    }
}
