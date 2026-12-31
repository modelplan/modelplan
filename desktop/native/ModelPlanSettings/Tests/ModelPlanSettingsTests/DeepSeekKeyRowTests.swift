// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanSettings

/// #3135: DeepSeek takes a pasted key like GLM. An API account has nothing to install, so its row offers the key
/// field also while nothing on this Mac detects it.
@MainActor final class DeepSeekKeyRowTests: XCTestCase {
    private func build(keys: Bool) -> SubscriptionRowModel {
        let tool = FirstRunTool(tool: "deepseek", scopes: [], routes: [], block: nil, promptsKeychain: false, detected: false)
        return SubscriptionRowModel.build(subscriptions: [], orderedIDs: [], hiddenIDs: [], tools: [tool], facts: [:],
                                          isReading: { _ in false }, keyEntryAvailable: keys,
                                          name: { SettingsScopeConsentView.toolName($0) })
    }

    func testAnUndetectedDeepSeekRowAsksForTheKey() throws {
        let row = try XCTUnwrap(build(keys: true).notInstalled.first)
        XCTAssertEqual(row.name, SettingsText("DeepSeek API", "DeepSeek API"))
        XCTAssertEqual(row.status, SettingsText("No API key in use", "尚未启用 API 密钥"))
        XCTAssertEqual(row.fix?.target, .addKey)
        XCTAssertFalse(row.needsAttention)
        // Without the key area nothing is offered that could not be done.
        XCTAssertNil(build(keys: false).notInstalled.first?.fix)
    }

    func testAMissingRefusedOrUnreadableKeyOffersTheKeyField() {
        for code in ["key_missing", "saved_key_refused", "keychain_not_found"] {
            XCTAssertEqual(ReaderRowFix.entry(code: code, tool: "deepseek", keyEntryAvailable: true)?.target, .addKey, code)
        }
    }

    /// #4292: two keys wait, so the row's button takes them away instead of asking for one more or for a retry.
    func testAnUnconfirmedSaveOffersToRemoveTheKeys() {
        for tool in ["zai", "deepseek", "opencodego"] {
            let fix = ReaderRowFix.entry(code: "key_save_unconfirmed", tool: tool, keyEntryAvailable: true)
            XCTAssertEqual(fix?.target, .addKey, tool)
            XCTAssertEqual(fix?.action, SettingsText("Remove saved keys…", "移除已存密钥…"), tool)
            XCTAssertEqual(ReaderRowFix.entry(code: "key_save_unconfirmed", tool: tool, keyEntryAvailable: false)?.target, .openSettings, tool)
        }
    }

    func testDeepSeekKeyTextsNameItsOneHost() {
        XCTAssertFalse(ReaderKeyProvider.deepseek.hasRegion)
        XCTAssertTrue(ReaderKeyProvider.deepseek.isAPIAccount)
        XCTAssertFalse(ReaderKeyProvider.zai.isAPIAccount)
        XCTAssertTrue(ReaderKeyProvider.deepseek.help.english.contains("api.deepseek.com"))
        XCTAssertTrue(ReaderKeyProvider.deepseek.help.chinese.contains("api.deepseek.com"))
    }
}
