// SPDX-License-Identifier: MIT
import AppKit
import Metal
import XCTest
import ModelPlanSettings
import ModelPlanShell
import ModelPlanCockpitWeb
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

    /// A General page in a window of its own, with the "open the Deck" shortcut cleared and its recorder running.
    private func recordingSection() async throws -> (SettingsEditor, TEGeneralSection, NSWindow) {
        let editor = try await editor()
        try await editor.commit(SettingsB21Edit.shortcut(.openCockpit, .unassigned))
        let section = TEGeneralSection(editor: editor, finish: .silver)
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 456, height: 400), styleMask: [.titled, .closable],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        section.page.frame = NSRect(x: 0, y: 0, width: 456, height: 400)
        try XCTUnwrap(window.contentView).addSubview(section.page)
        section.page.layoutSubtreeIfNeeded()
        let record = try XCTUnwrap(section.page.controls.compactMap { $0 as? NSButton }.first {
            ["打开完整面板", "Open the Deck"].contains($0.accessibilityLabel() ?? "")
        })
        _ = record.sendAction(record.action, to: record.target)
        XCTAssertEqual(section.recording, .openCockpit)
        return (editor, section, window)
    }

    private func chord(in window: NSWindow) throws -> NSEvent {
        XCTAssertGreaterThan(window.windowNumber, 0)
        return try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [.control, .option], timestamp: 0,
            windowNumber: window.windowNumber, context: nil, characters: "k", charactersIgnoringModifiers: "k",
            isARepeat: false, keyCode: 40))
    }

    func testShortcutRecordingTakesKeysOfItsOwnWindowOnly() async throws {
        let (editor, section, window) = try await recordingSection()
        defer { window.close() }
        let other = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 200, height: 100), styleMask: [.titled],
                             backing: .buffered, defer: false)
        other.isReleasedWhenClosed = false
        defer { other.close() }
        let elsewhere = try chord(in: other)
        XCTAssertTrue(section.capture(elsewhere) === elsewhere, "typing in another window is not swallowed")
        XCTAssertEqual(section.recording, .openCockpit)
        XCTAssertNil(section.capture(try chord(in: window)))
        try await waitUntil { editor.snapshot?.preferences.openShortcut.isUnassigned == false }
    }

    func testShortcutRecordingStopsWhenItsWindowResignsKeyOrCloses() async throws {
        for name in [NSWindow.didResignKeyNotification, NSWindow.willCloseNotification] {
            let (editor, section, window) = try await recordingSection()
            defer { window.close() }
            NotificationCenter.default.post(name: name, object: window)
            XCTAssertNil(section.recording, name.rawValue)
            let later = try chord(in: window)
            XCTAssertTrue(section.capture(later) === later, name.rawValue)
            try await Task.sleep(for: .milliseconds(100))
            XCTAssertEqual(editor.snapshot?.preferences.openShortcut.isUnassigned, true, name.rawValue)
        }
    }

    func testSettingsResizingFollowsTheSavedReduceMotionChoice() async throws {
        let editor = try await editor()
        var environment = editor.environment
        environment.reduceMotion = false
        editor.update(environment: environment)
        try await editor.store.update { $0.motion = .on }
        await editor.reload()
        XCTAssertTrue(SettingsFramePreview.reducesMotion(editor), "on, with the system setting off")
        try await editor.store.update { $0.motion = .system }
        await editor.reload()
        XCTAssertFalse(SettingsFramePreview.reducesMotion(editor))
    }

    func testAppearanceChangesAreSavedAtOnce() async throws {
        let editor = try await editor()
        let section = TEAppearanceSection(editor: editor, finish: .black)
        section.page.frame = NSRect(x: 0, y: 0, width: 456, height: 400)
        section.page.layoutSubtreeIfNeeded()
        let rockers = section.page.controls.compactMap { $0 as? NSSegmentedControl }
        XCTAssertEqual(rockers.count, 6, "appearance, contrast, motion, run lamp, haptics, self test; no key sound (#2608)")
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

    private func rockers(_ section: TESettingsSection) -> [NSSegmentedControl] {
        section.page.frame = NSRect(x: 0, y: 0, width: 456, height: 400)
        section.page.layoutSubtreeIfNeeded()
        return section.page.controls.compactMap { $0 as? NSSegmentedControl }
    }

    private func fire(_ control: NSSegmentedControl, _ segment: Int) {
        control.selectedSegment = segment
        _ = control.sendAction(control.action, to: control.target)
    }

    func testQuotaBarOffersLeftAndRightOnlyUntilTheWidgetHostCanFloat() async throws {
        let editor = try await editor()
        XCTAssertFalse(editor.context.capabilities.dockFloatingAvailable, "false until P2-35")
        let section = TEQuotaBarSection(editor: editor, finish: .silver)
        XCTAssertEqual(rockers(section)[2].segmentCount, 2)
        var context = editor.context
        context.capabilities.dockFloatingAvailable = true
        editor.update(context: context)
        XCTAssertEqual(rockers(section)[2].segmentCount, 3)
    }

    func testQuotaBarPositionFloatKeepsTheSavedEdgeAndHeight() async throws {
        let editor = try await editor()
        var context = editor.context
        context.capabilities.dockFloatingAvailable = true
        editor.update(context: context)
        try await editor.commit(SettingsB21Edit.dockPlacement(displayID: nil, edge: .left, alongFraction: 0.3))
        let section = TEQuotaBarSection(editor: editor, finish: .silver)
        let r = rockers(section) // show, size, position, full-screen, auto-collapse, reveal
        XCTAssertEqual(r.count, 6)
        fire(r[2], 2) // free float
        try await waitUntil { editor.snapshot?.preferences.dockFloating == true }
        XCTAssertEqual(editor.snapshot?.preferences.dockEdge, .left)
        XCTAssertEqual(editor.snapshot?.preferences.dockAlongFraction, 0.3)
        fire(r[2], 1) // right: docks on that edge at the same height
        try await waitUntil { editor.snapshot?.preferences.dockFloating == nil }
        XCTAssertEqual(editor.snapshot?.preferences.dockEdge, .right)
        XCTAssertEqual(editor.snapshot?.preferences.dockAlongFraction, 0.3)
    }

    func testQuotaBarFullscreenIsInvertedAndRevealKeepsAnOldValueUntilChanged() async throws {
        let editor = try await editor()
        try await editor.commit(SettingsB21Edit.autoHide(true)) // the reveal row is only enabled with auto-collapse on
        try await editor.commit(SettingsB21Edit.reveal(300))
        try await editor.commit(SettingsB21Edit.fullscreen(true))
        let section = TEQuotaBarSection(editor: editor, finish: .black)
        let r = rockers(section)
        XCTAssertEqual(r[5].selectedSegment, 1, "300 ms reads as After a pause")
        XCTAssertEqual(editor.snapshot?.preferences.revealMilliseconds, 300, "and is not rewritten")
        fire(r[3], 1) // Hide in full-screen apps: on
        try await waitUntil { editor.snapshot?.preferences.showOverFullscreen == false }
        fire(r[3], 0)
        try await waitUntil { editor.snapshot?.preferences.showOverFullscreen == true }
        fire(r[5], 0) // Instantly
        try await waitUntil { editor.snapshot?.preferences.revealMilliseconds == 100 }
    }

    func testModelsAndPrivacySwitchesAreSavedAtOnce() async throws {
        let editor = try await editor()
        let models = TEModelsSection(editor: editor, finish: .silver)
        fire(rockers(models)[0], 1)
        try await waitUntil { editor.snapshot?.preferences.showAllModels == true }
        let privacy = TEPrivacySection(editor: editor, finish: .silver, measureCache: { 1_048_576 })
        fire(rockers(privacy)[0], 0)
        try await waitUntil { editor.snapshot?.preferences.showProjectNames == false }
    }

    func testCacheSizeIsEmptyUntilMeasuredAndStaysEmptyWhenUnreadable() async throws {
        let editor = try await editor()
        let unreadable = TEPrivacySection(editor: editor, finish: .silver, measureCache: { nil })
        let found = TEPrivacySection(editor: editor, finish: .silver, measureCache: { 2_000_000 })
        func sizeText(_ section: TESettingsSection) -> TEWindowValueText? {
            section.page.subviews.compactMap { $0 as? TEWindowValueText }.last
        }
        XCTAssertEqual(sizeText(found)?.text, "", "not 0 while unknown")
        try await waitUntil { sizeText(found)?.text.isEmpty == false }
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertEqual(sizeText(unreadable)?.text, "")
    }

    private func shown(_ section: TESettingsSection) -> [String] {
        section.page.frame = NSRect(x: 0, y: 0, width: 456, height: 400)
        section.page.layoutSubtreeIfNeeded()
        return section.page.subviews.compactMap { ($0 as? NSTextField)?.stringValue }
    }

    private func speak(_ editor: SettingsEditor, _ language: SettingsLanguage) async throws {
        try await editor.store.update { p in
            p.language = language
            p.followsSystemLanguage = false
        }
        await editor.reload()
    }

    func testTheLoginRowKeepsTheKeyThatLeadsToTheFix() async throws {
        let editor = try await editor()
        for (language, words) in [(SettingsLanguage.chinese, ["打开系统设置", "需要在 系统设置 › 登录项 里允许", "先把 ModelPlan 放进“应用程序”文件夹"]),
                                  (.english, ["Open System Settings", "Allow it in System Settings › Login Items", "Move ModelPlan to the Applications folder first"])] {
            try await speak(editor, language)
            for (state, outside, failure) in [(LoginServiceState.requiresApproval, false, nil as String?), (.unavailable, false, nil),
                                              (.unavailable, true, nil), (.notRegistered, false, "No permission.")] {
                var context = editor.context
                context.capabilities.login = state
                context.capabilities.loginNotInApplications = outside
                context.capabilities.loginFailureReason = failure
                editor.update(context: context)
                var opened: [SettingsSystemPane] = []
                let section = TEGeneralSection(editor: editor, finish: .silver) { opened.append($0) }
                let notes = shown(section)
                let key = section.page.controls.compactMap { $0 as? NSButton }.first { $0.accessibilityLabel() == words[0] }
                let rocker = try XCTUnwrap(section.page.controls.compactMap { $0 as? NSSegmentedControl }.first)
                XCTAssertEqual(rocker.isEnabled, state != .unavailable, "\(state)")
                if outside {
                    XCTAssertNil(key)
                    XCTAssertTrue(notes.contains(words[2]), "\(notes)")
                    continue
                }
                let open = try XCTUnwrap(key, "\(state)")
                XCTAssertTrue(open.isEnabled, "\(state)")
                open.performClick(nil)
                XCTAssertEqual(opened, [.loginItems])
                if let failure { XCTAssertTrue(notes.contains { $0.hasSuffix(failure) }, "\(notes)") }
                else { XCTAssertTrue(notes.contains(words[1]), "\(notes)") }
            }
        }
    }

    func testAShortcutTheSystemDidNotTakeDoesNotPromiseToOpenFromOtherApps() async throws {
        let editor = try await editor()
        let chord = ShortcutChord("M", modifiers: [.control, .option])
        try await editor.commit(SettingsB21Edit.shortcut(.openCockpit, chord))
        for (language, opens, taken, refused) in [
            (SettingsLanguage.chinese, "在任何应用里按下都能打开", "这个快捷键被别的应用占用了", "系统没有接受这个快捷键，换一个试试"),
            (.english, "Opens from any app", "Another app already uses this shortcut", "macOS did not accept this shortcut; try another one")] {
            try await speak(editor, language)
            for (registration, note) in [(ShortcutRegistration.registered, opens), (.notRequested, opens), (.conflict, taken),
                                         (.denied, refused), (.unavailable, refused)] {
                var context = editor.context
                context.shortcutObservations = [.init(action: .openCockpit, chord: chord, registration: registration)]
                editor.update(context: context)
                let notes = shown(TEGeneralSection(editor: editor, finish: .silver))
                XCTAssertTrue(notes.contains(note), "\(registration): \(notes)")
                XCTAssertEqual(notes.contains(opens), note == opens, "\(registration)")
            }
        }
    }

    func testPageWordsAreTrueForWhatTheyDescribe() async throws {
        let editor = try await editor()
        try await editor.commit(SettingsB21Edit.autoHide(true))
        try await editor.commit(SettingsB21Edit.reveal(300))
        for (language, projects, contrast) in [
            (SettingsLanguage.chinese, "去向页和通知里写项目文件夹名", "增强：屏内灰字更亮，机身刻字更清楚"),
            (.english, "The Projects page and notifications", "Increased: brighter grey text on the screen, clearer engraving")] {
            try await speak(editor, language)
            let bar = shown(TEQuotaBarSection(editor: editor, finish: .silver))
            XCTAssertFalse(bar.contains { $0.contains("0.15") }, "300 ms is saved: \(bar)")
            let privacy = shown(TEPrivacySection(editor: editor, finish: .silver))
            XCTAssertTrue(privacy.contains { $0.hasPrefix(projects) }, "\(privacy)")
            XCTAssertTrue(shown(TEAppearanceSection(editor: editor, finish: .black)).contains(contrast))
        }
    }

    private final class CacheFolder: @unchecked Sendable { var bytes: Int64 = 12_000_000 }

    private func size(_ section: TESettingsSection?) -> String? {
        section?.page.subviews.compactMap { $0 as? TEWindowValueText }.last?.text.replacingOccurrences(of: "\u{a0}", with: " ")
    }

    func testTheCacheSizeFollowsACancelledAndAConfirmedClearAndTheWindowComingBack() async throws {
        let editor = try await editor()
        var context = editor.context
        context.capabilities.appCacheClearAvailable = true
        editor.update(context: context)
        let folder = CacheFolder()
        var confirms = false
        editor.onHostRequest = { _ in if confirms { folder.bytes = 0 } }
        let presence = PulseDockPresence(currentPolicy: { .accessory }, setPolicy: { _ in }, activate: {})
        let preview = try SettingsFramePreview(editor: editor, presence: presence, measureCache: { folder.bytes })
        defer { preview.hide() }
        preview.show()
        preview.select("section-privacy")
        try await waitUntil { self.size(preview.section)?.isEmpty == false }
        XCTAssertEqual(size(preview.section), "12 MB")
        let clear = try XCTUnwrap(preview.section?.page.controls.compactMap { $0 as? NSButton }.first {
            ["清除应用缓存", "Clear the app cache"].contains($0.accessibilityLabel() ?? "")
        })
        _ = clear.sendAction(clear.action, to: clear.target) // cancelled
        XCTAssertEqual(size(preview.section), "12 MB", "the figure stays while nothing was cleared")
        confirms = true
        _ = clear.sendAction(clear.action, to: clear.target)
        try await waitUntil { self.size(preview.section) != "12 MB" }
        XCTAssertEqual(size(preview.section), "0 KB", "an empty cache is written with a digit and a unit")
        preview.hide()
        folder.bytes = 3_000_000
        preview.show()
        try await waitUntil { self.size(preview.section) != "0 KB" }
        XCTAssertEqual(size(preview.section), "3 MB")
    }

    /// The login states the design review asks to see, each on an editor of its own.
    private func loginPages(_ finish: TEWindowFrame.Finish, _ language: SettingsLanguage) async throws -> [(String, TESettingsSection)] {
        var pages: [(String, TESettingsSection)] = []
        for (name, state, outside) in [("approval", LoginServiceState.requiresApproval, false), ("unavailable", .unavailable, false),
                                       ("outside-apps", .unavailable, true)] {
            let editor = try await editor()
            try await speak(editor, language)
            var context = editor.context
            context.capabilities.login = state
            context.capabilities.loginNotInApplications = outside
            context.capabilities.updateServiceAvailable = true
            editor.update(context: context)
            pages.append(("general-login-" + name, TEGeneralSection(editor: editor, finish: finish)))
        }
        return pages
    }

    func testCaptureGeneralWhenRequested() async throws {
        guard let destination = ProcessInfo.processInfo.environment["TEGENERAL_OUTPUT"] else {
            throw XCTSkip("Set TEGENERAL_OUTPUT to capture the General page")
        }
        let originalFont = TEWindowFrame.latinFont
        defer { TEWindowFrame.latinFont = originalFont }
        SettingsFramePreview.configureTypography()
        XCTAssertTrue(try XCTUnwrap(TEWindowFrame.latinFont(12, .medium).familyName).hasPrefix("DM Sans"))
        let device = try XCTUnwrap(MTLCreateSystemDefaultDevice())
        let out = URL(fileURLWithPath: destination, isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        let url = try XCTUnwrap(TEWindowLayoutResource.url)
        let surface = try XCTUnwrap(TELayout.decode(Data(contentsOf: url)).surfaces.first { $0.id == "settings" })
        let panes = ["general": "general", "appearance": "appearance", "widget": "dock", "notify": "notifications",
                     "subs": "subscriptions", "models": "models", "privacy": "privacy", "diag": "diagnostics", "about": "about"]
        let app = NSApplication.shared
        let appearance = app.appearance
        defer { app.appearance = appearance }
        for (finish, english) in TEWindowFrame.Finish.allCases.flatMap({ [($0, false), ($0, true)] }) {
            app.appearance = NSAppearance(named: finish == .black ? .darkAqua : .aqua)
            let editor = try await editor()
            let language: SettingsLanguage = english ? .english : .chinese
            try await editor.store.update { p in
                p.language = language
                p.followsSystemLanguage = true
                p.openShortcut = ShortcutChord("M", modifiers: [.control, .option])
                p.autoHide = true
                p.updateChannel = .beta
            }
            var context = editor.context
            context.capabilities.updateServiceAvailable = true
            context.capabilities.appCacheClearAvailable = true
            editor.update(context: context)
            await editor.reload()
            var titles = [String: String]()
            for (key, id) in panes {
                titles["section-" + key] = SettingsStructure.te.panes.first { $0.id == id }?.title.value(language)
            }
            let frame = try TEWindowFrame(surface: surface, finish: finish, device: device, navigationTitles: titles)
            let window = frame.makeWindow(title: english ? "General" : "通用")
            defer { window.close() }
            let pages: [(String, TESettingsSection)] = [("general", TEGeneralSection(editor: editor, finish: finish)),
                                                         ("appearance", TEAppearanceSection(editor: editor, finish: finish)),
                                                         ("quotabar", TEQuotaBarSection(editor: editor, finish: finish)),
                                                         ("models", TEModelsSection(editor: editor, finish: finish)),
                                                         ("privacy", TEPrivacySection(editor: editor, finish: finish, measureCache: { 12_400_000 }))]
            let logins = try await loginPages(finish, language)
            for (name, section) in pages + logins {
                let selected = "section-" + (name == "quotabar" ? "widget" : name.hasPrefix("general") ? "general" : name)
                frame.selectSection(selected)
                frame.setTitle(try XCTUnwrap(titles[selected]), in: window)
                frame.layoutSubtreeIfNeeded()
                if name == "privacy" {
                    try await waitUntil {
                        section.page.subviews.compactMap { $0 as? TEWindowValueText }.last?.text.isEmpty == false
                    }
                }
                for view in frame.bodyView.subviews { view.removeFromSuperview() }
                section.page.frame = frame.bodyView.bounds
                section.page.autoresizingMask = [.width, .height]
                frame.bodyView.addSubview(section.page)
                section.page.layoutSubtreeIfNeeded()
                frame.setBodyHeight(section.page.contentHeight, reduceMotion: true)
                frame.layoutSubtreeIfNeeded()
                section.page.layoutSubtreeIfNeeded()
                XCTAssertEqual(frame.bodyView.frame.minX + 8, 184, "the content column starts at 184")
                window.displayIfNeeded()
                let chrome = try XCTUnwrap(window.contentView?.superview)
                let bounds = chrome.bounds
                if name == "general" {
                    XCTAssertEqual(bounds.height, 475, accuracy: 0.5)
                }
                func capture(_ stem: String) throws {
                    let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(bounds.width * 2),
                        pixelsHigh: Int(bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
                    bitmap.size = bounds.size
                    chrome.cacheDisplay(in: bounds, to: bitmap)
                    try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: out.appendingPathComponent(stem + (english ? "-en-" : "-") + finish.rawValue + ".png"))
                }
                try capture(name)
                if name == "general", !english {
                    let popup = try XCTUnwrap(section.page.controls.compactMap { $0 as? NSPopUpButton }.first)
                    let rocker = try XCTUnwrap(section.page.controls.compactMap { $0 as? NSSegmentedControl }.first)
                    let key = try XCTUnwrap(section.page.controls.compactMap { $0 as? NSButton }.first { !($0 is NSPopUpButton) })
                    for (label, control) in [("language", popup as NSControl), ("rocker", rocker as NSControl), ("key", key as NSControl)] {
                        control.cell?.isHighlighted = true
                        control.needsDisplay = true
                        try capture("pressed-" + label)
                        control.cell?.isHighlighted = false
                        if control === rocker {
                            // A highlight alone does not change the selected detent.
                            let original = rocker.selectedSegment
                            rocker.selectedSegment = 1 - original
                            try capture("other-detent")
                            rocker.selectedSegment = original
                        }
                        XCTAssertTrue(window.makeFirstResponder(control))
                        try capture("focus-" + label)
                        window.makeFirstResponder(nil)
                    }
                    popup.isEnabled = false
                    (rocker.superview as? TEWindowRocker)?.isEnabled = false
                    key.isEnabled = false
                    try capture("disabled")
                }
            }
        }
    }
}
