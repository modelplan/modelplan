// SPDX-License-Identifier: MIT
@testable import ModelPlanWire
import XCTest

final class DisplayMessageTests: XCTestCase {
    func testNamedLabelsAreUsedOnceAndMissingArgumentsStayMissing() throws {
        let tools = try RowsText(en: "Tool {action}", zh: "工具")
        let action = try RowsText(en: "Sign in", zh: "登录")
        let message = try WireDisplayMessage(key: .summaryAction, args: .init(tools: tools, action: action))
        XCTAssertEqual(message.resolvedText?.en, "Tool {action}: Sign in")
        XCTAssertEqual(message.resolvedText?.zh, "工具：登录")
        let missing = try WireDisplayMessage(key: .summaryAction, args: .init(tools: tools))
        XCTAssertNil(missing.resolvedText)
        let newer = try WireDisplayMessage(key: .unknown("summary.new"), args: .init())
        XCTAssertNil(newer.resolvedText)
    }

    func testNestedCatalogueInBothSwiftPMBundleLayouts() throws {
        let manager = FileManager.default
        let root = manager.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? manager.removeItem(at: root) }
        let pairs = [
            "glance.extraReset": ["en": " extra reset ", "zh-CN": " 额外重置"],
            "summary.readersOff": ["en": "Reading is off", "zh-CN": "读取已关闭"],
        ]
        for folder in ["messages", "Contents/Resources/messages"] {
            let bundle = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
            let first = bundle.appendingPathComponent("Contents/Resources/messages", isDirectory: true)
            try manager.createDirectory(at: first, withIntermediateDirectories: true)
            XCTAssertThrowsError(try WireCatalogue.loadMessages(in: bundle))
            let directory = bundle.appendingPathComponent(folder, isDirectory: true)
            for (key, pair) in pairs {
                let area = key.components(separatedBy: ".")[0]
                let page = directory.appendingPathComponent(area, isDirectory: true)
                try manager.createDirectory(at: page, withIntermediateDirectories: true)
                try JSONEncoder().encode(pair).write(to: page.appendingPathComponent(key + ".json"))
            }
            XCTAssertEqual(try WireCatalogue.loadMessages(in: bundle), pairs, folder)
            let invalid = directory.appendingPathComponent("summary", isDirectory: true)
                .appendingPathComponent("summary.readersOff.json")
            try JSONEncoder().encode(["en": "Reading is off", "zh-CN": " "]).write(to: invalid)
            XCTAssertThrowsError(try WireCatalogue.loadMessages(in: bundle))
        }
    }

    func testReadersOffComesFromTheCatalogueWithItsFallback() throws {
        for (locale, text) in [("en", "Reading is off"), ("en-GB", "Reading is off"), ("zh-CN", "读取已关闭"),
                               ("fr-CA", "Reading is off"), ("", "Reading is off")] {
            XCTAssertEqual(WireCatalogue.sentence("summary.readersOff", locale: locale)!, text, locale)
        }
        XCTAssertNil(WireCatalogue.sentence("summary.new", locale: "en"), "never a bare key")
    }

    func testASummaryIsNeverEmptyAcrossVersions() throws {
        func summary(_ code: String) throws -> RowsRowsSummary {
            let text = #"{"en":"Delivered","zh":"已送达"}"#
            return try JSONDecoder().decode(RowsRowsSummary.self, from: Data(
                #"{"state":"readers_off","reason":{"code":"\#(code)","text":\#(text)},"text":\#(text),"nextStep":null}"#.utf8))
        }
        // An older engine sends its own words with the code: the catalogue has the sentence.
        XCTAssertEqual(try summary("readers_off").sentence(locale: "zh-CN"), "读取已关闭")
        // A newer engine sends a code this build does not know: the delivered text is shown.
        let newer = try summary("readers_off_by_policy")
        XCTAssertNil(newer.sentence(locale: "en"))
        XCTAssertEqual(newer.text.en, "Delivered")
        // The cockpit reply carries the key; its text pair falls back to the delivered one.
        XCTAssertNil(try WireDisplayMessage(key: .summaryReadersOff, args: .init()).resolvedText)
    }
}
