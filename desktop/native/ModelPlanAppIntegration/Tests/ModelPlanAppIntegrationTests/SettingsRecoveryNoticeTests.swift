// SPDX-License-Identifier: MIT
import XCTest
import ModelPlanSettings
@testable import ModelPlanAppIntegration

/// SWIFT-03: the notice names what happened and where the original file is, in both languages.
@MainActor final class SettingsRecoveryNoticeTests: XCTestCase {
    private let folder = URL(fileURLWithPath: "/Users/x/Library/Application Support/ModelPlan", isDirectory: true)

    func testRestoredNoticeNamesTheBackupAndRevealsIt() {
        let backup = folder.appendingPathComponent("settings.damaged-20261214T120000Z-1a2b3c4d.json")
        let recovery = FoundationPreferenceRecovery(backup: backup, failure: .unsupportedSchema)
        let english = SettingsRecoveryNotice.message(recovery, original: folder.appendingPathComponent("settings.json"), language: .english)
        XCTAssertEqual(english.title, "Settings were reset to defaults")
        XCTAssertTrue(english.body.contains("“settings.damaged-20261214T120000Z-1a2b3c4d.json”"))
        XCTAssertTrue(english.body.contains(folder.path))
        XCTAssertEqual(english.reveal, backup); XCTAssertEqual(english.revealTitle, "Show in Finder")
        let chinese = SettingsRecoveryNotice.message(recovery, original: folder.appendingPathComponent("settings.json"), language: .chinese)
        XCTAssertEqual(chinese.title, "设置已恢复为默认"); XCTAssertEqual(chinese.ok, "好")
        XCTAssertTrue(chinese.body.contains("settings.damaged-20261214T120000Z-1a2b3c4d.json"))
    }

    func testReadOnlyNoticeSaysChangesAreNotSavedAndTheOriginalIsUnchanged() {
        let original = folder.appendingPathComponent("settings.json")
        let recovery = FoundationPreferenceRecovery(backup: nil, failure: .unreadable)
        let english = SettingsRecoveryNotice.message(recovery, original: original, language: .english)
        XCTAssertTrue(english.body.contains("changes won’t be saved")); XCTAssertTrue(english.body.contains(original.path))
        XCTAssertEqual(english.reveal, original)
        let chinese = SettingsRecoveryNotice.message(recovery, original: original, language: .chinese)
        XCTAssertTrue(chinese.body.contains("改动不会保存"))
    }
}
