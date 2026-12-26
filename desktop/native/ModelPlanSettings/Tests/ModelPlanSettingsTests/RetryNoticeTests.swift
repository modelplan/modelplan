// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanEngineClient
import ModelPlanWire
import XCTest
@testable import ModelPlanSettings

/// #3344: a press of "Retry" gets a read, or the row says at once why not and when.
@MainActor final class RetryNoticeTests: XCTestCase {
    private func entry(_ scope: String, _ reason: WireRefreshDisabledReason? = nil, at: String = "2026-12-25T14:05:07.5Z") throws -> WireRefreshScheduled {
        try .init(scope: scope, at: .init(at), disabledReason: reason)
    }
    private func reply(_ scheduled: [WireRefreshScheduled]) throws -> RetryNotice? {
        RetryNotice.reply(scheduled, tool: "kiro", timeZone: try XCTUnwrap(TimeZone(identifier: "UTC")))
    }

    func testAStartedQuotaReadShowsReadingInBothLanguages() throws {
        let notice = try XCTUnwrap(reply([entry("kiro.runtime_usage"), entry("codex.runtime_usage", .cooldown)]))
        XCTAssertEqual(notice.text, .init("Reading…", "正在读取…"))
        XCTAssertEqual(notice.short, .init("Reading…", "正在读取…"))
        XCTAssertNil(notice.until)
    }
    func testAWaitingReadNamesItsTime() throws {
        // Neither another tool nor local records can answer the quota request.
        for scope in ["codex.runtime_usage", "kiro.local_history"] {
            let waiting = try XCTUnwrap(reply([entry(scope), entry("kiro.runtime_usage", .cooldown)]))
            XCTAssertEqual(waiting.short, .init("Retries at 14:06", "14:06 自动重试"))
        }
        let notice = try XCTUnwrap(reply([entry("codex.runtime_usage"), entry("kiro.local_history"), entry("kiro.runtime_usage", .cooldown)]))
        XCTAssertEqual(notice.text, .init("Asked too recently; it will retry on its own at 14:06", "刚问过，14:06 会自动重试"))
        XCTAssertEqual(notice.short, .init("Retries at 14:06", "14:06 自动重试"))
        XCTAssertEqual(notice.until, ISO8601DateFormatter().date(from: "2026-12-25T14:05:07Z")?.addingTimeInterval(0.5))
    }
    /// The time is a full minute, never earlier than the read itself.
    func testTheNamedTimeIsRoundedUpToTheFullMinute() throws {
        for (at, shown) in [("2026-12-25T14:05:07Z", "14:06"), ("2026-12-25T14:05:59.9Z", "14:06"), ("2026-12-25T14:05:00Z", "14:05"),
                            ("2026-12-25T14:59:01Z", "15:00"), ("2026-12-25T23:59:30Z", "00:00")] {
            let notice = try XCTUnwrap(reply([entry("kiro.runtime_usage", .cooldown, at: at)]), at)
            XCTAssertEqual(notice.short, .init("Retries at \(shown)", "\(shown) 自动重试"), at)
            XCTAssertEqual(notice.text.english, "Asked too recently; it will retry on its own at \(shown)", at)
        }
    }
    func testEveryOtherReplySaysWhy() throws {
        for (reason, english) in [(WireRefreshDisabledReason.withheld, "Not read: this subscription is hidden"),
                                  (.offline, "Not read: reading is offline"), (.readOnly, "Not read: reading is not allowed right now"),
                                  (.budgetUnknown, "Not read: the reader could not check whether it may ask now"),
                                  (.unknown("later"), "Not read: reading is not allowed right now")] {
            let notice = try XCTUnwrap(reply([entry("kiro.runtime_usage", reason)]))
            XCTAssertEqual(notice.text.english, english)
            XCTAssertFalse(notice.promisesRead, "nothing is queued, so no words say that a read follows")
            XCTAssertNil(notice.until)
        }
        XCTAssertNotNil(try reply([]), "a reply without this tool is no read either")
    }

    private func makeController() -> ScopeConsentController {
        ScopeConsentController(commands: EngineClientScopeConsentCommands(client: ScopeConsentTestClient(), ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 1, consentTextVersion: 17,
                      allow: intent.allowIDs, deny: intent.denyIDs)
        }))
    }
    private func views(_ root: NSView) -> [NSView] { [root] + root.subviews.flatMap { views($0) } }

    func testThePressedRowShowsTheAnswerAtOnce() throws {
        let controller = makeController()
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        let view = SettingsScopeConsentView(controller: controller, language: .english, compactTools: true)
        let answer = RetryNotice.unanswered
        view.rowActions.retry = { controller.setRetryNotice(answer, tool: $0) }
        let kiro = SettingsSubscription(id: "kiro#runtime_rpc", name: .init("Kiro", "Kiro"), vendor: "kiro", source: .unavailable,
                                        causeCode: "rpc_error", tool: "kiro")
        view.setSubscriptionRows(SubscriptionRowsContext(subscriptions: [kiro], orderedIDs: [kiro.id], hiddenIDs: [], canSave: true))
        let fix = try XCTUnwrap(views(view).first { $0.accessibilityIdentifier() == "subscriptions.fix." + kiro.id } as? ConnectionButton)
        // The view is offscreen, where ConnectionButton.pressed ignores clicks by design; run its own action.
        try XCTUnwrap(fix.invoke)()
        let notice = views(view).first { $0.accessibilityIdentifier() == "subscriptions.notice." + kiro.id } as? NSTextField
        XCTAssertEqual(notice?.stringValue, answer.text.english)
    }

    private let waits = SettingsText("Asked too recently; it will retry on its own at 14:06", "刚问过，14:06 会自动重试")

    /// Press the row's "Try again" in the real view while the engine answers with `reason`: the sentence stands on that row,
    /// or no sentence when `expected` is nil.
    private func press(_ controller: ScopeConsentController, _ subscriptions: [SettingsSubscription], tool: String, id: String,
                       reason: WireRefreshDisabledReason = .cooldown, hidden: Set<String> = [], expected: SettingsText?) throws {
        let scheduled = try entry(tool + ".account_usage", reason)
        let answer = try XCTUnwrap(RetryNotice.reply([scheduled], tool: tool, timeZone: try XCTUnwrap(TimeZone(identifier: "UTC"))))
        let now = (answer.until ?? Date()).addingTimeInterval(-240)
        controller.clock = { now }
        for language in [SettingsLanguage.english, .chinese] {
            controller.setRetryNotice(nil, tool: tool)
            let view = SettingsScopeConsentView(controller: controller, language: language, compactTools: true)
            var asked: [String] = []
            view.rowActions.retry = { asked.append($0); controller.setRetryNotice(answer, tool: $0) }
            view.setSubscriptionRows(SubscriptionRowsContext(subscriptions: subscriptions, orderedIDs: subscriptions.map(\.id), hiddenIDs: hidden, canSave: true))
            func notice() -> NSTextField? { views(view).first { $0.accessibilityIdentifier() == "subscriptions.notice." + id } as? NSTextField }
            XCTAssertNil(notice(), "nothing was pressed yet")
            let again = try XCTUnwrap(views(view).first { $0.accessibilityIdentifier() == "subscriptions.fix." + id } as? ConnectionButton)
            XCTAssertEqual(again.title, language == .english ? "Try again" : "再试一次")
            try XCTUnwrap(again.invoke)()
            XCTAssertEqual(asked, [tool])
            XCTAssertEqual(notice()?.stringValue, expected?.value(language))
        }
    }

    /// A paused tool offers its cause's step first, here the sign-in, and "Try again" beside it: the press is answered too.
    func testAPausedRowWhoseFirstStepIsASignInShowsTheAnswer() throws {
        let controller = makeController()
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        let kiro = SettingsSubscription(id: "kiro#runtime_rpc", name: .init("Kiro", "Kiro"), vendor: "kiro", source: .unavailable, isUnstable: true,
                                        causeCode: "never_read", tool: "kiro", lastCauseCode: "not_signed_in")
        let row = try XCTUnwrap(SubscriptionRowModel.build(subscriptions: [kiro], orderedIDs: [kiro.id], hiddenIDs: [], tools: [], facts: [:],
                                                           isReading: { _ in true }, name: { .init($0, $0) }).added.first)
        XCTAssertEqual(row.causeFix?.action.english, "Sign in to kiro-cli")
        XCTAssertTrue(row.offersRetry)
        try press(controller, [kiro], tool: "kiro", id: kiro.id, expected: waits)
    }

    /// A tool that was found but is not added offers the same press from its own list.
    func testARowThatIsNotAddedYetShowsTheAnswer() throws {
        let controller = makeController()
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        XCTAssertFalse(controller.isToolReading("cursor"), "it stands under \"Detected, not added yet\"")
        controller.setRowForTesting("cursor", state: .failed, code: "never_read", lastCause: "not_signed_in")
        try press(controller, [], tool: "cursor", id: "cursor", reason: .readOnly,
                  expected: .init("Not read: reading is not allowed right now", "没有读取：现在不允许读取"))
    }

    /// The engine drops a read that waited for a tool whose reading was switched off since: the row no longer says that it follows.
    func testASwitchedOffToolNeverSaysThatAReadFollows() throws {
        for (reads, expected) in [(true, waits), (false, nil)] as [(Bool, SettingsText?)] {
            let controller = makeController()
            controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts(cursorDefault: reads))
            XCTAssertEqual(controller.isToolReading("cursor"), reads)
            controller.setRowForTesting("cursor", state: .failed, code: "never_read", lastCause: "not_signed_in")
            try press(controller, [], tool: "cursor", id: "cursor", expected: expected)
        }
    }

    /// The engine does not read a hidden subscription. Its row says so, and never that a read follows.
    func testAHiddenRowNeverSaysThatAReadFollows() throws {
        let controller = makeController()
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        let kiro = SettingsSubscription(id: "kiro#runtime_rpc", name: .init("Kiro", "Kiro"), vendor: "kiro", source: .unavailable,
                                        causeCode: "never_read", tool: "kiro", lastCauseCode: "not_signed_in")
        try press(controller, [kiro], tool: "kiro", id: kiro.id, expected: waits)
        try press(controller, [kiro], tool: "kiro", id: kiro.id, hidden: [kiro.id], expected: nil)
        try press(controller, [kiro], tool: "kiro", id: kiro.id, reason: .withheld, hidden: [kiro.id],
                  expected: .init("Not read: this subscription is hidden", "没有读取：这项订阅已隐藏"))
    }

    func testReadingNoticeEndsWithTheAttempt() throws {
        let controller = makeController()
        let started = try XCTUnwrap(reply([entry("kiro.runtime_usage")]))
        let old = "2026-12-25T13:00:00Z"
        let finished = "2026-12-25T14:05:09Z"
        func rows(_ sequence: UInt64, observed: String, failed: String? = nil) throws -> WireRowsSnapshot {
            let current = failed == nil
            let text = try RowsText(en: "Quota", zh: "额度")
            let reason = try RowsReason(code: current ? .ok : .staleReading, text: text)
            let failure = try failed.map { try RowsFailure(code: .timeout, at: .init($0)) }
            let account = try RowsAccount(route: .runtimeRpc, plan: .init(id: "kiro"), beta: false,
                                          valueState: current ? .current : .retained, observedAt: .init(observed),
                                          lastFailure: failure, windows: [])
            let row = try RowsRow(id: "kiro", kind: .tool, order: 0, name: .init(en: "Kiro", zh: "Kiro"),
                                  surfaces: [.settings], consent: .allowed, state: current ? .fresh : .stale,
                                  reason: reason, accounts: [account])
            return try WireRowsSnapshot(sequence: sequence, projection: .init(
                rowsVersion: WireProtocol.rowsVersion, rows: [row], rowsSummary: .init(state: .ok, reason: reason, text: text)))
        }

        controller.receiveAcceptedRows(try rows(1, observed: old, failed: old))
        controller.setRetryNotice(started, tool: "kiro")
        controller.receiveAcceptedRows(try rows(2, observed: old, failed: old))
        XCTAssertEqual(controller.retryNotice(tool: "kiro"), started, "the old failure is still on the row")
        controller.receiveAcceptedRows(try rows(3, observed: old, failed: finished))
        XCTAssertNil(controller.retryNotice(tool: "kiro"), "the new failure kept the old value")
        controller.setRetryNotice(started, tool: "kiro")
        XCTAssertNil(controller.retryNotice(tool: "kiro"), "a late reply cannot revive a finished read")

        let next = try XCTUnwrap(reply([entry("kiro.runtime_usage", at: "2026-12-25T14:05:10Z")]))
        controller.setRetryNotice(next, tool: "kiro")
        XCTAssertEqual(controller.retryNotice(tool: "kiro"), next)
        controller.receiveAcceptedRows(try rows(4, observed: "2026-12-25T14:05:11Z"))
        XCTAssertNil(controller.retryNotice(tool: "kiro"))
    }

    func testTheNoticeEndsWithItsTime() {
        let controller = makeController()
        var now = Date(timeIntervalSince1970: 1_000)
        controller.clock = { now }
        let waiting = RetryNotice(text: .init("wait", "等"), short: .init("wait", "等"), until: now.addingTimeInterval(240))
        controller.setRetryNotice(waiting, tool: "kiro")
        XCTAssertEqual(controller.retryNotice(tool: "kiro"), waiting)
        XCTAssertNil(controller.retryNotice(tool: "codex"), "only the row that was pressed")
        now = now.addingTimeInterval(241)
        XCTAssertNil(controller.retryNotice(tool: "kiro"))
    }
}
