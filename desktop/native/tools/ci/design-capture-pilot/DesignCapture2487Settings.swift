// SPDX-License-Identifier: MIT
// #3687: the manual update results and the refresh counts of the TE Settings pages. Staged by the 2487-te-settings
// scenario beside DesignCapture2487.swift, whose capture loop it uses.
import AppKit
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanWire
import XCTest
@testable import ModelPlanAppIntegration

extension G1SettingsJourneys {
    func testHostedDesignCapture2487Settings() async throws {
        try await edgeCaptures("settings") { capture, suffix, locale, dark in
            try await manualSettings(capture, suffix: suffix, locale: locale, dark: dark)
        }
    }

    private func manualSettings(_ capture: HostedDesignCapture, suffix: String, locale: String, dark: Bool) async throws -> [[String: Any]] {
        let updater = EdgeCaptureUpdater()
        let app = try await entry(locale: locale, discoveredMembers: 3, updateService: updater,
                                  automaticUpdates: false, captureSkin: dark ? .teBlack : .teSilver)
        let editor = app.settingsHost.application.editor
        let language: SettingsLanguage = locale == "zh-CN" ? .chinese : .english
        try await editor.commit(SettingsB21Edit.language(language))
        try await editor.commit(TESurfaceEdit.appearance(dark ? .night : .day))
        app.settingsHost.opensNewWindow = true
        defer { app.settingsHost.suspend() }
        await app.settingsHost.present(paneID: "general", origin: .userInitiated)
        let window = try XCTUnwrap(app.settingsHost.window)
        let general = try XCTUnwrap(window.contentView as? TEWindowFrame)
        XCTAssertEqual(general.selectedSection, "section-general")
        XCTAssertEqual(general.finish, dark ? .black : .silver)
        window.center()
        let today = try XCTUnwrap(Calendar.current.date(bySettingHour: 10, minute: 12, second: 0, of: Date()))
        var images: [[String: Any]] = []
        let states: [SettingsUpdateState] = [.current, .failed]
        for state in states {
            updater.lastUpdateCheckDate = today
            updater.onStateChange?(state, nil)
            let result = try state == .current ? SettingsText("Up to date", "已是最新").value(language)
                : XCTUnwrap(WireCatalogue.sentence("about.updateFailed", locale: locale))
            let note = result + " · " + editor.context.updateCheckDateText(language: language, automatic: false)
            let content = try XCTUnwrap(window.contentView)
            content.layoutSubtreeIfNeeded()
            XCTAssertTrue(flatten(content).compactMap { $0 as? NSTextField }.contains { $0.stringValue == note }, note)
            let scenario = "general-automatic-off-\(state.rawValue)-\(suffix)"
            images.append(try await capture.capture(window, scenario: scenario, locale: locale, scale: 2))
        }
        // A restart retains the date and may also retain an offer, but has no result for that check.
        for offered in [false, true] {
            try await editor.store.update { $0.automaticUpdates = !offered }
            await editor.reload()
            var context = editor.context
            context.updateState = .notChecked
            context.lastUpdateCheckDate = today
            context.availableUpdateVersion = offered ? "1.0.5" : nil
            editor.update(context: context)
            general.layoutSubtreeIfNeeded()
            let attempt = language == .english ? "Update check tried today at 10:12" : "今天 10:12 试过检查更新"
            let offer = language == .english ? "Version 1.0.5 is available" : "新版本 1.0.5 可安装"
            let note = offered ? offer + " · " + attempt : attempt
            XCTAssertTrue(flatten(general).compactMap { $0 as? NSTextField }.contains { $0.stringValue == note }, note)
            let name = offered ? "general-automatic-off-offered" : "general-restart-tried"
            images.append(try await capture.capture(window, scenario: "\(name)-\(suffix)", locale: locale, scale: 2))
        }
        await app.settingsHost.present(paneID: "diagnostics", origin: .userInitiated)
        let diagnostics = try XCTUnwrap(app.settingsHost.window)
        let frame = try XCTUnwrap(diagnostics.contentView as? TEWindowFrame)
        XCTAssertEqual(frame.selectedSection, "section-diag")
        diagnostics.center()
        let skipped = EngineDockMenuApplication.MemberRefreshBatch()
        skipped.skipped(.engineUnavailable)
        skipped.skipped(.hiddenOrUnavailable)
        skipped.skipped(.changed)
        let results: [(String, SettingsText)] = [
            ("diagnostics-deck-refresh-all", .init("Refresh started: 3", "开始刷新 3 项")),
            ("diagnostics-single-refresh", .init("Refresh started: 1", "开始刷新 1 项")),
            ("diagnostics-deck-refresh-skipped", skipped.result),
        ]
        for (name, result) in results {
            var context = editor.context
            context.refreshHistory = [.init(at: today, result: result)]
            editor.update(context: context)
            frame.layoutSubtreeIfNeeded()
            let labels = flatten(frame).compactMap { $0.accessibilityLabel() }
            XCTAssertEqual(labels.filter { $0.contains(result.value(language)) }.count, 1)
            if name == "diagnostics-deck-refresh-skipped" {
                let status = try XCTUnwrap(flatten(frame).compactMap { $0 as? NSTextField }
                    .first { $0.stringValue == result.value(language) })
                XCTAssertLessThanOrEqual(try XCTUnwrap(status.cell).cellSize.width, status.bounds.width)
            }
            images.append(try await capture.capture(diagnostics, scenario: "\(name)-\(suffix)", locale: locale, scale: 2))
        }
        return images
    }
}
