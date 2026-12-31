// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanWire
import XCTest
@testable import ModelPlanSettings

/// The engine's own words of every cause and tool, as the Go test writes them (desktop/tests/shared/cause-words.json).
/// A test never words a cause itself.
struct CauseWords: Decodable {
    struct Both: Decodable { let en: String; let zh: String; var text: SettingsText { .init(en, zh) } }
    struct Entry: Decodable {
        let tools: [String]; let code: String; let `class`: String; let text: Both; let nextStep: Both; let paused: Both
        var cause: ReaderCause { .init(code: code, kind: RowsClass(rawValue: `class`), reason: text.text, nextStep: nextStep.text) }
    }
    let causes: [Entry]
    /// What differs when a tool that also has a sign-in was read with a key (#4290).
    let keyRouteCauses: [Entry]

    static var entries: [Entry] { table?.causes ?? [] }
    static var keyRouteEntries: [Entry] { table?.keyRouteCauses ?? [] }
    private static let table: CauseWords? = {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../tests/shared/cause-words.json").standardizedFileURL
        guard let value = try? JSONDecoder().decode(CauseWords.self, from: Data(contentsOf: url)) else {
            XCTFail("no words at \(url.path)"); return nil
        }
        return value
    }()
    static func of(_ tool: String) -> [Entry] { entries.filter { $0.tools.contains(tool) } }
}

extension ReaderCause {
    /// What the engine says about `code` for `tool`. For `never_read`, `lastCause` is how the last read ended.
    static func words(_ code: String, tool: String = "codex", lastCause: String? = nil) -> ReaderCause {
        if code == "never_read" {
            let last = lastCause.flatMap { last in CauseWords.of(tool).first { $0.code == last } }
            return .init(code: code, kind: .notApplicable,
                         reason: last?.paused.text ?? .init("Never read successfully; automatic reading is paused. No subscription any more?",
                                                            "从未读取成功，已暂停自动读取。订阅已经停了？"),
                         nextStep: .init("Try again, or switch it off", "再试一次，或关掉"), lastCause: lastCause)
        }
        guard let entry = CauseWords.of(tool).first(where: { $0.code == code }) else {
            XCTFail("the engine has no words for \(code) of \(tool)"); return .init(code: code, reason: .init(code, code))
        }
        return entry.cause
    }
}
