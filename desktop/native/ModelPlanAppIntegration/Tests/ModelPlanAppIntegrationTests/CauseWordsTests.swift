// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanDock
import ModelPlanWire
import ModelPlanEngineClient
import ModelPlanEngineStore
@testable import ModelPlanSettings
@testable import ModelPlanAppIntegration

/// #3313: the hover card's half of the one test over every cause. The engine's half (the row, the Glance and the widget) is
/// cli/internal/surfaces/cause_words_test.go and the Deck's half is cause-words.test.mjs; all three read one list.
@MainActor final class CauseWordsTests: XCTestCase {
    private let now = ISO8601DateFormatter().date(from: "2026-11-16T01:00:00Z")!

    /// A kept reading of every tool of `entry`, two hours old, after a read that failed for this cause.
    /// The retry pictures draw the same rows.
    static func rows(_ entry: CauseWords.Entry, state: String = "stale",
                     reason: [String: Any] = ["code": "stale_reading", "text": ["en": "generic words", "zh": "generic words"]],
                     nextStep: [String: Any]? = nil, names: [String] = []) throws -> (snapshot: WireRowsSnapshot, refs: [String]) {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/WireRowsSnapshot.json").standardizedFileURL
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        var projection = try XCTUnwrap(root["projection"] as? [String: Any])
        let template = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        var refs: [String] = []
        projection["rows"] = try entry.tools.enumerated().map { index, tool -> [String: Any] in
            var row = template, account = try XCTUnwrap((template["accounts"] as? [[String: Any]])?.first)
            let ref = String(format: "%016x", index + 1)
            refs.append(ref)
            account["subscriptionRef"] = ref; account["accountLocator"] = ref; account["valueState"] = "retained"
            account["observedAt"] = "2026-11-15T23:00:00Z"; account["freshUntil"] = "2026-11-15T23:30:00Z"
            account["lastFailure"] = ["code": entry.code, "at": "2026-11-16T00:00:00Z", "class": entry.class,
                                      "text": ["en": entry.text.en, "zh": entry.text.zh],
                                      "nextStep": ["en": entry.nextStep.en, "zh": entry.nextStep.zh]]
            for key in ["resetCards", "quotaDisplay"] { account.removeValue(forKey: key) }
            row["id"] = tool; row["vendorKey"] = tool; row["order"] = index + 1; row["state"] = state
            row["name"] = names.indices.contains(index) ? ["en": names[index], "zh": names[index]] : ["en": "Tool \(index)", "zh": "工具 \(index)"]
            row["consent"] = "allowed"; row["surfaces"] = ["dock", "menu", "settings"]
            row["reason"] = reason
            for key in ["expiresAt", "stateAfterExpiry", "quotaDisplay", "nextStep"] { row.removeValue(forKey: key) }
            if let nextStep { row["nextStep"] = nextStep }
            row["accounts"] = [account]
            return row
        }
        projection["resetEvents"] = [[String: Any]](); projection["forecasts"] = [[String: Any]]()
        root["projection"] = projection
        let rows = try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: root))
        XCTAssertEqual(rows.projection.invalidRowCount, 0, entry.code)
        return (rows, refs)
    }

    private func content(_ rows: WireRowsSnapshot, language: SettingsLanguage) async throws -> DockContent {
        let store = EngineStore(), source = EngineDockMenuProvider(store: store), provider = EngineDockContentProvider(source: source)
        provider.language = language == .english ? "en" : "zh-CN"
        let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
            consentGeneration: 7, data: rows), delivery: context), invalidRowCount: 0))
        return provider.makeContent(.init(snapshot: nil, diagnostics: .init(), now: now))
    }

    func testTheHoverCardTheMenuAndSettingsSayWhatTheEngineSaysForEveryCause() async throws {
        XCTAssertGreaterThan(CauseWords.entries.count, 40)
        for entry in CauseWords.entries {
            for language in [SettingsLanguage.english, .chinese] {
                let (rows, refs) = try Self.rows(entry)
                let content = try await content(rows, language: language)
                let words = entry.text.text.value(language), menu = (content.menuStatusLines ?? []).joined(separator: "\n")
                XCTAssertEqual(content.snapshot.presentationRows.count, refs.count, entry.code)
                for (tool, ref) in zip(entry.tools, refs) {
                    let card = try XCTUnwrap(content.snapshot.presentationRows[ref], "\(tool) \(entry.code)")
                    XCTAssertEqual(card.reason, language == .english ? "Last good reading 2h ago · cause: \(words)" : "上次成功读取：2 小时前 · 原因：\(words)",
                                   "\(tool) \(entry.code)")
                    XCTAssertEqual(card.nextStep, entry.cause.stepBesideReason?.value(language), "\(tool) \(entry.code)")
                    XCTAssertTrue(entry.nextStep.text.value(language).hasSuffix(card.nextStep), "\(tool) \(entry.code)")
                    XCTAssertEqual(card.actionLabel, WidgetCardText.readAgain.value(language), "\(tool) \(entry.code)")
                    let row = try XCTUnwrap(content.snapshot.subscriptions.first { $0.id == ref }, "\(tool) \(entry.code)")
                    XCTAssertEqual(row.cause, entry.cause, "\(tool) \(entry.code): the class travels with the row")
                }
                XCTAssertTrue(menu.contains(words), "\(entry.code): \(menu)")
                let checked = try HostVerifiedWindowAdapter.apply(content, proofs: [], now: now, sourceToken: 1, sourceIsCurrent: { $0 == 1 })
                let step = try XCTUnwrap(entry.cause.stepBesideReason?.value(language))
                for projection in [content, checked] {
                    let lines = try XCTUnwrap(projection.menuStatusLines)
                    XCTAssertEqual(lines.count, refs.count, entry.code)
                    for line in lines {
                        XCTAssertTrue(line.hasSuffix(words + " · " + step), "\(entry.code): \(line)")
                    }
                }
                XCTAssertFalse(menu.contains("generic words"), entry.code)
            }
        }
    }

    /// The Keychain is what the user must allow now; the timeout of an older read is still beside the kept numbers.
    func testARowThatNeedsTheKeychainSaysSoAfterAnOlderFailure() async throws {
        let timeout = try XCTUnwrap(CauseWords.entries.first { $0.code == "timeout" && $0.tools.contains("claude") })
        let (rows, refs) = try Self.rows(timeout, state: "needs_keychain",
            reason: ["code": "keychain_unset", "text": ["en": "Keychain access needed", "zh": "需要钥匙串访问权限"]],
            nextStep: ["action": "open_settings_keychain", "text": ["en": "Review this tool’s Keychain access in Subscriptions.", "zh": "在订阅管理中查看该工具的钥匙串访问权限"]])
        for (language, words) in [(SettingsLanguage.english, "Keychain access needed"), (.chinese, "需要钥匙串访问权限")] {
            let content = try await content(rows, language: language)
            let menu = (content.menuStatusLines ?? []).joined(separator: "\n"), old = timeout.text.text.value(language)
            XCTAssertTrue(menu.contains(words), menu)
            XCTAssertFalse(menu.contains(old), menu)
            let step = language == .english ? "Review this tool’s Keychain access in Subscriptions." : "在订阅管理中查看该工具的钥匙串访问权限"
            XCTAssertTrue(menu.contains(words + " · " + step), menu)
            for (tool, ref) in zip(timeout.tools, refs) {
                let card = try XCTUnwrap(content.snapshot.presentationRows[ref], tool)
                XCTAssertTrue(card.reason.contains(words), "\(tool): \(card.reason)")
                XCTAssertEqual(card.nextStep, step, tool)
                XCTAssertFalse(card.reason.contains(old), "\(tool): \(card.reason)")
                let row = try XCTUnwrap(content.snapshot.subscriptions.first { $0.id == ref }, tool)
                XCTAssertEqual(row.cause?.code, "keychain_unset", tool)
            }
        }
    }
}
