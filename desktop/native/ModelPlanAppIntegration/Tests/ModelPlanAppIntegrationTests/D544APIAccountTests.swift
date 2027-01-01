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

    /// The same engine-generated provider payloads used by the cockpit audit must
    /// survive the native decoder, rows delivery, and the widget's card projection.
    func testProviderContractWidgetCards() async throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../desktop/tests/shared/provider-surfaces.json").standardizedFileURL
        let fixtures = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: [String: Any]])
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-11-04T12:00:00Z"))
        let quotaCases = fixtures.keys.filter { $0.hasSuffix("-quota-only") }.sorted()
        XCTAssertFalse(quotaCases.isEmpty)
        for id in quotaCases {
            let raw = try XCTUnwrap(fixtures[id]?["display"])
            let wire = try WireDecoder.decode(WireCockpitData.self, from: JSONSerialization.data(withJSONObject: raw))
            XCTAssertEqual(wire.projection.invalidRowCount, 0, id)
            let rows = try WireRowsSnapshot(sequence: 1, projection: wire.projection)
            let store = EngineStore(), source = EngineDockMenuProvider(store: store)
            let provider = EngineDockContentProvider(source: source)
            provider.language = "en"
            let context = EngineDeliveryContext(sessionID: "synthetic", floor: .init(storeEpoch: "synthetic", generation: 1), revision: 1)
            await store.consume(.connection(.ready(context))); await store.consume(.context(context))
            await store.consume(.rowsChanged(.init(envelope: try .init(sessionId: context.sessionID, storeEpoch: context.floor.storeEpoch,
                consentGeneration: 7, data: rows), delivery: context), invalidRowCount: rows.projection.invalidRowCount))
            let content = provider.makeContent(.init(snapshot: nil, diagnostics: .init(), now: now))
            let input = try XCTUnwrap(content.snapshot.inputs.first, id)
            let row = try XCTUnwrap(content.snapshot.presentationRows[input.id], id)
            let card = try DockCardProjection.content(input: input, additionalRows: row.additionalRows, at: now)
            if id == "deepseek-quota-only" {
                XCTAssertTrue(card.rows.contains { $0.id == "credits" && $0.value.contains("60") }, id)
            } else {
                XCTAssertTrue(card.rows.contains { $0.value == "60%" }, id)
            }
        }
    }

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
        let content = try await pass(file, basis: basis, budget: budget, english: english, at: now).content
        let input = try XCTUnwrap(content.snapshot.inputs.first)
        let row = try XCTUnwrap(content.snapshot.presentationRows[input.id])
        return (input, row)
    }

    /// One Provider pass: the content and the window proofs it issues for it.
    private func pass(_ file: String, basis: APIBalanceBasis, budget: Double?, english: Bool, at: Date) async throws
        -> EngineContentAndDeadline {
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
        return provider.makeContentAndDeadline(.init(snapshot: nil, diagnostics: .init(), now: at))
    }

    /// #4370: the host keeps only the windows the Provider has proved. The balance ring had no proof, so a current
    /// account with a starting balance or a budget lost its ring and read "Reading unavailable".
    func testTheHostKeepsTheBalanceRingOfACurrentAccount() async throws {
        let expired = now.addingTimeInterval(3600)
        let cases: [(APIBalanceBasis, Double?, Date, Double?)] = [
            (.observedBaseline, nil, now, 60), (.budget, 80, now, 45), (.balanceOnly, nil, now, nil),
            (.observedBaseline, nil, expired, nil)]
        for (basis, budget, at, percent) in cases {
            let pair = try await pass("rows-api-account.json", basis: basis, budget: budget, english: true, at: at)
            let proofs = pair.verifiedWindows.map {
                HostVerifiedWindowFact(memberID: $0.memberID, windowID: $0.windowID, remainingPercent: $0.remainingPercent,
                                       resetsAt: $0.resetsAt, issuedAt: $0.issuedAt, until: $0.until)
            }
            let shown = try HostVerifiedWindowAdapter.apply(pair.content, proofs: proofs, now: at, sourceToken: 1,
                                                            sourceIsCurrent: { _ in true })
            let input = try XCTUnwrap(shown.snapshot.inputs.first)
            XCTAssertEqual(input.windows.first?.remainingPercent, percent, "\(basis) at \(at)")
            let row = try XCTUnwrap(shown.snapshot.presentationRows[input.id])
            XCTAssertNotEqual(row.reason, "Reading unavailable", "\(basis) at \(at)")
            if at == now { XCTAssertEqual(row.cardReadingState, .ok, "\(basis)") }
        }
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
        XCTAssertEqual(ring.label, "余额占起始余额")
        let reading = try DockInstrumentProjection.evaluate(input, now: now)
        XCTAssertEqual(reading.readout, "60%")
        XCTAssertNil(reading.timeLeftFraction)
        XCTAssertNil(reading.selectedResetAt)
        XCTAssertEqual(row.plan, "API · 按量付费")
        XCTAssertTrue(row.resetTimes.isEmpty)
        let balance = try XCTUnwrap(row.additionalRows.first { $0.id == "credits" })
        XCTAssertEqual(balance.label, "余额")
        XCTAssertEqual(balance.value, "¥36.00")
        XCTAssertEqual(balance.detail, "起始余额 ¥60.00 · 剩余 60%")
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
        XCTAssertEqual(try DockInstrumentProjection.evaluate(only.input, now: now).readout, "¥36.00", "the ring shows the money itself")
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
