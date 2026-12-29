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
}
