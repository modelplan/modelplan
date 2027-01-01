// SPDX-License-Identifier: MIT
import ModelPlanWire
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
