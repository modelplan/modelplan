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
        XCTAssertEqual(row.status, SettingsText("No API key found on this Mac", "本机未找到 API 密钥"))
        XCTAssertEqual(row.fix?.target, .addKey)
        XCTAssertFalse(row.needsAttention)
        // Without the key area nothing is offered that could not be done.
        XCTAssertNil(build(keys: false).notInstalled.first?.fix)
    }

    func testAMissingRefusedOrUnreadableKeyOffersTheKeyField() {
        for code in ["key_missing", "saved_key_refused", "keychain_not_found"] {
            XCTAssertEqual(ReaderCauseTable.rowEntry(code: code, tool: "deepseek", keyEntryAvailable: true)?.target, .addKey, code)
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
