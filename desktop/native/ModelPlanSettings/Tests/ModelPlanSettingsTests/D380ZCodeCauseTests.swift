// SPDX-License-Identifier: MIT
import XCTest
@testable import ModelPlanSettings

/// D380 and owner 11-22: ZCode's own causes (Dock card, Settings row, first run).
@MainActor final class D380ZCodeCauseTests: XCTestCase {
    private let ownerLine = "无法自动读取 ZCode 登录 · 可粘贴智谱 / Z.ai 的 API key 读取额度"

    func testUnreadableZCodeStoreOffersThePastedKeyNeverABareNotSupported() throws {
        let cause = ReaderCause.words("unsupported_login", tool: "zai")
        XCTAssertEqual(cause.settingsLine(tool: "zai").chinese, ownerLine)
        XCTAssertEqual(cause.reason.chinese + " · " + (cause.stepBesideReason?.chinese ?? ""), ownerLine, "the card has the same words on two lines")
        XCTAssertFalse(ownerLine.contains("不支持"))
        for code in ["unsupported_login", "unknown_store_format"] {
            let row = try XCTUnwrap(ReaderRowFix.entry(code: code, tool: "zai", toolName: "GLM", keyEntryAvailable: true))
            XCTAssertEqual(row.action.chinese, "粘贴密钥…")
            XCTAssertEqual(row.target, .addKey, "the action opens the D90 key field on the row")
            XCTAssertEqual(ReaderRowFix.entry(code: code, tool: "zai", toolName: "GLM", keyEntryAvailable: false)?.target, .openSettings)
        }
        XCTAssertEqual(SettingsScopeConsentView.blockLine(.unsupportedLogin, tool: "zai").chinese, ownerLine)
        // Other tools keep their own wording.
        XCTAssertNotEqual(ReaderCause.words("unsupported_login", tool: "claude").settingsLine(tool: "claude").chinese, ownerLine)
    }
    func testKeyConsoleLinksByRegion() {
        XCTAssertEqual(ReaderKeyRegion.global.keyConsoleURL.host, "z.ai")
        XCTAssertEqual(ReaderKeyRegion.china.keyConsoleURL.host, "bigmodel.cn")
    }
    func testKeychainCausesSayAlwaysAllowAndAllowReading() throws {
        for code in ["keychain_unset", "keychain_denied", "keychain_canceled", "keychain_confirmation_needed", "keychain_unavailable"] {
            let step = try XCTUnwrap(ReaderCause.words(code, tool: "zai").nextStep, code)
            XCTAssertTrue(step.english.contains("Always Allow"), code)
            XCTAssertTrue(step.chinese.contains("始终允许"), code)
            XCTAssertEqual(ReaderRowFix.entry(code: code, tool: "zai", keyEntryAvailable: true)?.target, .allowKeychain, code)
        }
        XCTAssertTrue(SettingsScopeConsentView.zcodeKeychainLine.english.contains("Always Allow"))
    }
}
