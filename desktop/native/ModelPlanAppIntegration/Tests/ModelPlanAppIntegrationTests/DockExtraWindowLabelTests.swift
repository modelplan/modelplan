// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanWire
import ModelPlanSettings
@_spi(DockResourceChecks) import ModelPlanDock
@testable import ModelPlanAppIntegration

/// D417: the card's extra rows are named by what they are (MCP, Opus, Fable), never "Other", and the label shows in full.
@MainActor final class DockExtraWindowLabelTests: XCTestCase {
    func testExtraWindowRowsTakeTheEngineShortLabel() {
        let quota = EngineDockContentProvider.rowLabel
        XCTAssertEqual(quota(.monthly, "mcp", false, "MCP", false), "MCP", "the ZCode MCP allowance names itself")
        XCTAssertEqual(quota(.monthly, "mcp", false, "MCP", true), "MCP")
        XCTAssertEqual(quota(.monthly, "kiro_credits", false, "Credit", true), "Credit", "D507: Kiro's credits pool names itself")
        XCTAssertEqual(quota(.monthly, "kiro_agentic_requests", false, "Agent", true), "Agent", "D507: Kiro's agentic requests pool names itself")
        XCTAssertEqual(quota(.monthly, "kiro_credits", false, "积分", false), "积分")
        XCTAssertEqual(quota(.monthly, "kiro_agentic_requests", false, "智能体", false), "智能体")
        XCTAssertEqual(quota(.weekly, "other", true, "Fable", true), "Fable", "a model-only weekly window names the model")
        XCTAssertEqual(quota(.weekly, "other", true, "Opus", false), "Opus")
        XCTAssertEqual(quota(.weekly, "weekly", false, "每周", false), "每周", "a general window keeps its role heading")
        XCTAssertEqual(quota(.weekly, "claude_gpt", false, "C/GPT", false), "C/GPT", "b8-owner-1: Antigravity's Claude/GPT group names itself")
        XCTAssertEqual(quota(.weekly, "gemini_argon", false, "Argon", true), "Argon")
        XCTAssertEqual(quota(.weekly, "main", false, "Weekly", false), "每周", "Antigravity's Gemini pool is the general weekly window")
        XCTAssertEqual(quota(.session, "five_hour", false, "5 hours", true), "5h")
        XCTAssertEqual(quota(.session, "five_hour", false, "5 小时", false), "5小时")
        XCTAssertEqual(quota(.other, "other", false, "其他额度", false), "额外", "only a truly unknown window stays generic")
        XCTAssertEqual(quota(.other, "other", false, "Other limit", true), "Extra")
    }

    /// #2988: two names the engine had to number stay apart in the card's column.
    func testNumberedWindowNamesKeepTheirNumber() {
        let quota = EngineDockContentProvider.rowLabel
        XCTAssertEqual(quota(.other, "other", false, "Other limit 1", true), "Extra 1")
        XCTAssertEqual(quota(.other, "other", false, "Other limit 2", true), "Extra 2")
        XCTAssertEqual(quota(.weekly, "reserve", false, "每周 2", false), "额外 2")
        XCTAssertEqual(quota(.session, "main", true, "5 小时 2", false), "额外 2")
        XCTAssertEqual(quota(.session, "main", false, "5 hours", true), "5h")
    }

    /// #2988: the used-up line never doubles 额.
    func testUsedUpLineNeverDoublesQuota() {
        XCTAssertEqual(EngineRowsText.quotaUsedUp(period: .other, label: "其他额度", resetMinutes: nil).chinese, "其他额度已用完")
        XCTAssertEqual(EngineRowsText.quotaUsedUp(period: .other, label: "其他额度 2", resetMinutes: nil).chinese, "其他额度 2已用完")
        XCTAssertEqual(EngineRowsText.quotaUsedUp(period: .week, label: "每周", resetMinutes: nil).chinese, "每周额度已用完")
    }

    private func fields(in view: NSView) -> [NSTextField] {
        var found: [NSTextField] = []
        if let field = view as? NSTextField { found.append(field) }
        for sub in view.subviews { found += fields(in: sub) }
        return found
    }

    /// The label column is capped at the style's fixed first column; the widest names must fit inside it, unclipped.
    func testShortLabelsFitTheNarrowestLabelColumnUnclipped() throws {
        var style = DockCardStyle()
        style.width = 240
        let font: NSFont = style.readoutSmallFont ?? .monospacedSystemFont(ofSize: style.smallFontSize, weight: .regular)
        let names = ["MCP", "Opus", "Sonnet", "Fable", "Flash", "Pro", "C/GPT", "Argon", "Credit", "Agent", "积分", "智能体"]
        for name in names {
            XCTAssertLessThanOrEqual(name.count, 6)
            let width = ceil((name as NSString).size(withAttributes: [.font: font]).width)
            XCTAssertLessThanOrEqual(width, style.columns[0], "\(name) fits the label column")
        }
        let rows = names.enumerated().map { index, name in
            DockCardRow(id: "q\(index)", kind: .extraQuota, label: name, value: "40%", fillFraction: .some(0.4), tone: .unknown)
        }
        let card = DockCardView(frame: .zero)
        try card.apply(DockCardContent(subscriptionID: "0123456789abcdef", name: "Synthetic", plan: "", sourceAndAge: "", rows: rows), style: style)
        for name in names {
            let field = try XCTUnwrap(fields(in: card).first { $0.stringValue == name }, "\(name) is drawn")
            let natural = ceil((name as NSString).size(withAttributes: [.font: font]).width)
            XCTAssertGreaterThanOrEqual(field.frame.width + 0.5, natural, "\(name) is not clipped")
        }
        card.dispose()
    }
}
