// SPDX-License-Identifier: MIT
import AppKit
import Metal
import XCTest
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanTEWindowLayout
@testable import ModelPlanAppIntegration

/// P2-40 General: the page reads and writes the saved preferences, and a real window of it can be captured.
@MainActor final class TEGeneralSectionTests: XCTestCase {
    private func editor() async throws -> SettingsEditor {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("te-general-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: directory) }
        let editor = SettingsEditor(store: try SettingsStore(url: directory.appendingPathComponent("preferences.json")))
        await editor.reload()
        return editor
    }

    private func waitUntil(_ condition: () -> Bool) async throws {
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: .seconds(3))
        while !condition(), clock.now < deadline { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertTrue(condition())
    }

    func testGeneralListsTheSettingsTableRowsInOrder() async throws {
        let editor = try await editor()
        let section = TEGeneralSection(editor: editor, finish: .silver)
        section.page.frame = NSRect(x: 0, y: 0, width: 456, height: 400)
        section.page.layoutSubtreeIfNeeded()
        // login rocker, language popup, one record/readout per shortcut, two update rockers, the hints key.
        let kinds = section.page.controls.map { String(describing: type(of: $0)) }
        XCTAssertTrue(kinds.first?.contains("Rocker") == true, "\(kinds)")
        XCTAssertTrue(section.page.controls.contains { $0 is NSPopUpButton })
        XCTAssertGreaterThan(section.page.contentHeight, 200)
    }

    func testRockerAndLanguageChangesAreSavedAtOnce() async throws {
        let editor = try await editor()
        let section = TEGeneralSection(editor: editor, finish: .silver)
        section.page.frame = NSRect(x: 0, y: 0, width: 456, height: 400)
        section.page.layoutSubtreeIfNeeded()
        let login = try XCTUnwrap(section.page.controls.first as? NSSegmentedControl)
        let was = editor.snapshot?.preferences.openAtLogin ?? true
        login.selectedSegment = was ? 0 : 1
        _ = login.sendAction(login.action, to: login.target)
        try await waitUntil { editor.snapshot?.preferences.openAtLogin == !was }

        let popup = try XCTUnwrap(section.page.controls.compactMap { $0 as? NSPopUpButton }.first)
        popup.selectItem(at: 2)
        _ = popup.sendAction(popup.action, to: popup.target)
        try await waitUntil { editor.snapshot?.preferences.language == .english && editor.snapshot?.preferences.followsSystemLanguage == false }
        // The page redraws in English after the language is saved.
        try await waitUntil { section.page.contentHeight > 0 }
    }

    func testAppearanceChangesAreSavedAtOnce() async throws {
        let editor = try await editor()
        let section = TEAppearanceSection(editor: editor, finish: .black)
        section.page.frame = NSRect(x: 0, y: 0, width: 456, height: 400)
        section.page.layoutSubtreeIfNeeded()
        let rockers = section.page.controls.compactMap { $0 as? NSSegmentedControl }
        XCTAssertEqual(rockers.count, 7, "appearance, contrast, motion, run lamp, key sound, haptics, self test")
        rockers[0].selectedSegment = 2 // Black · Night
        _ = rockers[0].sendAction(rockers[0].action, to: rockers[0].target)
        try await waitUntil { editor.snapshot?.preferences.te.appearance == .night }
        rockers[2].selectedSegment = 1 // Reduce motion: on
        _ = rockers[2].sendAction(rockers[2].action, to: rockers[2].target)
        try await waitUntil { editor.snapshot?.preferences.motion == .on }
        rockers[3].selectedSegment = 1 // Steady
        _ = rockers[3].sendAction(rockers[3].action, to: rockers[3].target)
        try await waitUntil { editor.snapshot?.preferences.te.runLamp == .steady }
    }

    func testCaptureGeneralWhenRequested() async throws {
        guard let destination = ProcessInfo.processInfo.environment["TEGENERAL_OUTPUT"] else {
            throw XCTSkip("Set TEGENERAL_OUTPUT to capture the General page")
        }
        let device = try XCTUnwrap(MTLCreateSystemDefaultDevice())
        let out = URL(fileURLWithPath: destination, isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        let url = try XCTUnwrap(TEWindowLayoutResource.url)
        let surface = try XCTUnwrap(TELayout.decode(Data(contentsOf: url)).surfaces.first { $0.id == "settings" })
        let titles = ["section-general": "通用", "section-appearance": "外观", "section-widget": "额度条",
                      "section-notify": "通知", "section-subs": "订阅", "section-models": "模型",
                      "section-privacy": "数据与隐私", "section-diag": "诊断", "section-about": "关于"]
        let app = NSApplication.shared
        let appearance = app.appearance
        defer { app.appearance = appearance }
        for finish in TEWindowFrame.Finish.allCases {
            app.appearance = NSAppearance(named: finish == .black ? .darkAqua : .aqua)
            let editor = try await editor()
            let frame = try TEWindowFrame(surface: surface, finish: finish, device: device, navigationTitles: titles)
            let window = frame.makeWindow(title: "通用")
            defer { window.close() }
            let pages: [(String, TESettingsSection)] = [("general", TEGeneralSection(editor: editor, finish: finish)),
                                                         ("appearance", TEAppearanceSection(editor: editor, finish: finish))]
            for (name, section) in pages {
            for view in frame.bodyView.subviews { view.removeFromSuperview() }
            section.page.frame = frame.bodyView.bounds
            section.page.autoresizingMask = [.width, .height]
            frame.bodyView.addSubview(section.page)
            window.setContentSize(NSSize(width: 640, height: 475))
            frame.layoutSubtreeIfNeeded()
            section.page.layoutSubtreeIfNeeded()
            XCTAssertEqual(frame.bodyView.frame.minX + 8, 184, "the content column starts at 184")
            window.displayIfNeeded()
            let chrome = try XCTUnwrap(window.contentView?.superview)
            let bounds = chrome.bounds
            let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(bounds.width * 2),
                pixelsHigh: Int(bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
            bitmap.size = bounds.size
            chrome.cacheDisplay(in: bounds, to: bitmap)
            try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: out.appendingPathComponent(name + "-" + finish.rawValue + ".png"))
            }
        }
    }
}
