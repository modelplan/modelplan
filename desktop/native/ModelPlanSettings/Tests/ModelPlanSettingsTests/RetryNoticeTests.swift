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

    func testAStartedReadNeedsNoWords() throws {
        XCTAssertNil(try reply([entry("kiro.runtime_usage"), entry("codex.runtime_usage", .cooldown)]))
    }
    func testAWaitingReadNamesItsTime() throws {
        // Another tool's read and this tool's local records started: neither reads the quota that was asked for.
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
                                  (.unknown("later"), "Not read: reading is not allowed right now")] {
            XCTAssertEqual(try reply([entry("kiro.runtime_usage", reason)])?.text.english, english)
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

    /// Press the row's "Try again" in the real view while the engine answers that the next read waits: the sentence stands on that row.
    private func pressAndExpectTheTime(_ controller: ScopeConsentController, _ subscriptions: [SettingsSubscription], tool: String, id: String) throws {
        let scheduled = try entry(tool + ".account_usage", .cooldown)
        let answer = try XCTUnwrap(RetryNotice.reply([scheduled], tool: tool, timeZone: try XCTUnwrap(TimeZone(identifier: "UTC"))))
        let now = try XCTUnwrap(answer.until).addingTimeInterval(-240)
        controller.clock = { now }
        for language in [SettingsLanguage.english, .chinese] {
            controller.setRetryNotice(nil, tool: tool)
            let view = SettingsScopeConsentView(controller: controller, language: language, compactTools: true)
            var asked: [String] = []
            view.rowActions.retry = { asked.append($0); controller.setRetryNotice(answer, tool: $0) }
            view.setSubscriptionRows(SubscriptionRowsContext(subscriptions: subscriptions, orderedIDs: subscriptions.map(\.id), hiddenIDs: [], canSave: true))
            func notice() -> NSTextField? { views(view).first { $0.accessibilityIdentifier() == "subscriptions.notice." + id } as? NSTextField }
            XCTAssertNil(notice(), "nothing was pressed yet")
            let again = try XCTUnwrap(views(view).first { $0.accessibilityIdentifier() == "subscriptions.fix." + id } as? ConnectionButton)
            XCTAssertEqual(again.title, language == .english ? "Try again" : "再试一次")
            try XCTUnwrap(again.invoke)()
            XCTAssertEqual(asked, [tool])
            XCTAssertEqual(notice()?.stringValue, language == .english ? "Asked too recently; it will retry on its own at 14:06" : "刚问过，14:06 会自动重试")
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
        try pressAndExpectTheTime(controller, [kiro], tool: "kiro", id: kiro.id)
    }

    /// A tool that was found but is not added offers the same press from its own list.
    func testARowThatIsNotAddedYetShowsTheAnswer() throws {
        let controller = makeController()
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        XCTAssertFalse(controller.isToolReading("cursor"), "it stands under \"Detected, not added yet\"")
        controller.setRowForTesting("cursor", state: .failed, code: "never_read", lastCause: "not_signed_in")
        try pressAndExpectTheTime(controller, [], tool: "cursor", id: "cursor")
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
