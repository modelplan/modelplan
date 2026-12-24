// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanEngineClient
import ModelPlanWire
import XCTest
@testable import ModelPlanSettings

/// #3001: a tool that was never read can be switched off, and once it is paused its row says so.
@MainActor final class NeverReadRowTests: XCTestCase {
    private let sentence = "Never read successfully. No subscription any more? Switch it off."

    private func find(_ root: NSView, _ id: String) -> NSView? {
        if root.accessibilityIdentifier() == id { return root }
        return root.subviews.lazy.compactMap { self.find($0, id) }.first
    }
    private func button(_ root: NSView, _ id: String) throws -> ConnectionButton {
        try XCTUnwrap(find(root, id) as? ConnectionButton, id)
    }

    /// The row the engine publishes for a paused tool: no account, so it is unverified.
    private func paused() -> SettingsSubscription {
        SettingsSubscription(id: "cursor", name: .init("Cursor", "Cursor"), vendor: "cursor", source: .unavailable,
                             isUnstable: true, causeCode: "never_read", tool: "cursor")
    }

    private func model() -> SubscriptionRowModel {
        SubscriptionRowModel.build(subscriptions: [paused()], orderedIDs: ["cursor"], hiddenIDs: [], tools: [], facts: [:],
                                   isReading: { _ in true }, name: { .init($0, $0) })
    }

    func testThePausedRowSaysSoAndIsNoReminder() throws {
        let row = try XCTUnwrap(model().added.first)
        XCTAssertEqual(row.status.english, sentence)
        XCTAssertEqual(row.capability?.line?.english, sentence)
        XCTAssertEqual(row.withCapabilityFix.fix?.action.english, "Try again")
        XCTAssertEqual(row.withCapabilityFix.fix?.target, .retry)
        XCTAssertFalse(row.needsAttention)
        XCTAssertFalse(AlertSentence.isUnreadable(row.causeCode), "no unreadable alert")
    }

    func testEverySwitchWithoutAVerifiedAccountStopsReading() throws {
        var stopped: [String] = [], shown: [String] = [], fixed: [String] = []
        var handlers = SubscriptionRowsView.Handlers()
        handlers.stopReading = { stopped.append($0) }
        handlers.setVisible = { id, _ in shown.append(id) }
        handlers.fix = { fixed.append($0.id) }
        let view = SubscriptionRowsView(.init(model: model(), language: .english, mark: { _ in NSView() }, toolName: { _ in .init("", "") },
            lockedReason: { _ in .init("Unverified", "未验证") }, canMutate: true, canSave: true, canResetOrder: false,
            fixAvailable: { _ in true }, notInstalledExpanded: false, notices: [:], handlers: handlers, highlightedID: nil,
            mayRead: { _ in true }))
        let toggle = try button(view, "subscriptions.visible.cursor")
        XCTAssertTrue(toggle.isEnabled, "a tool that was never read can be switched off")
        XCTAssertEqual(toggle.state, .on, "it is being read")
        toggle.invoke?()
        try button(view, "subscriptions.switchOff.cursor").invoke?()
        try button(view, "subscriptions.fix.cursor").invoke?()
        XCTAssertEqual(stopped, ["cursor", "cursor"])
        XCTAssertEqual(fixed, ["cursor"], "Try again")
        XCTAssertEqual(shown, [], "there is no subscription to show or hide")
    }

    /// Switching it off asks first, then refuses the tool's reading permission; the engine starts nothing without it.
    func testSwitchingOffRefusesTheToolsPermission() async throws {
        let engine = ScopeConsentTestClient()
        let commands = EngineClientScopeConsentCommands(client: engine, ready: { true }, makeGrant: { intent in
            try .init(requestId: intent.requestID, expectStoreEpoch: "synthetic", expectGeneration: 7, consentTextVersion: 17,
                      allow: intent.allowIDs, deny: intent.denyIDs)
        })
        let controller = ScopeConsentController(commands: commands)
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts(cursorDefault: true))
        let view = SettingsScopeConsentView(controller: controller, language: .english, compactTools: true)
        view.setSubscriptionRows(SubscriptionRowsContext(subscriptions: [paused()], orderedIDs: ["cursor"], hiddenIDs: [], canSave: true))
        try button(view, "subscriptions.visible.cursor").invoke?()
        let confirm = try XCTUnwrap(find(view, "scope.confirm"))
        if let asynchronous = confirm as? ScopeConsentButton { await asynchronous.invoke?() }
        else { (confirm as? ConnectionButton)?.invoke?() }
        let sent = await engine.recordedGrants()
        XCTAssertEqual(sent.map(\.deny), [[ScopeConsentFixtures.cursor]])
        XCTAssertEqual(sent.map(\.allow), [[]])
    }
}
