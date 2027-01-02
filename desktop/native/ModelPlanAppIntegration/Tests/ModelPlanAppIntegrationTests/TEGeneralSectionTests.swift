// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanCore
import ModelPlanEngineStore
@testable import ModelPlanSettings
import ModelPlanShell
import ModelPlanCockpitWeb
import ModelPlanTEShell
import ModelPlanTEWindowLayout
import ModelPlanWire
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
        // login switch, language popup, one record/readout per shortcut, two update rockers, the hints key.
        let kinds = section.page.controls.map { String(describing: type(of: $0)) }
        XCTAssertTrue(["Open at login", "开机时启动"].contains(section.page.controls.first?.accessibilityLabel() ?? ""), "\(kinds)")
        XCTAssertTrue(section.page.controls.contains { $0 is NSPopUpButton })
        XCTAssertGreaterThan(section.page.contentHeight, 200)
    }

    /// #3151: the former window's "First run…" button and hidden-icon notice.
    func testGeneralKeepsFirstRunAndTheHiddenIconNotice() async throws {
        let editor = try await editor()
        try await editor.commit(SettingsB21Edit.language(.english))
        var intents = [SettingsHostIntent]()
        editor.onHostRequest = { intents.append($0.intent) }
        var context = editor.context
        context.capabilities.firstRunPreviewAvailable = true
        context.statusItemNotice = SettingsText("The menu bar icon may be hidden.", "菜单栏图标可能被挡住。")
        editor.update(context: context)
        let section = TEGeneralSection(editor: editor, finish: .silver)
        section.page.frame = NSRect(x: 0, y: 0, width: 456, height: 400)
        section.page.layoutSubtreeIfNeeded()
        func button(_ label: String) -> NSButton? {
            section.page.controls.compactMap { $0 as? NSButton }.first { $0.accessibilityLabel() == label }
        }
        let firstRun = try XCTUnwrap(button("First run…"))
        XCTAssertEqual(firstRun.title, "Open…", "the row already says First run")
        XCTAssertTrue(firstRun.isEnabled)
        _ = firstRun.sendAction(firstRun.action, to: firstRun.target)
        XCTAssertEqual(intents, [.previewFirstRun])
        let dismiss = try XCTUnwrap(button("Dismiss"))
        _ = dismiss.sendAction(dismiss.action, to: dismiss.target)
        XCTAssertTrue(editor.statusItemNoticeDismissed)
        XCTAssertNil(button("Dismiss"), "the notice leaves the page")
    }

    /// #3151: after an export the About row offers the file, as the former window did (#2997).
    func testAboutComparesOnlyReadablePATHVersions() {
        let cases: [(String?, Bool)] = [
            ("modelplan 0.5.99\n", true), ("modelplan v0.5.100", false),
            ("modelplan 0.5.100-rc.1", true), ("modelplan 0.5.100+build", false),
            ("modelplan 0.5.101", false), ("modelplan 0.6.0", false),
            (nil, false), ("modelplan unknown", false), ("modelplan 0.5.9 error", false),
            ("other 0.5.9", false), ("modelplan 0.5.9\nerror", false)
        ]
        for (output, expected) in cases {
            XCTAssertEqual(TEAboutSection.olderOnPath(output, bundled: "0.5.100"), expected)
        }
        XCTAssertFalse(TEAboutSection.olderOnPath("modelplan 0.5.9", bundled: "unknown"))
    }

    private func readyAboutEditor() async throws -> SettingsEditor {
        let editor = try await editor()
        try await editor.commit(SettingsB21Edit.language(.english))
        var context = editor.context
        context.about.cliState = .ready
        context.about.cliVersion = "0.5.100"
        context.about.cliExecutablePath = "/Applications/ModelPlan.app/Contents/Helpers/modelplan"
        editor.update(context: context)
        return editor
    }

    private actor Versions {
        var answers: [String]
        init(_ answers: [String]) { self.answers = answers }
        func next() -> [ProcessCLITransport.InstalledCLI] {
            guard !answers.isEmpty else { return [] }
            return [.init(output: "modelplan " + answers.removeFirst())]
        }
    }

    func testAboutShowsSelectableUpgradeOnTheExistingCLIRow() async throws {
        let editor = try await readyAboutEditor()
        let versions = Versions(["0.5.99", "0.5.100", "0.5.99", "0.5.100"])
        let section = TEAboutSection(editor: editor, finish: .silver, readPath: { await versions.next() })
        func values() -> [TEWindowValueText] { section.page.subviews.compactMap { $0 as? TEWindowValueText } }
        try await waitUntil { values().last?.text == "modelplan update" }
        let status = try XCTUnwrap(values().first { $0.text == "0.5.100 · OK" })
        XCTAssertFalse(try XCTUnwrap(status.subviews.first as? NSTextField).isSelectable)
        let field = try XCTUnwrap(values().last?.subviews.first as? NSTextField)
        XCTAssertTrue(field.isSelectable)
        XCTAssertFalse(field.isEditable)
        section.page.setFrameSize(NSSize(width: 520, height: 1000))
        section.page.layoutSubtreeIfNeeded()
        let labels = section.page.subviews.compactMap { $0 as? NSTextField }
        let notice = try XCTUnwrap(labels.first { $0.stringValue == "Terminal 0.5.99 is older than the app's 0.5.100 ·" })
        let path = try XCTUnwrap(labels.first { $0.stringValue.hasSuffix("/Helpers/modelplan") })
        XCTAssertFalse(notice.isSelectable)
        XCTAssertGreaterThanOrEqual(notice.frame.minY, path.frame.maxY)
        try await editor.commit(SettingsB21Edit.language(.chinese))
        section.page.layoutSubtreeIfNeeded()
        XCTAssertTrue(section.page.subviews.compactMap { $0 as? NSTextField }.contains {
            $0.stringValue == "终端里的 0.5.99 比应用自带的 0.5.100 旧 ·"
        })
        try await editor.commit(SettingsB21Edit.language(.english))
        var context = editor.context
        context.about.cliVersion = "0.5.99"
        editor.update(context: context)
        XCTAssertEqual(values().last?.text, "0.5.99 · OK")
        context.about.cliVersion = "0.5.100"
        editor.update(context: context)
        XCTAssertEqual(values().last?.text, "modelplan update")
        section.shown()
        try await waitUntil { values().last?.text == "0.5.100 · OK" }
        section.shown()
        try await waitUntil { values().last?.text == "modelplan update" }
        NotificationCenter.default.post(name: NSApplication.didBecomeActiveNotification, object: nil)
        try await waitUntil { values().last?.text == "0.5.100 · OK" }
    }

    func testAboutProbesOlderCLIWithIsolatedCache() async throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: home, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: home) }
        let executable = home.appendingPathComponent("modelplan")
        // Simulate the older Go CLI's store.Open before it prints the version.
        let script = """
        #!/bin/sh
        [ "$1" = version ] && [ -n "$MODELPLAN_CACHE" ] || exit 1
        [ -z "$HOME" ] && [ -z "$MODELPLAN_PROFILE_ROOT" ] || exit 1
        mkdir -p "$MODELPLAN_CACHE/objects" || exit 1
        echo modelplan 0.5.99
        """
        try script.write(to: executable, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: executable.path)
        let result = await ProcessCLITransport.installedCLIs(path: home.path, home: home, installFolders: [])
        XCTAssertEqual(result.map(\.output), ["modelplan 0.5.99\n"])
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: home.path), ["modelplan"])
    }

    func testAboutFinderSearchAndMissingCLI() async throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let bin = home.appendingPathComponent(".local/bin")
        try FileManager.default.createDirectory(at: bin, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: home) }
        let editor = try await readyAboutEditor()
        let section = TEAboutSection(editor: editor, finish: .silver, readPath: {
            await ProcessCLITransport.installedCLIs(path: "/usr/bin:/bin:/usr/sbin:/sbin", home: home, installFolders: [])
        })
        func status() -> String? { section.page.subviews.compactMap { $0 as? TEWindowValueText }.last?.text }
        let executable = bin.appendingPathComponent("modelplan")
        try "#!/bin/sh\necho modelplan 0.5.99\n".write(to: executable, atomically: true, encoding: .utf8)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: executable.path)
        section.shown()
        try await waitUntil { status() == "~/.local/bin/modelplan update" }
        let other = home.appendingPathComponent("brew/bin")
        try FileManager.default.createDirectory(at: other, withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: executable, to: other.appendingPathComponent("modelplan"))
        let copies = await ProcessCLITransport.installedCLIs(path: other.path, home: home, installFolders: [])
        XCTAssertEqual(copies.compactMap(\.folder), [other.path, "~/.local/bin"])
        let multiple = TEAboutSection(editor: editor, finish: .silver, readPath: { copies })
        try await waitUntil {
            multiple.page.subviews.compactMap { $0 as? TEWindowValueText }.last?.text == other.path + "/modelplan update"
        }
        multiple.page.setFrameSize(NSSize(width: 520, height: 1000))
        multiple.page.layoutSubtreeIfNeeded()
        XCTAssertTrue(multiple.page.subviews.compactMap { $0 as? NSTextField }.contains {
            $0.stringValue == other.path + " 0.5.99 is older than the app's 0.5.100 ·"
        })
        try FileManager.default.removeItem(at: other)
        try FileManager.default.removeItem(at: executable)
        section.shown()
        try await waitUntil { status() == "0.5.100 · OK" }
    }

    func testAboutFindsOlderInstallAfterCurrentLocalCopy() async throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let local = home.appendingPathComponent(".local/bin")
        let other = home.appendingPathComponent("Brew Tools/bin")
        defer { try? FileManager.default.removeItem(at: home) }
        func install(_ version: String, in directory: URL) throws {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            let executable = directory.appendingPathComponent("modelplan")
            try "#!/bin/sh\necho modelplan \(version)\n".write(to: executable, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: executable.path)
        }
        try install("0.5.100", in: local)
        try install("0.5.99", in: other)
        let editor = try await readyAboutEditor()
        let section = TEAboutSection(editor: editor, finish: .silver, readPath: {
            await ProcessCLITransport.installedCLIs(path: "/usr/bin:/bin", home: home, installFolders: [other.path])
        })
        let page = section.page
        page.setFrameSize(NSSize(width: 456, height: 1000))
        func values() -> [TEWindowValueText] { page.subviews.compactMap { $0 as? TEWindowValueText } }
        let command = other.path.replacingOccurrences(of: " ", with: "\\ ") + "/modelplan update"
        try await waitUntil { values().last?.text == command }
        page.layoutSubtreeIfNeeded()
        let label = try XCTUnwrap(page.subviews.compactMap { $0 as? NSTextField }.first {
            $0.stringValue == other.path + " 0.5.99 is older than the app's 0.5.100 ·"
        })
        let view = try XCTUnwrap(values().last)
        let field = try XCTUnwrap(view.subviews.first as? NSTextField)
        XCTAssertTrue(field.isSelectable)
        XCTAssertFalse(label.isSelectable)
        XCTAssertGreaterThanOrEqual(view.frame.minY, label.frame.maxY)
        XCTAssertLessThanOrEqual(view.frame.maxX, page.bounds.maxX)
        try install("0.5.100", in: other)
        section.shown()
        try await waitUntil { values().last?.text == "0.5.100 · OK" }
        page.layoutSubtreeIfNeeded()
        XCTAssertFalse(page.subviews.compactMap { $0 as? NSTextField }.contains { $0.stringValue.contains(other.path) })
    }

    func testAboutOffersToShowTheExportedDiagnostics() async throws {
        let editor = try await editor()
        try await editor.commit(SettingsB21Edit.language(.english))
        var intents = [SettingsHostIntent]()
        editor.onHostRequest = { intents.append($0.intent) }
        var context = editor.context
        context.capabilities.diagnosticsExportAvailable = true
        editor.update(context: context)
        let section = TEDiagnosticsSection(editor: editor, finish: .silver)
        section.page.frame = NSRect(x: 0, y: 0, width: 456, height: 400)
        func show() -> NSButton? {
            section.page.controls.compactMap { $0 as? NSButton }.first { $0.accessibilityLabel() == "Show in Finder" }
        }
        XCTAssertNil(show())
        context.diagnosticsExportFile = URL(fileURLWithPath: "/synthetic/Exports/ModelPlan-diagnostics.zip")
        editor.update(context: context)
        let key = try XCTUnwrap(show())
        _ = key.sendAction(key.action, to: key.target)
        XCTAssertEqual(intents, [.showExportedDiagnostics])
    }

    /// #3151 (G3-69): outside the Applications folder the page still offers the former row's "Show how".
    func testLoginOutsideApplicationsShowsHow() async throws {
        let editor = try await editor()
        try await editor.commit(SettingsB21Edit.language(.english))
        var context = editor.context
        context.capabilities.login = .unavailable
        context.capabilities.loginNotInApplications = true
        editor.update(context: context)
        let section = TEGeneralSection(editor: editor, finish: .silver)
        section.page.frame = NSRect(x: 0, y: 0, width: 456, height: 400)
        func show() -> NSButton? {
            section.page.controls.compactMap { $0 as? NSButton }.first { $0.accessibilityLabel() == "Show how" }
        }
        func words(in view: NSView) -> [String] {
            (view as? NSTextField).map { [$0.stringValue] } ?? view.subviews.flatMap(words)
        }
        let key = try XCTUnwrap(show())
        XCTAssertTrue(key.isEnabled)
        _ = key.sendAction(key.action, to: key.target)
        section.page.layoutSubtreeIfNeeded()
        XCTAssertTrue(words(in: section.page).contains(SettingsLoginGuidance.howTo.english), "\(words(in: section.page))")
        XCTAssertTrue(section.page.controls.contains { $0.accessibilityLabel() == "Hide steps" })
    }

    func testRockerAndLanguageChangesAreSavedAtOnce() async throws {
        let editor = try await editor()
        let section = TEGeneralSection(editor: editor, finish: .silver)
        section.page.frame = NSRect(x: 0, y: 0, width: 456, height: 400)
        section.page.layoutSubtreeIfNeeded()
        let login = try XCTUnwrap(section.page.controls.first as? NSSwitch)
        let was = editor.snapshot?.preferences.openAtLogin ?? true
        login.state = was ? .off : .on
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
            ["录制打开完整面板的快捷键", "Record shortcut for Open the Deck"].contains($0.accessibilityLabel() ?? "")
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

    func testAssignedShortcutCanBeReplacedThroughTheKeyLoop() async throws {
        for (language, clearOpen, clearFind, recordOpen) in [
            (SettingsLanguage.english, "Clear shortcut for Open the Deck", "Clear shortcut for Find the Quota Bar",
             "Record shortcut for Open the Deck"),
            (.chinese, "清除打开完整面板的快捷键", "清除找到额度条的快捷键", "录制打开完整面板的快捷键")
        ] {
            let editor = try await editor()
            try await speak(editor, language)
            let original = ShortcutChord("M", modifiers: [.control, .option])
            let other = ShortcutChord("J", modifiers: [.control, .option])
            try await editor.commit(SettingsB21Edit.shortcut(.openCockpit, original))
            try await editor.commit(SettingsB21Edit.shortcut(.toggleDock, other))
            let section = TEGeneralSection(editor: editor, finish: .silver)
            let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 456, height: 400), styleMask: [.titled],
                                  backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            defer { window.close() }
            let page = section.page
            page.frame = try XCTUnwrap(window.contentView).bounds
            window.contentView?.addSubview(page)
            page.layoutSubtreeIfNeeded()
            page.linkKeyViews(after: nil, before: nil)

            let popup = try XCTUnwrap(page.controls.first { $0 is NSPopUpButton })
            let clear = try XCTUnwrap(popup.nextKeyView as? NSButton)
            XCTAssertEqual(clear.accessibilityLabel(), clearOpen)
            XCTAssertEqual(clear.nextKeyView?.accessibilityLabel(), clearFind)
            XCTAssertTrue(window.makeFirstResponder(clear))
            clear.performClick(nil)
            try await waitUntil { editor.snapshot?.preferences.openShortcut.isUnassigned == true }

            page.layoutSubtreeIfNeeded()
            let newPopup = try XCTUnwrap(page.controls.first { $0 is NSPopUpButton })
            let record = try XCTUnwrap(newPopup.nextKeyView as? NSButton)
            XCTAssertEqual(record.accessibilityLabel(), recordOpen)
            XCTAssertTrue(window.firstResponder === record)
            record.performClick(nil)
            XCTAssertEqual(section.recording, .openCockpit)
            XCTAssertNil(section.capture(try chord(in: window)))
            let replacement = ShortcutChord("K", modifiers: [.control, .option])
            try await waitUntil { editor.snapshot?.preferences.openShortcut == replacement }
            XCTAssertEqual(editor.snapshot?.preferences.dockShortcut, other)
        }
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
        var context = editor.context
        context.updateState = .checking
        editor.update(context: context)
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
        XCTAssertEqual(rockers.count, 3)
        XCTAssertEqual(section.page.controls.compactMap { $0 as? NSSwitch }.count, 4)
        let finish = try XCTUnwrap(section.page.subviews.compactMap { $0 as? SettingsPictures }.first)
        XCTAssertEqual(finish.accessibilityRole(), .radioGroup)
        let choices = finish.subviews.compactMap { $0 as? NSButton }
        XCTAssertEqual(choices.count, 3)
        XCTAssertTrue(choices.allSatisfy { $0.accessibilityRole() == .radioButton && $0.image?.size == NSSize(width: 96, height: 60) })
        XCTAssertEqual(choices.filter { $0.state == .on }.count, 1)
        choices[2].performClick(nil)
        try await waitUntil { editor.snapshot?.preferences.te.appearance == .night }
        XCTAssertEqual(choices[2].state, .on)
        fire(rockers[1], 1)
        try await waitUntil { editor.snapshot?.preferences.motion == .on }
        fire(rockers[2], 1)
        try await waitUntil { editor.snapshot?.preferences.te.runLamp == .steady }
    }

    func testExperimentalDeckLightingStartsOffAndSurvivesALanguageChange() async throws {
        let editor = try await editor()
        try await editor.commit(SettingsB21Edit.language(.english))
        let suite = "deck-light-" + UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let key = CockpitConsoleOwner.deckLightFollowsKey
        var changes: [Bool] = []
        let section = TEAppearanceSection(editor: editor, finish: .silver, defaults: defaults) {
            changes.append(defaults.bool(forKey: key))
        }
        let english = try XCTUnwrap(section.page.controls[3] as? NSSwitch)
        XCTAssertEqual(english.accessibilityLabel(), "Deck lighting (experimental)")
        XCTAssertEqual(english.state, .off)
        XCTAssertNil(defaults.object(forKey: key))
        fire(english, 1)
        XCTAssertTrue(defaults.bool(forKey: key))

        try await editor.commit(SettingsB21Edit.language(.chinese))
        let chinese = try XCTUnwrap(section.page.controls[3] as? NSSwitch)
        XCTAssertEqual(chinese.accessibilityLabel(), "完整面板光照（实验性）")
        XCTAssertEqual(chinese.state, .on)
        fire(chinese, 0)
        XCTAssertFalse(defaults.bool(forKey: key))
        XCTAssertEqual(changes, [true, false])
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

    private func fire(_ control: NSSwitch, _ segment: Int) {
        control.state = segment == 1 ? .on : .off
        _ = control.sendAction(control.action, to: control.target)
    }

    private func positionButtons(_ section: TEQuotaBarSection) throws -> [NSButton] {
        let group = try XCTUnwrap(section.page.subviews.compactMap { $0 as? SettingsPictures }.last)
        return group.subviews.compactMap { $0 as? NSButton }
    }

    func testQuotaBarOffersLeftAndRightOnlyUntilTheWidgetHostCanFloat() async throws {
        let editor = try await editor()
        XCTAssertFalse(editor.context.capabilities.dockFloatingAvailable, "false until P2-35")
        let section = TEQuotaBarSection(editor: editor, finish: .silver)
        XCTAssertEqual(try positionButtons(section).count, 2)
        var context = editor.context
        context.capabilities.dockFloatingAvailable = true
        editor.update(context: context)
        XCTAssertEqual(try positionButtons(section).count, 3)
    }

    func testQuotaBarPositionFloatKeepsTheSavedEdgeAndHeight() async throws {
        let editor = try await editor()
        var context = editor.context
        context.capabilities.dockFloatingAvailable = true
        editor.update(context: context)
        try await editor.commit(SettingsB21Edit.dockPlacement(displayID: nil, edge: .left, alongFraction: 0.3))
        let section = TEQuotaBarSection(editor: editor, finish: .silver)
        let position = try positionButtons(section)
        XCTAssertEqual(position.count, 3)
        position[2].performClick(nil)
        try await waitUntil { editor.snapshot?.preferences.dockFloating == true }
        XCTAssertEqual(editor.snapshot?.preferences.dockEdge, .left)
        XCTAssertEqual(editor.snapshot?.preferences.dockAlongFraction, 0.3)
        position[1].performClick(nil)
        try await waitUntil { editor.snapshot?.preferences.dockFloating == nil }
        XCTAssertEqual(editor.snapshot?.preferences.dockEdge, .right)
        XCTAssertEqual(editor.snapshot?.preferences.dockAlongFraction, 0.3)
    }

    func testCollapsePreviewShowsAHeaderAndCellsOnTheDockedEdge() throws {
        let preview = CollapsePreview(frame: NSRect(x: 0, y: 0, width: 100, height: 28))
        for left in [true, false] {
            preview.left = left
            let image = try XCTUnwrap(preview.bitmapImageRepForCachingDisplay(in: preview.bounds))
            preview.cacheDisplay(in: preview.bounds, to: image)
            let x = (left ? 6 : 30) * image.pixelsWide / 100
            let colors = (7...20).compactMap { image.colorAt(x: x, y: $0 * image.pixelsHigh / 28) }
            XCTAssertGreaterThan(Set(colors).count, 2)
            let screen = try XCTUnwrap(image.colorAt(x: image.pixelsWide * 18 / 100, y: image.pixelsHigh / 2))
            XCTAssertGreaterThan(screen.alphaComponent, 0)
        }
    }

    func testQuotaBarFullscreenIsInvertedAndRevealKeepsAnOldValueUntilChanged() async throws {
        let editor = try await editor()
        try await editor.commit(SettingsB21Edit.autoHide(true)) // the reveal row is only enabled with auto-collapse on
        try await editor.commit(SettingsB21Edit.reveal(300))
        try await editor.commit(SettingsB21Edit.fullscreen(true))
        let section = TEQuotaBarSection(editor: editor, finish: .black)
        let r = rockers(section)
        let fullscreen = try XCTUnwrap(section.page.controls.compactMap { $0 as? NSSwitch }.dropFirst().first)
        XCTAssertEqual(r[0].selectedSegment, 1, "300 ms reads as After a pause")
        XCTAssertEqual(editor.snapshot?.preferences.revealMilliseconds, 300, "and is not rewritten")
        fire(fullscreen, 1)
        try await waitUntil { editor.snapshot?.preferences.showOverFullscreen == false }
        fire(fullscreen, 0)
        try await waitUntil { editor.snapshot?.preferences.showOverFullscreen == true }
        fire(r[0], 0)
        try await waitUntil { editor.snapshot?.preferences.revealMilliseconds == 100 }
    }

    func testModelsAndPrivacySwitchesAreSavedAtOnce() async throws {
        let editor = try await editor()
        let models = TEAppearanceSection(editor: editor, finish: .silver)
        fire(try XCTUnwrap(models.page.controls[4] as? NSSwitch), 1)
        try await waitUntil { editor.snapshot?.preferences.showAllModels == true }
        let privacy = TEPrivacySection(editor: editor, finish: .silver, measureCache: { 1_048_576 })
        fire(try XCTUnwrap(privacy.page.controls.first as? NSSwitch), 0)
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
        for (language, words) in [(SettingsLanguage.chinese, ["打开系统设置", "需要在 系统设置 › 登录项 里允许", "先把 ModelPlan 放进“应用程序”文件夹",
                                                             "此副本不支持，请用系统设置里的登录项"]),
                                  (.english, ["Open System Settings", "Allow it in System Settings › Login Items", "Move ModelPlan to the Applications folder first",
                                              "Not available in this copy. Use Login Items in System Settings"])] {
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
                let rocker = try XCTUnwrap(section.page.controls.compactMap { $0 as? NSSwitch }.first)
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
                else {
                    // #3387: the two states say different things; a dimmed switch never asks for approval.
                    XCTAssertTrue(notes.contains(words[state == .unavailable ? 3 : 1]), "\(notes)")
                    XCTAssertFalse(notes.contains(words[state == .unavailable ? 1 : 3]), "\(notes)")
                }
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
        tearDownOnMain { preview.hide() }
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

    /// #3293: the session counts are asked for again each time the Diagnostics page comes on screen.
    func testTheDiagnosticsPageTellsTheHostWhenItComesOnScreen() async throws {
        let editor = try await editor()
        let presence = PulseDockPresence(currentPolicy: { .accessory }, setPolicy: { _ in }, activate: {})
        let preview = try SettingsFramePreview(editor: editor, presence: presence)
        tearDownOnMain { preview.hide() }
        var shown = 0
        preview.onDiagnosticsShown = { shown += 1 }
        preview.show()
        XCTAssertEqual(shown, 0, "another page asks for nothing")
        preview.hide()
        preview.show(paneID: "diagnostics")
        XCTAssertEqual(shown, 1, "a link that opens the window on it")
        preview.select("section-general")
        preview.select("section-diag")
        XCTAssertEqual(shown, 2, "chosen in the window")
        preview.hide()
        preview.show()
        XCTAssertEqual(shown, 3, "the window coming back with it")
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

    func testAboutShowsTheFourUpdateStatesAndNeverOffersWhatItCannotDo() {
        typealias Row = TEGeneralSection.UpdateRow
        XCTAssertEqual(Row.make(state: .notChecked, version: nil, automatic: true, serviceAvailable: true), .notChecked)
        XCTAssertEqual(Row.make(state: .notChecked, version: "1.0.5", automatic: true, serviceAvailable: true), .available("1.0.5"),
                       "an offer kept from the last launch can be installed before the next check")
        XCTAssertEqual(Row.make(state: .unavailable, version: nil, automatic: true, serviceAvailable: true), .unavailable)
        XCTAssertEqual(Row.make(state: .current, version: nil, automatic: true, serviceAvailable: true), .latest)
        XCTAssertEqual(Row.make(state: .checking, version: nil, automatic: true, serviceAvailable: true), .checking)
        XCTAssertEqual(Row.make(state: .notChecked, version: nil, automatic: false, serviceAvailable: true), .off)
        XCTAssertEqual(Row.make(state: .current, version: nil, automatic: false, serviceAvailable: true), .latest)
        XCTAssertEqual(Row.make(state: .failed, version: nil, automatic: false, serviceAvailable: true), .failed(available: nil, skipped: nil))
        XCTAssertEqual(Row.make(state: .available, version: "1.0.5", automatic: true, serviceAvailable: true), .available("1.0.5"))
        XCTAssertEqual(Row.make(state: .failed, version: nil, automatic: true, serviceAvailable: true), .failed(available: nil, skipped: nil))
        XCTAssertEqual(Row.make(state: .checking, version: "1.0.5", automatic: true, serviceAvailable: true), .available("1.0.5"))
        XCTAssertEqual(Row.make(state: .failed, version: "1.0.5", automatic: true, serviceAvailable: true), .failed(available: "1.0.5", skipped: nil))
        XCTAssertEqual(Row.make(state: .skipped, version: nil, skipped: "1.0.5", automatic: true, serviceAvailable: true), .skipped("1.0.5"))
        XCTAssertEqual(Row.make(state: .available, version: "1.0.5", automatic: true, serviceAvailable: false), .unavailable)
    }

    func testAboutShowsTheFailedAttemptAndKeepsTheKnownOffer() async throws {
        let editor = try await editor()
        try await editor.commit(SettingsB21Edit.automaticUpdates(true))
        let section = TEGeneralSection(editor: editor, finish: .silver)
        let today = try XCTUnwrap(Calendar.current.date(bySettingHour: 10, minute: 12, second: 0, of: Date()))
        for language in [SettingsLanguage.english, .chinese] {
            try await speak(editor, language)
            let english = language == .english
            var context = editor.context
            context.capabilities.updateServiceAvailable = true
            var reminder = AppUpdateReminder()
            reminder.automaticChecks = true
            let offer = AppUpdateOffer(buildVersion: "9", displayVersion: "1.0.0-beta.9")
            reminder.observe(.available, offer: offer)
            let id = try XCTUnwrap(reminder.unreadID)
            _ = context.applyUpdate(.available, reminder: reminder, checked: nil)
            editor.update(context: context)
            let available = english ? "Version 1.0 Beta 9 is available" : "新版本 1.0 测试版 9 可安装"
            XCTAssertTrue(shown(section).contains(available))
            let result = reminder.observe(.failed, offer: nil)
            _ = context.applyUpdate(result, reminder: reminder, checked: today)
            editor.update(context: context)
            let failed = english ? "Could not check for updates · Tried today at 10:12" : "没能检查更新 · 今天 10:12 试过"
            XCTAssertTrue(shown(section).contains(failed + " · " + available))
            XCTAssertEqual(reminder.unreadID, id)
            let button = try XCTUnwrap(section.page.controls.compactMap { $0 as? NSButton }.first { $0.action == NSSelectorFromString("checkForUpdates") })
            XCTAssertEqual(button.title, english ? "Install…" : "安装…")
            XCTAssertTrue(button.isEnabled)
        }
    }

    func testAboutDatesAFailedManualCheckWhenAutomaticChecksAreOff() async throws {
        let editor = try await editor()
        try await editor.commit(SettingsB21Edit.automaticUpdates(false))
        var context = editor.context
        context.capabilities.updateServiceAvailable = true
        context.updateState = .failed
        let today = try XCTUnwrap(Calendar.current.date(bySettingHour: 10, minute: 12, second: 0, of: Date()))
        let older = try XCTUnwrap(Calendar.current.date(byAdding: .day, value: -6, to: today))
        let sameYear = Calendar.current.isDate(older, equalTo: today, toGranularity: .year)
        for language in [SettingsLanguage.english, .chinese] {
            try await speak(editor, language)
            let english = language == .english
            let day = DateFormatter()
            day.locale = Locale(identifier: english ? "en_US_POSIX" : "zh_CN")
            day.dateFormat = english ? (sameYear ? "MMM d" : "MMM d, yyyy") : (sameYear ? "M月d日" : "yyyy年M月d日")
            let failed = english ? "Could not check for updates" : "没能检查更新"
            // The updater's date is the attempt's: a failed line never says that the check happened.
            for (date, words) in [(today, english ? "Tried today at 10:12" : "今天 10:12 试过"),
                                  (older, (english ? "Last tried " : "上次尝试 ") + day.string(from: older))] {
                context.lastUpdateCheckDate = date
                editor.update(context: context)
                let notes = shown(TEGeneralSection(editor: editor, finish: .silver))
                XCTAssertTrue(notes.contains(failed + " · " + words), "\(notes)")
                XCTAssertFalse(notes.contains { $0.hasPrefix(failed) && ($0.contains("Checked") || $0.contains("检查过")) },
                               "\(notes)")
            }
        }
    }

    func testManualOfferIncludesItsCheckDate() async throws {
        let editor = try await editor()
        try await editor.commit(SettingsB21Edit.automaticUpdates(false))
        var context = editor.context
        context.capabilities.updateServiceAvailable = true
        context.updateState = .available
        context.availableUpdateVersion = "1.0.5"
        context.lastUpdateCheckDate = Date()
        editor.update(context: context)
        for language in [SettingsLanguage.english, .chinese] {
            try await speak(editor, language)
            let date = context.updateCheckDateText(language: language, automatic: false)
            XCTAssertFalse(date.isEmpty)
            XCTAssertTrue(shown(TEGeneralSection(editor: editor, finish: .silver)).contains { $0.hasSuffix(" · " + date) })
        }
    }

    func testAboutNotCheckedShowsTheKnownCheckDate() async throws {
        let editor = try await editor()
        try await editor.store.update { $0.automaticUpdates = true }
        await editor.reload()
        let today = try XCTUnwrap(Calendar.current.date(bySettingHour: 10, minute: 12, second: 0, of: Date()))
        let older = try XCTUnwrap(Calendar.current.date(byAdding: .day, value: -6, to: today))
        for (language, todayNote, olderStart, never) in [(SettingsLanguage.chinese, "今天 10:12 试过检查更新", "上次尝试检查更新 ", "尚未检查"),
                                                         (.english, "Update check tried today at 10:12", "Update check last tried ", "Not checked")] {
            try await speak(editor, language)
            let day = DateFormatter()
            day.locale = Locale(identifier: language == .english ? "en_US_POSIX" : "zh_CN")
            let sameYear = Calendar.current.isDate(older, equalTo: Date(), toGranularity: .year)
            day.dateFormat = language == .english ? (sameYear ? "MMM d" : "MMM d, yyyy") : (sameYear ? "M月d日" : "yyyy年M月d日")
            let olderNote = olderStart + day.string(from: older)
            for (date, note) in [(today, todayNote), (older, olderNote), (nil, never)] as [(Date?, String)] {
                var context = editor.context
                context.capabilities.updateServiceAvailable = true
                context.updateState = .notChecked
                context.availableUpdateVersion = nil
                context.lastUpdateCheckDate = date
                editor.update(context: context)
                let notes = shown(TEGeneralSection(editor: editor, finish: .silver))
                XCTAssertTrue(notes.contains(note), "\(note): \(notes)")
                XCTAssertEqual(notes.contains(never), date == nil, "\(notes)")
            }
        }
    }

    func testAboutPageListsVersionUpdateChannelCommandLineLinksFeedbackAndExport() async throws {
        let editor = try await editor()
        var context = editor.context
        context.capabilities.updateServiceAvailable = true
        context.updateState = .available
        context.availableUpdateVersion = "1.0.5"
        editor.update(context: context)
        let section = TEAboutSection(editor: editor, finish: .silver)
        section.page.frame = NSRect(x: 0, y: 0, width: 456, height: 400)
        section.page.layoutSubtreeIfNeeded()
        let keys = section.page.controls.compactMap { $0 as? NSButton }
        XCTAssertEqual(keys.count, 5, "four links and notices")
        let general = TEGeneralSection(editor: editor, finish: .silver)
        XCTAssertTrue(general.page.controls.compactMap { $0 as? NSButton }.contains { $0.action == NSSelectorFromString("checkForUpdates") })
        let diagnostics = TEDiagnosticsSection(editor: editor, finish: .silver)
        XCTAssertTrue(diagnostics.page.controls.contains { ($0 as? NSButton)?.action == NSSelectorFromString("exportDiagnostics") })
    }

    func testUpdateTitleDimsOnlyWhenUnavailable() async throws {
        let editor = try await editor()
        try await editor.commit(SettingsB21Edit.language(.chinese))
        let section = TEGeneralSection(editor: editor, finish: .silver)
        section.page.frame = NSRect(x: 0, y: 0, width: 464, height: 650)
        func titleColor(_ state: SettingsUpdateState) throws -> NSColor {
            var context = editor.context
            context.updateState = state
            context.capabilities.updateServiceAvailable = state != .unavailable
            editor.update(context: context)
            section.page.layoutSubtreeIfNeeded()
            let key = try XCTUnwrap(section.page.controls.compactMap { $0 as? NSButton }.first { $0.action == NSSelectorFromString("checkForUpdates") })
            XCTAssertEqual(key.isEnabled, state == .current)
            let title = try XCTUnwrap(section.page.subviews.compactMap { $0 as? NSTextField }.last { $0.stringValue == "更新状态" })
            return try XCTUnwrap(title.attributedStringValue.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? NSColor)
        }
        let normal = try titleColor(.current)
        XCTAssertEqual(try titleColor(.checking), normal)
        XCTAssertNotEqual(try titleColor(.unavailable), normal)
    }

    func testDiagnosticsReadsHiddenAsNotReadAndFailureAsItsCause() {
        let hidden = SettingsSubscription(id: "kimi", name: .init("Kimi", "Kimi"), vendor: "kimi", source: .fresh, tool: "kimi")
        XCTAssertEqual(TEDiagnosticsSection.state(hidden, hidden: true, language: .chinese), "已隐藏 · 已停止读取额度")
        XCTAssertEqual(TEDiagnosticsSection.state(hidden, hidden: true, language: .english), "Hidden · quota paused")
        XCTAssertEqual(TEDiagnosticsSection.state(hidden, hidden: false, language: .chinese), "正常")
        XCTAssertEqual(TEDiagnosticsSection.state(hidden, hidden: false, language: .english), "OK")
        let signedOut = SettingsSubscription(id: "kimi", name: .init("Kimi", "Kimi"), vendor: "kimi",
                                             source: .unavailable, cause: .words("not_signed_in", tool: "kimi"), tool: "kimi")
        XCTAssertEqual(TEDiagnosticsSection.state(signedOut, hidden: false, language: .chinese), "读不到 · 未登录")
        XCTAssertEqual(TEDiagnosticsSection.state(signedOut, hidden: false, language: .english), "Can't read · Signed out")
        for tool in ["ZCode", "Antigravity"] {
            let reader = SettingsSubscription(id: tool, name: .init(tool, tool), vendor: tool == "ZCode" ? "glm" : "antigravity",
                                              source: .unavailable, cause: .words("login_expired", tool: tool == "ZCode" ? "zai" : "antigravity"))
            XCTAssertEqual(TEDiagnosticsSection.state(reader, hidden: false, language: .chinese), "读不到 · 登录过期")
            XCTAssertEqual(TEDiagnosticsSection.state(reader, hidden: false, language: .english), "Can't read · Login expired")
        }
    }

    /// The subscription's row explains this cause as the provider no longer serving the tool, so Diagnostics says the
    /// same and blames no version.
    func testDiagnosticsUnsupportedClientNamesTheProviderAndNoVersion() {
        for tool in ["gemini", "codex"] {
            let reader = SettingsSubscription(id: tool, name: .init(tool, tool), source: .unavailable,
                                              cause: .words("unsupported_client", tool: tool), tool: tool)
            let words = TEDiagnosticsSection.state(reader, hidden: false, language: .chinese)
            XCTAssertEqual(words, "读不到 · 服务商不再支持", tool)
            XCTAssertFalse(words.contains("版本"), tool)
            let english = TEDiagnosticsSection.state(reader, hidden: false, language: .english)
            XCTAssertEqual(english, "Can't read · Unsupported", tool)
            XCTAssertFalse(english.localizedCaseInsensitiveContains("version"), tool)
        }
    }

    /// #3001: a connection that closed gave no cause, so Diagnostics does not say the service exited: not on a paused row,
    /// not on an unpaused one, and not in the recent refreshes, which word their reason the same way.
    func testDiagnosticsStatesNoCauseItDoesNotKnow() {
        let paused = SettingsSubscription(id: "cursor", name: .init("Cursor", "Cursor"), source: .unavailable,
                                          cause: .words("never_read", tool: "cursor", lastCause: "closed"), tool: "cursor")
        let unpaused = SettingsSubscription(id: "cursor", name: .init("Cursor", "Cursor"), source: .unavailable,
                                            cause: .words("closed", tool: "cursor"), tool: "cursor")
        for reader in [paused, unpaused] {
            XCTAssertEqual(TEDiagnosticsSection.state(reader, hidden: false, language: .chinese), "读不到 · 原因未知")
            XCTAssertEqual(TEDiagnosticsSection.state(reader, hidden: false, language: .english), "Can't read · Unknown cause")
        }
        XCTAssertEqual(TEDiagnosticsSection.shortReason("closed", tool: "", text: TESettingsText(english: false)), "原因未知")
        XCTAssertEqual(TEDiagnosticsSection.shortReason("closed", tool: "", text: TESettingsText(english: true)), "Unknown cause")
    }

    /// Every word the reader table can draw fits its own column in both languages, so no cell is cut with "…".
    func testDiagnosticsReaderWordsFitTheirColumns() {
        func fits(_ row: TEWindowTable.Row, finish: TEWindowFrame.Finish = .silver,
                  file: StaticString = #filePath, line: UInt = #line) {
            let table = TEWindowTable(heading: "Readers", rows: [row], history: false, finish: finish)
            table.frame = NSRect(x: 0, y: 0, width: 432, height: table.intrinsicContentSize.height)
            table.layoutSubtreeIfNeeded()
            let fields = table.subviews.flatMap { $0.subviews }.compactMap { $0 as? NSTextField }
            XCTAssertEqual(fields.count, 5, file: file, line: line)
            for field in fields {
                let box = NSRect(x: 0, y: 0, width: field.bounds.width, height: 10_000)
                XCTAssertLessThanOrEqual(field.cell?.cellSize(forBounds: box).height ?? .infinity, field.bounds.height + 0.5,
                                         field.stringValue, file: file, line: line)
            }
        }
        let tools = SettingsConnectionTool.allCases.map(\.rawValue) + GeneratedProviders.catalogue.providers.map(\.id)
        let codes = ["login_expired", "not_signed_in", "not_found", "runtime_missing", "timeout", "rpc_error", "closed",
                     "http_5xx", "http_429", "schema_changed", "unknown_store_format", "unsupported_login", "unsupported_client",
                     "option_rejected", "keychain_unset", "keychain_unavailable", "keychain_not_found", "keychain_denied",
                     "key_missing", "region_refused", "no_plan", "usage_not_reported", "consent_required", "consent_denied"]
        let routes: [RowsRoute] = [.apiKeyApi, .savedLoginApi, .runtimeRpc, .localLog, .localSqlite, .statusLine,
                                   .browserSession, .manual]
        for language in [SettingsLanguage.english, .chinese] {
            for tool in tools {
                let name = TEDiagnosticsSection.readerName(tool).value(language)
                let paused = SettingsSubscription(id: tool, name: .init(tool, tool), source: .fresh, tool: tool)
                let status = TEDiagnosticsSection.state(paused, hidden: true, language: language)
                for finish in TEWindowFrame.Finish.allCases {
                    fits(.init(name: name, status: status, time: "—", muted: true), finish: finish)
                }
                for code in codes {
                    let reader = SettingsSubscription(id: tool, name: .init(tool, tool), source: .unavailable,
                                                      cause: .init(code: code, reason: .init("", "")), tool: tool)
                    XCTAssertNotNil(TEDiagnosticsSection.shortReason(code, tool: tool,
                                                                     text: TESettingsText(english: language == .english)), code)
                    fits(.init(name: name, status: TEDiagnosticsSection.state(reader, hidden: false, language: language),
                               time: "23:59", failure: true))
                }
            }
            for route in routes {
                let reader = SettingsSubscription(id: "codex", name: .init("Codex", "Codex"), source: .fresh, tool: "codex",
                                                  readRoute: route)
                fits(.init(name: "Codex", method: TEDiagnosticsSection.how(reader, language: language), status: "OK", time: "23:59"))
            }
        }
    }

    func testDiagnosticsHelpUsesTheSignedOutStateInBothLanguages() async throws {
        let editor = try await editor()
        for (language, expected) in [(SettingsLanguage.english, "Signed out"), (.chinese, "未登录")] {
            try await speak(editor, language)
            let text = TESettingsText(english: language == .english)
            let title = try XCTUnwrap(TEDiagnosticsSection.shortReason("not_signed_in", tool: "", text: text))
            XCTAssertEqual(title, expected)
            let section = TEDiagnosticsSection(editor: editor, finish: .silver)
            let labels = shown(section)
            XCTAssertTrue(labels.contains(title), "\(labels)")
            XCTAssertTrue(section.page.controls.compactMap { $0 as? TEWindowLink }
                .contains { $0.accessibilityLabel() == title })
        }
    }

    func testDiagnosticsHelpNamesWhereRetryIsAndWhichAppNeedsTheDiskAccess() async throws {
        let editor = try await editor()
        for (language, disk, signin) in [
            (SettingsLanguage.chinese, "ModelPlan 要它才能读 Antigravity 的本机记录", "在那个工具里重新登录，再到订阅里点“重试”"),
            (.english, "ModelPlan needs it to read Antigravity's local records",
             "Sign in again in that tool, then press Retry in Subscriptions")] {
            try await speak(editor, language)
            let notes = shown(TEDiagnosticsSection(editor: editor, finish: .silver))
            XCTAssertTrue(notes.contains(disk), "\(notes)")
            XCTAssertTrue(notes.contains(signin), "\(notes)")
        }
    }

    func testAboutSummarySaysTheApprovedSentence() async throws {
        let editor = try await editor()
        func labels(_ view: NSView) -> [String] {
            [view.accessibilityLabel()].compactMap { $0 } + view.subviews.flatMap { labels($0) }
        }
        for (language, summary) in [(SettingsLanguage.chinese, "不被额度卡住，也不让额度白白过期。"),
                                    (.english, "Don't run out mid-task. Don't let quota go to waste.")] {
            try await speak(editor, language)
            let section = TEAboutSection(editor: editor, finish: .silver)
            section.page.frame = NSRect(x: 0, y: 0, width: 456, height: 400)
            section.page.layoutSubtreeIfNeeded()
            XCTAssertTrue(labels(section.page).contains { $0.hasSuffix(summary) }, "\(labels(section.page))")
            // The line truncates at its tail, so the whole sentence must fit the width it is laid out in.
            func fields(_ view: NSView) -> [NSTextField] {
                [view as? NSTextField].compactMap { $0 } + view.subviews.flatMap { fields($0) }
            }
            let line = try XCTUnwrap(fields(section.page).first { $0.stringValue == summary }, summary)
            XCTAssertLessThanOrEqual(line.intrinsicContentSize.width, line.alignmentRect(forFrame: line.frame).width, summary)
        }
    }

    func testDiagnosticsPageHasReadersRefreshesAndTheThreeHelpLinks() async throws {
        let editor = try await editor()
        let section = TEDiagnosticsSection(editor: editor, finish: .black)
        section.page.frame = NSRect(x: 0, y: 0, width: 456, height: 400)
        section.page.layoutSubtreeIfNeeded()
        XCTAssertEqual(section.page.controls.compactMap { $0 as? TEWindowLink }.count, 3)
    }

    func testWindowDetailsTrackReaderCountAndExposeOneSentencePerRow() async throws {
        let editor = try await editor()
        try await editor.commit(SettingsB21Edit.language(.chinese))
        var context = editor.context
        context.subscriptions = [.init(id: "codex", name: .init("Codex", "Codex"), vendor: "openai",
                                       source: .fresh, tool: "codex", readRoute: .runtimeRpc)]
        context.refreshHistory = [.init(relativeTime: "10:41", scope: "Codex", outcome: "正常", reason: "")]
        editor.update(context: context)
        let section = TEDiagnosticsSection(editor: editor, finish: .silver)
        let page = section.page
        page.frame = NSRect(x: 0, y: 0, width: 464, height: 600)
        page.layoutSubtreeIfNeeded()
        func labels() -> [String] {
            page.subviews.flatMap { $0.subviews }.compactMap { $0.accessibilityLabel() }
        }
        XCTAssertEqual(labels().filter { $0.contains("Codex") && $0.contains("本机登录") && $0.contains("正常") }.count, 1)
        XCTAssertEqual(labels().filter { $0.contains("10:41") && $0.contains("Codex") }.count, 1)
        let firstHeight = page.contentHeight
        context.subscriptions.append(.init(id: "zai", name: .init("ZCode", "ZCode"), vendor: "glm",
                                           source: .unavailable, cause: .words("login_expired", tool: "zai"), tool: "zai", readRoute: .runtimeRpc))
        context.refreshHistory?.append(.init(relativeTime: "10:42", scope: "ZCode", outcome: "读不到", reason: "登录过期"))
        editor.update(context: context)
        page.layoutSubtreeIfNeeded()
        XCTAssertEqual(page.contentHeight - firstHeight, 28 + 24)
        XCTAssertEqual(labels().filter { $0.contains("ZCode") && $0.contains("读不到") }.count, 2)
        context.refreshHistory = [.init(relativeTime: "10:43", scope: "Kimi", outcome: "正常", reason: "")]
        editor.update(context: context)
        XCTAssertTrue(labels().contains { $0.contains("10:43") && $0.contains("Kimi") })
    }

    func testDiagnosticsReaderColumnGivesTheDayOfAReadingThatIsNotFromToday() async throws {
        let editor = try await editor()
        try await editor.commit(SettingsB21Edit.language(.english))
        let today = Date()
        let older = try XCTUnwrap(Calendar.current.date(byAdding: .day, value: -3, to: today))
        var context = editor.context
        context.subscriptions = [
            .init(id: "codex", name: .init("Codex", "Codex"), vendor: "openai", source: .fresh, tool: "codex", observedAt: today),
            .init(id: "kimi", name: .init("Kimi", "Kimi"), vendor: "kimi", source: .stale, tool: "kimi", observedAt: older),
        ]
        editor.update(context: context)
        let section = TEDiagnosticsSection(editor: editor, finish: .silver)
        section.page.frame = NSRect(x: 0, y: 0, width: 464, height: 600)
        section.page.layoutSubtreeIfNeeded()
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "HH:mm"
        let clock = formatter.string(from: today)
        formatter.dateFormat = "M/d"
        let day = formatter.string(from: older)
        let labels = section.page.subviews.flatMap { $0.subviews }.compactMap { $0.accessibilityLabel() }
        XCTAssertTrue(labels.contains { $0.contains("Codex") && $0.contains(clock) }, "\(labels)")
        XCTAssertTrue(labels.contains { $0.contains("Kimi") && $0.contains(day) }, "\(labels)")
    }

    func testSubscriptionsPageHeadsMySubscriptionsWithTheManagerKeyAndNoCount() async throws {
        let editor = try await editor()
        try await editor.commit(SettingsB21Edit.language(.english))
        var opened: [String?] = []
        let section = TESubscriptionsSection(editor: editor, finish: .silver, consent: nil, manage: { opened.append($0) })
        var context = editor.context
        context.subscriptions = ["codex", "kimi"].map { .init(id: $0, name: .init($0, $0), source: .fresh, tool: $0) }
        editor.update(context: context)
        let words = shown(section)
        XCTAssertFalse(words.contains { $0.contains("hidden") }, "no count: \(words)")
        XCTAssertFalse(words.contains("SUBSCRIPTIONS"), "no section of its own: \(words)")
        let labels = section.page.subviews.compactMap { $0 as? NSTextField }
        let title = try XCTUnwrap(labels.first { $0.stringValue == "MY SUBSCRIPTIONS" })
        XCTAssertFalse(words.contains("Tools found on this Mac"))
        let key = try XCTUnwrap(section.page.subviews.compactMap { $0 as? NSButton }.first { $0.title == "Add…" })
        let box = key.alignmentRect(forFrame: key.frame)
        XCTAssertEqual(box.midY, title.frame.midY, accuracy: 1.5, "on the header line")
        XCTAssertEqual(box.maxX, section.page.bounds.width - 24, accuracy: 0.5, "against the right edge of the column")
        XCTAssertGreaterThanOrEqual(box.minX, title.frame.maxX)
        XCTAssertGreaterThanOrEqual(box.minY, 0)
        _ = key.sendAction(key.action, to: key.target)
        XCTAssertEqual(opened, [nil])
    }

    func testZCodeConnectionHeadingsAndChoicesFitInBothLanguages() async throws {
        for language in SettingsLanguage.allCases {
            try await checkZCodeConnection(language, finish: .silver, out: nil)
        }
    }

    // #4027: Add opens the detected list. The two ways to connect are on ZCode's own row.
    private func checkZCodeConnection(_ language: SettingsLanguage, finish: TEWindowFrame.Finish, out: URL?) async throws {
        let dark = finish == .black
        let (manager, entry, client) = try await TEManagedSubscriptionsTests.manager(.unset, language: language, dark: dark)
        entry.readerKeys = AppServerReaderKeyBackend(client: client, store: EngineStore()) { _ in
            XCTFail("Opening the row must not ask for a key")
            return false
        }
        // The QR sign-in waiting for permission from B8Owner36ZCodeScanLoginTests.
        let history = try WireConsentScope(scope: "zai.local_history", tool: "zai", route: .localLog,
            detected: true, retired: false, state: .unset, defaultCheck: true, cleanupPending: false)
        let key = try WireConsentScope(scope: "zai.account_usage.api_key", tool: "zai", route: .apiKeyApi,
            detected: true, retired: false, state: .unset, defaultCheck: true, cleanupPending: false)
        let login = try WireConsentScope(scope: "zai.account_usage.saved_login", tool: "zai", route: .savedLoginApi,
            detected: true, retired: false, state: .unset, defaultCheck: false, cleanupPending: false)
        let detected = try XCTUnwrap(entry.controller.facts)
        entry.acceptedFacts(try WireConsentFacts(consentTextVersion: 17, scopes: [history, key, login] + detected.scopes))
        entry.controller.setRowForTesting("zai", state: .needsConsent, cause: .words("consent_required", tool: "zai"))
        let page = try SubscriptionPage(manager, entry: entry)
        defer { page.close() }
        page.window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        let frame = try XCTUnwrap(page.window.contentView as? TEWindowFrame)
        let english = language == .english
        let suffix = "\(english ? "en" : "zh")-\(finish.rawValue)"
        try page.press("connect")
        for _ in 0..<10 { await Task.yield(); frame.layoutSubtreeIfNeeded() }
        frame.scrollBodyToTop()
        frame.layoutSubtreeIfNeeded()
        let add = try page.button("connect")
        XCTAssertEqual(add.title, english ? "Add…" : "接入…")
        let title = try XCTUnwrap(page.views(frame).compactMap { $0 as? NSTextField }
            .first { $0.stringValue == (english ? "MY SUBSCRIPTIONS" : "我的订阅") })
        let heading = try XCTUnwrap(page.find("subscriptions.detected.heading") as? NSTextField)
        XCTAssertEqual(heading.stringValue, english ? "DETECTED, NOT ADDED YET" : "已检测到，尚未添加")
        try checkLabelFits(heading)
        try checkHeading(title, beside: add)
        let row = try XCTUnwrap(page.find("subscriptions.name.zai") as? NSTextField)
        XCTAssertEqual(row.stringValue, SettingsScopeConsentView.toolName("zai").value(language))
        let disclosure = try page.button("details.zai")
        try checkHeading(row, beside: disclosure)
        XCTAssertNil(page.find("subscriptions.management.zai"))
        if let out { try writePicture(page.window, to: out, name: "subscriptions-add-" + suffix) }

        XCTAssertTrue(page.window.makeFirstResponder(disclosure))
        // The native disclosure is a focused button, so Space opens it.
        for type in [NSEvent.EventType.keyDown, .keyUp] {
            let space = try XCTUnwrap(NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: page.window.windowNumber, context: nil,
                characters: " ", charactersIgnoringModifiers: " ", isARepeat: false, keyCode: 49))
            page.window.sendEvent(space)
        }
        for _ in 0..<10 { await Task.yield(); frame.layoutSubtreeIfNeeded() }
        XCTAssertNotNil(page.find("subscriptions.management.zai"))
        let signIn = try page.button("fix.zai")
        let apiKey = try page.button("fix.key.zai")
        XCTAssertEqual(signIn.title, english ? "Allow reading" : "允许读取")
        XCTAssertEqual(apiKey.title, english ? "or add a key" : "或添加密钥")
        for button in [signIn, apiKey] {
            XCTAssertTrue(button.isEnabled)
            XCTAssertGreaterThanOrEqual(button.bounds.width + 0.5, button.intrinsicContentSize.width)
            XCTAssertTrue(button.visibleRect.contains(button.bounds))
        }
        XCTAssertNil(page.window.attachedSheet)
        let grants = await client.grantRequests
        XCTAssertTrue(grants.isEmpty)
        if let out { try writePicture(page.window, to: out, name: "subscriptions-connect-" + suffix) }
    }

    private func checkHeading(_ label: NSTextField, beside key: NSButton) throws {
        let parent = try XCTUnwrap(label.superview)
        let title = label.alignmentRect(forFrame: label.frame)
        let button = parent.convert(key.alignmentRect(forFrame: key.frame), from: key.superview)
        XCTAssertEqual(title.midY, button.midY, accuracy: 1.5, label.stringValue)
        XCTAssertFalse(title.intersects(button), label.stringValue)
        try checkLabelFits(label)
        XCTAssertGreaterThanOrEqual(key.bounds.width + 0.5, key.intrinsicContentSize.width)
        XCTAssertGreaterThanOrEqual(key.bounds.height + 0.5, key.intrinsicContentSize.height)
    }

    private func checkLabelFits(_ label: NSTextField) throws {
        let size = try XCTUnwrap(label.cell).cellSize
        XCTAssertGreaterThanOrEqual(label.bounds.width + 0.5, size.width, label.stringValue)
        XCTAssertGreaterThanOrEqual(label.bounds.height + 0.5, size.height, label.stringValue)
    }

    func testDiagnosticsPageListsTheAppsOwnRefreshEntries() async throws {
        let editor = try await editor()
        try await editor.commit(SettingsB21Edit.language(.english))
        var context = editor.context
        context.refreshHistory = [.init(at: Date(), result: .init("Refresh started: 2", "开始刷新 2 项"))]
        editor.update(context: context)
        let section = TEDiagnosticsSection(editor: editor, finish: .silver)
        section.page.frame = NSRect(x: 0, y: 0, width: 464, height: 600)
        section.page.layoutSubtreeIfNeeded()
        let labels = section.page.subviews.flatMap { $0.subviews }.compactMap { $0.accessibilityLabel() }
        XCTAssertTrue(labels.contains { $0.contains("Refresh started: 2") })
    }

    func testDiagnosticsPageDoesNotExposeAccountKeyPathOrDevice() async throws {
        let editor = try await editor()
        try await editor.commit(SettingsB21Edit.language(.english))
        let account = "private-account-name"
        let key = "sk-test-private-value"
        let path = "/Users/private-user/.codex/auth.json"
        let device = "Private-MacBook-Serial"
        var context = editor.context
        context.about.cliExecutablePath = path
        context.about.macOSVersion = device
        context.subscriptions = [
            .init(id: "codex", name: .init(account, account), vendor: "openai", source: .unavailable,
                  cause: .init(code: key, reason: .init(key, key)), tool: "codex", readRoute: .apiKeyApi),
        ]
        context.refreshHistory = [
            .init(relativeTime: "10:41", scope: "Codex", outcome: "OK", reason: key),
            .init(relativeTime: "10:42", scope: account, outcome: "OK", reason: ""),
            .init(relativeTime: path, scope: "Codex", outcome: "OK", reason: ""),
            .init(relativeTime: "10:43", scope: "Codex", outcome: device, reason: ""),
        ]
        editor.update(context: context)
        let section = TEDiagnosticsSection(editor: editor, finish: .silver)
        section.page.frame = NSRect(x: 0, y: 0, width: 464, height: 600)
        section.page.layoutSubtreeIfNeeded()
        let labels = section.page.subviews.flatMap { $0.subviews }.compactMap { $0.accessibilityLabel() }
        XCTAssertTrue(labels.contains { $0.contains("Codex") && $0.contains("API key") })
        XCTAssertTrue(labels.contains { $0.contains("Codex") && $0.contains("10:41") })
        for privateValue in [account, key, "private-user", device] {
            XCTAssertFalse(labels.contains { $0.contains(privateValue) })
        }
    }

    func testLiveReaderSummaryAndAbsentHistory() async throws {
        let editor = try await editor()
        try await editor.store.update { p in
            p.language = .chinese
            p.subscriptions.hiddenIDs.insert("hidden")
        }
        await editor.reload()
        var context = editor.context
        func row(_ id: String, _ source: SubscriptionSourceState, _ minute: Int?) -> SettingsSubscription {
            let stamp = minute.flatMap { Calendar.current.date(bySettingHour: 10, minute: $0, second: 0, of: Date()) }
            return .init(id: id, name: .init(id, id), source: source, observedAt: stamp)
        }
        let complete = [row("first", .fresh, 41), row("second", .fresh, 39), row("hidden", .fresh, nil),
                        row("denied", .denied, nil), row("off", .readerDisabled, nil)]
        context.subscriptions = complete + [row("failed", .unavailable, 2)]
        editor.update(context: context)
        let section = TEDiagnosticsSection(editor: editor, finish: .silver)
        let page = section.page
        page.frame = NSRect(x: 0, y: 0, width: 464, height: 600)
        func summary() -> String? {
            page.layoutSubtreeIfNeeded()
            return page.subviews.flatMap { $0.subviews }.compactMap { $0.accessibilityLabel() }
                .first { $0.contains("上次全部读取完成") }
        }
        XCTAssertNil(summary(), "a failed reader did not read")
        context.subscriptions = complete + [row("old", .stale, 1)]
        editor.update(context: context)
        XCTAssertNil(summary(), "an old reading is not a complete read")
        context.subscriptions = complete
        editor.update(context: context)
        XCTAssertTrue(summary()?.contains("10:39") == true)
        XCTAssertEqual(page.subviews.compactMap { $0 as? TEWindowTable }.count, 1)
        let yesterday = try XCTUnwrap(Calendar.current.date(byAdding: .day, value: -1, to: Date()))
        context.subscriptions = [.init(id: "first", name: .init("first", "first"), source: .fresh, observedAt: yesterday)]
        editor.update(context: context)
        let day = DateFormatter()
        day.locale = Locale(identifier: "en_US_POSIX")
        day.dateFormat = "M/d"
        XCTAssertTrue(summary()?.contains("上次全部读取完成：" + day.string(from: yesterday)) == true, summary() ?? "")
        context.subscriptions = complete
        context.subscriptions.append(row("never", .fresh, nil))
        context.refreshHistory = []
        editor.update(context: context)
        XCTAssertNil(summary())
        XCTAssertEqual(page.subviews.compactMap { $0 as? TEWindowTable }.count, 1)
        context.subscriptions = []
        editor.update(context: context)
        XCTAssertNil(summary())
    }

    func testLiveCLIPathUsesTildeOnlyInsideHome() async throws {
        let editor = try await editor()
        let section = TEAboutSection(editor: editor, finish: .silver)
        section.page.frame = NSRect(x: 0, y: 0, width: 464, height: 650)
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        for (path, expected) in [(home + "/bin/modelplan", "~/bin/modelplan"), (home + "-other/bin/modelplan", home + "-other/bin/modelplan")] {
            var context = editor.context
            context.about.cliExecutablePath = path
            editor.update(context: context)
            section.page.layoutSubtreeIfNeeded()
            XCTAssertTrue(section.page.subviews.compactMap { $0 as? NSTextField }.contains { $0.stringValue == expected })
        }
    }

    /// #3404: with no notices to show, the row greys its name; the link beside it must not look pressable.
    func testTheLicencesLinkLooksAsUnavailableAsItsRow() async throws {
        let editor = try await editor()
        try await speak(editor, .english)
        for notices in [[], [SettingsLicenseNotice(component: "DM Sans", license: "OFL", text: "Synthetic notice")]] {
            let section = TEAboutSection(editor: editor, finish: .silver)
            var context = editor.context
            context.licenseNotices = notices
            editor.update(context: context)
            section.page.frame = NSRect(x: 0, y: 0, width: 464, height: 650)
            section.page.layoutSubtreeIfNeeded()
            let link = try XCTUnwrap(section.page.controls.compactMap { $0 as? TEWindowLink }
                .first { $0.title.hasPrefix("Third-party notices") })
            XCTAssertEqual(link.isEnabled, !notices.isEmpty)
            XCTAssertNil(link.attributedTitle.attribute(.underlineStyle, at: 0, effectiveRange: nil))
            XCTAssertEqual(link.alphaValue, 1, "AppKit handles disabled text")
        }
    }

    func testCaptureGeneralWhenRequested() async throws {
        guard let destination = ProcessInfo.processInfo.environment["TEGENERAL_OUTPUT"] else {
            throw XCTSkip("Set TEGENERAL_OUTPUT to capture the General page")
        }
        let out = URL(fileURLWithPath: destination, isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        let url = try XCTUnwrap(TEWindowLayoutResource.url)
        let surface = try XCTUnwrap(TELayout.decode(Data(contentsOf: url)).surfaces.first { $0.id == "settings" })
        let panes = ["general": "general", "appearance": "appearance", "widget": "dock", "notify": "notifications",
                     "subs": "subscriptions", "privacy": "privacy", "diag": "diagnostics", "about": "about"]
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
            context.capabilities.diagnosticsExportAvailable = true
            context.about = SettingsAbout(appVersion: "1.0.0-beta.4", cliVersion: "0.5.31", cliState: .ready)
            context.lastUpdateCheckDate = Calendar.current.date(bySettingHour: 10, minute: 12, second: 0, of: Date())
            context.about.buildNumber = "214"
            context.about.cliExecutablePath = "/opt/homebrew/bin/modelplan"
            context.licenseNotices = [.init(component: "DM Sans", license: "OFL", text: "Synthetic notice")]
            context.updateState = .current
            context.availableUpdateVersion = "1.0.0-beta.5"
            func time(_ minute: Int) -> Date? {
                Calendar.current.date(from: DateComponents(year: 2026, month: 12, day: 15, hour: 10, minute: minute))
            }
            context.subscriptions = [
                .init(id: "codex", name: .init("Codex", "Codex"), vendor: "openai", source: .fresh,
                      tool: "codex", readRoute: .runtimeRpc, observedAt: time(41)),
                .init(id: "zai", name: .init("Work ZCode", "公司 ZCode"), vendor: "glm", source: .unavailable,
                      cause: .words("login_expired", tool: "zai"), tool: "zai", readRoute: .runtimeRpc, observedAt: time(2)),
                .init(id: "kimi", name: .init("Kimi", "Kimi"), vendor: "kimi", source: .denied,
                      tool: "kimi", readRoute: .apiKeyApi),
            ]
            context.refreshHistory = [.init(relativeTime: "10:41", scope: "Codex", outcome: "正常", reason: "")]
            editor.update(context: context)
            await editor.reload()
            var titles = [String: String]()
            for (key, id) in panes {
                titles["section-" + key] = SettingsStructure.te.panes.first { $0.id == id }?.title.value(language)
            }
            let frame = TEWindowFrame(surface: surface, finish: finish, navigationTitles: titles)
            let window = frame.makeWindow(title: english ? "General" : "通用")
            defer { window.close() }
            // Capture whole pages even when the display would scroll the last few points.
            frame.maximumContentHeight = 4000
            let pages: [(String, TESettingsSection)] = [("general", TEGeneralSection(editor: editor, finish: finish)),
                                                         ("appearance", TEAppearanceSection(editor: editor, finish: finish)),
                                                         ("quotabar", TEQuotaBarSection(editor: editor, finish: finish)),
                                                         ("about", TEAboutSection(editor: editor, finish: finish, readPath: { [] })),
                                                         ("diagnostics", TEDiagnosticsSection(editor: editor, finish: finish)),
                                                         ("privacy", TEPrivacySection(editor: editor, finish: finish, measureCache: { 12_400_000 }))]
            let logins = try await loginPages(finish, language)
            for (name, section) in pages + logins {
                let selected = "section-" + (name == "quotabar" ? "widget" : name == "diagnostics" ? "diag" : name.hasPrefix("general") ? "general" : name)
                frame.selectSection(selected)
                window.title = try XCTUnwrap(titles[selected])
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
                let content = frame.bodyView.convert(frame.bodyView.bounds, to: frame)
                XCTAssertEqual(content.minX, 164, "the sidebar includes the divider")
                XCTAssertEqual(content.minX + 20, 184, "the content column starts at 184")
                window.displayIfNeeded()
                let chrome = try XCTUnwrap(window.contentView?.superview)
                var bounds: NSRect { chrome.bounds }
                XCTAssertEqual(window.frame.height, 580, accuracy: 0.5, name)
                func capture(_ stem: String) throws {
                    let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(bounds.width * 2),
                        pixelsHigh: Int(bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                        colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
                    bitmap.size = bounds.size
                    chrome.cacheDisplay(in: bounds, to: bitmap)
                    try XCTUnwrap(bitmap.representation(using: .png, properties: [:])).write(to: out.appendingPathComponent(stem + (english ? "-en-" : "-") + finish.rawValue + ".png"))
                }
                if name == "general" {
                    let states: [(String, SettingsUpdateState)] = [("latest", .current), ("available", .available),
                        ("checking", .checking), ("not-checked", .notChecked), ("failed", .failed), ("unavailable", .unavailable), ("off", .notChecked)]
                    // #3387: each picture holds the state it is named for. A kept offer would turn "not checked" and
                    // "off" into "available", and a saved check date would stand where "not checked" is said.
                    var pictured = Set<[String]>()
                    for (label, state) in states where !english || label == "latest" {
                        context.availableUpdateVersion = label == "available" ? "1.0.0-beta.5" : nil
                        if label == "not-checked" { context.lastUpdateCheckDate = nil }
                        if label == "off" {
                            context.lastUpdateCheckDate = Calendar.current.date(byAdding: .day, value: -6, to: Date())
                            try await editor.store.update { $0.automaticUpdates = false }
                            await editor.reload()
                        }
                        context.updateState = state
                        context.capabilities.updateServiceAvailable = label != "unavailable"
                        editor.update(context: context)
                        section.page.layoutSubtreeIfNeeded()
                        frame.setBodyHeight(section.page.contentHeight, reduceMotion: true)
                        frame.layoutSubtreeIfNeeded()
                        let button = try XCTUnwrap(section.page.controls.compactMap { $0 as? NSButton }.first { $0.action == NSSelectorFromString("checkForUpdates") })
                        XCTAssertEqual(button.isEnabled, label != "checking" && label != "unavailable", label)
                        XCTAssertEqual(window.frame.height, 580, accuracy: 0.5, label)
                        let words = section.page.subviews.compactMap { ($0 as? NSTextField)?.stringValue }
                        XCTAssertTrue(pictured.insert(words).inserted, "about-\(label) says the same as an earlier picture")
                        if label == "not-checked" { XCTAssertTrue(words.contains("尚未检查"), "\(words)") }
                        if label == "off" { XCTAssertTrue(words.contains { $0.hasPrefix("自动检查已关") }, "\(words)") }
                        try capture("general-" + label)
                    }
                    editor.update(context: context)
                }
                if name == "diagnostics" {
                    try capture("diagnostics-waiting")
                    let initial = context.subscriptions
                    context.subscriptions = [
                        initial[0],
                        // #3387: both languages picture the same data, a refused Keychain item with its failed refresh.
                        .init(id: "claude", name: .init("Claude Code", "Claude Code"), vendor: "claude",
                              source: .unavailable, cause: .words("keychain_denied", tool: "claude"),
                              tool: "claude", readRoute: .savedLoginApi, observedAt: time(12)),
                        initial[1],
                        .init(id: "antigravity", name: .init("Antigravity", "Antigravity"), vendor: "antigravity", source: .fresh,
                              tool: "antigravity", readRoute: .runtimeRpc, observedAt: time(40)),
                        .init(id: "deepseek", name: .init("DeepSeek", "DeepSeek"), vendor: "deepseek", source: .fresh,
                              tool: "deepseek", readRoute: .apiKeyApi, observedAt: time(39), payAsYouGo: true),
                        initial[2],
                    ]
                    context.refreshHistory = [
                        .init(relativeTime: "10:07", scope: "ZCode", outcome: "读不到", reason: "login_expired"),
                        .init(relativeTime: "10:40", scope: "Antigravity", outcome: "正常", reason: ""),
                        .init(relativeTime: "10:41", scope: "Claude Code", outcome: "读不到", reason: "keychain_denied"),
                        .init(relativeTime: "10:41", scope: "Codex", outcome: "正常", reason: ""),
                    ]
                    try await editor.store.update { $0.subscriptions.hiddenIDs.insert("kimi") }
                    let samples = context.refreshHistory
                    context.refreshHistory = nil
                    editor.update(context: context)
                    await editor.reload()
                    section.page.layoutSubtreeIfNeeded()
                    frame.setBodyHeight(section.page.contentHeight, reduceMotion: true)
                    frame.layoutSubtreeIfNeeded()
                    XCTAssertEqual(window.frame.height, 580, accuracy: 0.5)
                    try capture("diagnostics-no-history")
                    context.refreshHistory = samples
                    editor.update(context: context)
                    await editor.reload()
                    section.page.layoutSubtreeIfNeeded()
                    frame.setBodyHeight(section.page.contentHeight, reduceMotion: true)
                    frame.layoutSubtreeIfNeeded()
                    XCTAssertEqual(window.frame.height, 580, accuracy: 0.5)
                }
                try capture(name)
                if name == "general" {
                    let chord = try XCTUnwrap(editor.snapshot?.preferences.openShortcut)
                    var refused = context
                    refused.shortcutObservations = [.init(action: .openCockpit, chord: chord, registration: .denied)]
                    editor.update(context: refused)
                    section.page.layoutSubtreeIfNeeded()
                    frame.setBodyHeight(section.page.contentHeight, reduceMotion: true)
                    frame.layoutSubtreeIfNeeded()
                    try capture("general-refused")
                    editor.update(context: context)
                    section.page.layoutSubtreeIfNeeded()
                    frame.setBodyHeight(section.page.contentHeight, reduceMotion: true)
                    frame.layoutSubtreeIfNeeded()
                }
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
        try capturePausedRows(to: out, surface: surface, panes: panes)
        for finish in TEWindowFrame.Finish.allCases {
            app.appearance = NSAppearance(named: finish == .black ? .darkAqua : .aqua)
            for language in SettingsLanguage.allCases {
                try await checkZCodeConnection(language, finish: finish, out: out)
            }
        }
        try captureRetryAnswers(to: out, surface: surface, panes: panes)
        // #3291: the Deck, Glance and floating widget with their shadow panels, which no other hosted picture holds.
        try await TEBodyShadowPictures.write(to: out)
        try await TERetryAnswerNativePictures.write(to: out)
    }

    /// #3001: the Subscriptions rows of paused tools as the new window draws them. This test is the one opt-in capture a
    /// pull request runs from its own head (design-captures id 2404-te-settings-pages).
    private func capturePausedRows(to out: URL, surface: TELayout.Surface, panes: [String: String]) throws {
        let paused = [("kiro", "Kiro", "not_signed_in"), ("cursor", "Cursor", "network"), ("copilot", "GitHub Copilot", "closed")]
        let subscriptions = paused.map { item in
            SettingsSubscription(id: item.0, name: .init(item.1, item.1), vendor: item.0, source: .unavailable, isUnstable: true,
                                 cause: .words("never_read", tool: item.0, lastCause: item.2), tool: item.0)
        }
        try captureRows(subscriptions, notices: [:], name: "subscriptions-paused", to: out,
                        surface: surface, panes: panes)
    }

    /// The stale subscription of the retry rows. Its last successful read predates the admitted retry.
    private func retryingReading() throws -> (subscription: SettingsSubscription, notice: RetryNotice) {
        let observed = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-25T13:05:07Z"))
        let subscription = SettingsSubscription(id: "codex", name: .init("Codex", "Codex"), vendor: "openai",
                                                source: .stale, cause: .words("timeout"), tool: "codex",
                                                readRoute: .runtimeRpc, observedAt: observed)
        let admitted = try WireRefreshScheduled(scope: "codex.runtime_usage", at: .init("2026-12-25T14:05:07Z"))
        return (subscription, try XCTUnwrap(RetryNotice.reply([admitted], tool: subscription.tool)))
    }

    /// #3344 and #3410: a scheduled read, no reply, and a retry in progress on a stale subscription.
    private func captureRetryAnswers(to out: URL, surface: TELayout.Surface, panes: [String: String]) throws {
        var subscriptions = [("kiro", "Kiro"), ("cursor", "Cursor")].map { item in
            SettingsSubscription(id: item.0, name: .init(item.1, item.1), vendor: item.0, source: .unavailable, cause: .words("rpc_error", tool: item.0), tool: item.0)
        }
        let waiting = try WireRefreshScheduled(scope: "kiro.runtime_usage", at: .init("2026-12-25T14:05:07Z"), disabledReason: .cooldown)
        let answer = try XCTUnwrap(RetryNotice.reply([waiting], tool: "kiro", timeZone: try XCTUnwrap(TimeZone(identifier: "UTC"))))
        let reading = try retryingReading()
        subscriptions.append(reading.subscription)
        try captureRows(subscriptions, notices: ["kiro": answer.text, "cursor": RetryNotice.unanswered.text,
                                                 reading.subscription.id: reading.notice.text], name: "subscriptions-retry",
                        to: out, surface: surface, panes: panes)
        // #3344: the six notes of a press the app still holds, one on a row each.
        let tools = [("kiro", "Kiro"), ("cursor", "Cursor"), ("copilot", "GitHub Copilot"), ("codex", "Codex"), ("claude", "Claude"),
                     ("antigravity", "Antigravity")]
        XCTAssertEqual(tools.count, RetryNotice.Wait.allCases.count)
        let waits = zip(tools, RetryNotice.Wait.allCases).map { ($0.0.0, RetryNotice.waiting($0.1).text) }
        try captureRows(tools.map { item in
            SettingsSubscription(id: item.0, name: .init(item.1, item.1), vendor: item.0, source: .unavailable, cause: .words("rpc_error", tool: item.0), tool: item.0)
        }, notices: Dictionary(uniqueKeysWithValues: waits), name: "subscriptions-retry-held", to: out, surface: surface, panes: panes)
    }

    /// The rows at the new window's one column width, in both finishes and both languages, with the app's maker marks.
    /// The former window's grid rows, which could be narrower and cut names, are not pictured: the app opens only the
    /// new window (#3387).
    private func captureRows(_ subscriptions: [SettingsSubscription], notices: [String: SettingsText], name: String, to out: URL,
                             surface: TELayout.Surface, panes: [String: String]) throws {
        let model = SubscriptionRowModel.build(subscriptions: subscriptions, orderedIDs: subscriptions.map(\.id), hiddenIDs: [], tools: [],
                                               facts: [:], isReading: { _ in true }, name: { .init($0, $0) })
        for item in subscriptions { XCTAssertNotNil(ScopeConsentMarks.image(for: item.id), "the picture shows the maker mark of \(item.id)") }
        func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
        for (finish, language) in TEWindowFrame.Finish.allCases.flatMap({ [($0, SettingsLanguage.english), ($0, .chinese)] }) {
            NSApplication.shared.appearance = NSAppearance(named: finish == .black ? .darkAqua : .aqua)
            var titles = [String: String]()
            for (key, id) in panes {
                titles["section-" + key] = SettingsStructure.te.panes.first { $0.id == id }?.title.value(language)
            }
            let title = try XCTUnwrap(titles["section-subs"])
            let frame = TEWindowFrame(surface: surface, finish: finish, navigationTitles: titles)
            let window = frame.makeWindow(title: title)
            defer { window.close() }
            frame.maximumContentHeight = 4000
            frame.selectSection("section-subs")
            let view = SubscriptionRowsView(.init(model: model, language: language,
                mark: { SettingsScopeConsentView.markView($0, image: ScopeConsentMarks.image(for: $0)) }, toolName: { _ in .init("", "") },
                lockedReason: { id in subscriptions.first { $0.id == id }?.persistenceDisabledReason }, canMutate: true, canSave: true,
                canResetOrder: false, fixAvailable: { _ in true }, notInstalledExpanded: false, notices: notices, handlers: .init(),
                highlightedID: nil, look: TEHostedLook(finish: finish), mayRead: { _ in true }))
            let pane = SettingsHostedPane(width: 432)
            pane.add(view)
            let page = TESettingsPage(finish: finish)
            page.setGroups([.init(id: "permissions", content: pane)])
            frame.layoutSubtreeIfNeeded()
            page.frame = frame.bodyView.bounds
            page.autoresizingMask = [.width, .height]
            frame.bodyView.addSubview(page)
            // A status line's height follows the width the first pass gives it.
            for _ in 0..<2 { page.invalidateRowSizes(); page.layoutSubtreeIfNeeded() }
            frame.setBodyHeight(page.contentHeight, reduceMotion: true)
            frame.layoutSubtreeIfNeeded(); page.layoutSubtreeIfNeeded()
            window.displayIfNeeded()
            XCTAssertEqual(pane.frame.width, 432, accuracy: 0.5, "the window's one column width")
            for item in subscriptions {
                let ids = ["subscriptions.alias.locked." + item.id, "subscriptions.name." + item.id]
                let label = try XCTUnwrap(all(view).first { ids.contains($0.accessibilityIdentifier()) } as? NSControl, item.id)
                XCTAssertEqual((label as? NSButton)?.title ?? label.stringValue, item.name.value(language))
                let box = NSRect(x: 0, y: 0, width: label.bounds.width, height: 10_000)
                let needed = try XCTUnwrap(label.cell).cellSize(forBounds: box)
                XCTAssertLessThanOrEqual(needed.height, label.bounds.height + 1, "cut off: \(item.id)")
                let quotaID = "subscriptions.cap.quota." + item.id
                let quota = try XCTUnwrap(all(view).first { $0.accessibilityIdentifier() == quotaID } as? NSStackView, quotaID)
                let word = try XCTUnwrap(quota.arrangedSubviews.last as? NSTextField, quotaID)
                let neededWidth = try XCTUnwrap(word.cell).cellSize.width
                XCTAssertLessThanOrEqual(neededWidth, word.bounds.width + 0.5, "cut off: \(quotaID) \(word.stringValue)")
                if name == "subscriptions-retry", item.id == "codex" {
                    XCTAssertEqual(word.stringValue, language == .english ? "Old reading" : "读数过期")
                }
                if let notice = notices[item.id] {
                    let field = try XCTUnwrap(all(view).first { $0.accessibilityIdentifier() == "subscriptions.notice." + item.id } as? NSTextField)
                    XCTAssertEqual(field.stringValue, notice.value(language))
                    XCTAssertNotNil(all(view).first { $0.accessibilityIdentifier() == "subscriptions.fix." + item.id })
                }
            }
            // #3344: a note shows whole, inside its row and clear of the row's buttons and switch.
            for (id, note) in notices {
                let field = try XCTUnwrap(all(view).first { $0.accessibilityIdentifier() == "subscriptions.notice." + id } as? NSTextField, id)
                let row = try XCTUnwrap(all(view).first { $0.accessibilityIdentifier() == "subscriptions.row." + id }, id)
                let cell = try XCTUnwrap(field.cell)
                XCTAssertEqual(field.stringValue, note.value(language))
                let needed = cell.cellSize(forBounds: NSRect(x: 0, y: 0, width: field.bounds.width, height: 10_000))
                XCTAssertLessThanOrEqual(needed.height, field.bounds.height + 1, "cut off: \(field.stringValue)")
                let box = view.convert(field.alignmentRect(forFrame: field.frame), from: field.superview)
                let bounds = view.convert(row.alignmentRect(forFrame: row.frame), from: row.superview)
                XCTAssertTrue(bounds.insetBy(dx: -0.5, dy: -0.5).contains(box), "outside its row: \(field.stringValue)")
                for control in all(row) where control is NSControl && !(control is NSTextField) && !control.isHiddenOrHasHiddenAncestor {
                    let other = view.convert(control.alignmentRect(forFrame: control.frame), from: control.superview)
                    XCTAssertFalse(box.insetBy(dx: 0.5, dy: 0.5).intersects(other), "covers a control: \(field.stringValue)")
                }
            }
            let locale = language == .english ? "en" : "zh"
            let suffix = notices.isEmpty ? "\(locale)-\(finish.rawValue)" : "\(finish.rawValue)-\(locale)"
            try writePicture(window, to: out, name: "\(name)-\(suffix)")
        }
    }

    private func writePicture(_ window: NSWindow, to out: URL, name: String) throws {
        window.displayIfNeeded()
        let chrome = try XCTUnwrap(window.contentView?.superview)
        let bounds = chrome.bounds
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(bounds.width * 2),
            pixelsHigh: Int(bounds.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.size = bounds.size
        chrome.cacheDisplay(in: bounds, to: bitmap)
        try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
            .write(to: out.appendingPathComponent("\(name).png"))
    }
}
