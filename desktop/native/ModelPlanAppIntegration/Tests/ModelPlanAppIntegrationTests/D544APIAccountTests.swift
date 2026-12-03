// SPDX-License-Identifier: MIT
import Foundation
import XCTest
import ModelPlanDock
import ModelPlanWire
import ModelPlanEngineClient
import ModelPlanEngineStore
@testable import ModelPlanAppIntegration

/// D544: a pay-as-you-go API account (DeepSeek) shows its balance against a basis (default: the observed baseline,
/// Pulse BalanceBasis.sinceTopUp), never a quota window or a reset. Fed with the Go producer's golden captures.
@MainActor final class D544APIAccountTests: XCTestCase {
    private let now = ISO8601DateFormatter().date(from: "2026-12-03T05:20:00Z")!

    /// Pulse BalanceRing.window, in the remaining direction: finite positive denominators only, clamped to 0...1.
    func testBalanceRingFractionPerBasis() {
        let ring = APIBalanceRing.remainingFraction
        XCTAssertEqual(ring(36, .observedBaseline, nil, 60), 0.6)
        XCTAssertEqual(ring(36, .budget, 80, 60), 0.45)
        XCTAssertNil(ring(36, .balanceOnly, 80, 60), "balance only has no denominator")
        XCTAssertNil(ring(36, .observedBaseline, nil, nil), "no watched baseline yet")
        XCTAssertNil(ring(36, .observedBaseline, nil, 0), "a zero peak is an account that never had credit")
        XCTAssertNil(ring(36, .budget, .infinity, 60), "an infinite budget would make NaN")
        XCTAssertNil(ring(36, .budget, nil, 60), "no budget typed")
        XCTAssertEqual(ring(90, .budget, 80, 60), 1, "a top-up above the budget is full, not over 100%")
        XCTAssertEqual(ring(-3, .observedBaseline, nil, 60), 0, "a negative balance is empty, not below zero")
        XCTAssertEqual(APIBalanceBasis.default, .observedBaseline)
    }

    private func projected(_ file: String, basis: APIBalanceBasis = .default, budget: Double? = nil, english: Bool = false) async throws
        -> (input: DockInstrumentInput, row: DockContentRow) {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../schema/app-cli/captures/" + file).standardizedFileURL
        let rows = try WireDecoder.decode(WireSuccess<WireRowsSnapshot>.self, from: Data(contentsOf: url)).result.data
        let store = EngineStore(), source = EngineDockMenuProvider(store: store), provider = EngineDockContentProvider(source: source)
        provider.language = english ? "en" : "zh-CN"
        provider.apiBalanceBasis = { _ in (basis, budget) }
        let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
        await store.consume(.connection(.ready(context))); await store.consume(.context(context))
        await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
            consentGeneration: 7, data: rows), delivery: context), invalidRowCount: rows.projection.invalidRowCount))
        let content = provider.makeContentAndDeadline(.init(snapshot: nil, diagnostics: .init(), now: now)).content
        let input = try XCTUnwrap(content.snapshot.inputs.first)
        let row = try XCTUnwrap(content.snapshot.presentationRows[input.id])
        return (input, row)
    }

    func testObservedBaselineRingAndCardWording() async throws {
        let (input, row) = try await projected("rows-api-account.json")
        XCTAssertEqual(input.dataState, .fresh)
        XCTAssertEqual(input.windows.count, 1, "one balance ring, no quota window")
        let ring = try XCTUnwrap(input.windows.first)
        XCTAssertEqual(ring.remainingPercent, 60)
        XCTAssertNil(ring.resetsAt, "an API ring has no reset")
        XCTAssertNil(ring.durationSeconds, "and no time dots")
        XCTAssertFalse(ring.showsCardRow)
        XCTAssertEqual(ring.label, "余额占观测基准")
        let reading = try DockInstrumentProjection.evaluate(input, now: now)
        XCTAssertEqual(reading.readout, "60%")
        XCTAssertNil(reading.timeLeftFraction)
        XCTAssertNil(reading.selectedResetAt)
        XCTAssertEqual(row.plan, "API · 按量付费")
        XCTAssertTrue(row.resetTimes.isEmpty)
        let balance = try XCTUnwrap(row.additionalRows.first { $0.id == "credits" })
        XCTAssertEqual(balance.label, "余额")
        XCTAssertEqual(balance.value, "¥36.00")
        XCTAssertEqual(balance.detail, "观测基准 ¥60.00 · 剩余 60%")
        XCTAssertFalse(row.additionalRows.contains { $0.id == "usage-not-reported" }, "no subscription footnote on an API card")
        let card = try DockCardProjection.content(input: input, additionalRows: row.additionalRows, at: now)
        XCTAssertFalse(card.rows.contains { $0.id.hasPrefix("quota:") }, "the card shows the balance row, not a quota row")
    }

    /// D539 (macrev2-1464-1): the balance ring turns yellow at 50% remaining and red at 25% under the default lines,
    /// and carries no time dots or reset tick in any of the three states.
    func testBalanceRingFollowsTheDefaultWarningLines() async throws {
        for (budget, percent, expected) in [(70.0, 51.0, DockQuotaStatus.normal), (80.0, 45.0, .warning), (144.0, 25.0, .critical)] {
            let (input, _) = try await projected("rows-api-account.json", basis: .budget, budget: budget)
            XCTAssertEqual(input.windows.first?.remainingPercent, percent, "budget \(budget)")
            let reading = try DockInstrumentProjection.evaluate(input, now: now)
            XCTAssertEqual(reading.status, expected, "\(percent)% remaining")
            XCTAssertEqual(reading.outer?.status, expected)
            XCTAssertNil(reading.timeLeftFraction, "no time dots")
            XCTAssertNil(reading.selectedResetAt, "no reset tick")
        }
    }

    func testBudgetAndBalanceOnlyBases() async throws {
        let budget = try await projected("rows-api-account.json", basis: .budget, budget: 80)
        XCTAssertEqual(budget.input.windows.first?.remainingPercent, 45)
        XCTAssertEqual(budget.row.additionalRows.first { $0.id == "credits" }?.detail, "我的预算 ¥80.00 · 剩余 45%")
        let only = try await projected("rows-api-account.json", basis: .balanceOnly, english: true)
        XCTAssertTrue(only.input.windows.isEmpty)
        XCTAssertEqual(try DockInstrumentProjection.evaluate(only.input, now: now).readout, "CN¥36.00", "the ring shows the money itself")
        XCTAssertEqual(only.row.additionalRows.first { $0.id == "credits" }?.detail, "")
        XCTAssertEqual(only.row.plan, "API · Pay as you go")
    }

    /// An older engine (no apiAccountsV1) sends no kind and no baseline: the account reads as the balance-only account
    /// it was before D544, with the D228 footnote and no ring.
    func testLegacyReplyShowsTheAccountAsBefore() async throws {
        let (input, row) = try await projected("rows-api-account-legacy.json")
        XCTAssertTrue(input.windows.isEmpty)
        XCTAssertNil(input.balanceReadout)
        XCTAssertEqual(try DockInstrumentProjection.evaluate(input, now: now).readout, "--")
        XCTAssertEqual(row.plan, "")
        XCTAssertEqual(row.additionalRows.first { $0.id == "credits" }?.detail, "")
        XCTAssertTrue(row.additionalRows.contains { $0.id == "usage-not-reported" })
    }
}
