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
