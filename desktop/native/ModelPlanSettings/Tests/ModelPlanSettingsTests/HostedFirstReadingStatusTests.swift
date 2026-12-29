// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanWire
@testable import ModelPlanSettings

@MainActor final class HostedFirstReadingStatusTests: XCTestCase {
    private func find(_ id: String, in view: NSView) -> NSView? {
        if view.accessibilityIdentifier() == id { return view }
        for child in view.subviews {
            if let match = find(id, in: child) { return match }
        }
        return nil
    }

    func testClosedRowsShowTheAppHintButOnlyTheNoticeForAHeldRetry() throws {
        let tool = FirstRunTool(tool: "antigravity", scopes: ["antigravity.runtime_usage"], routes: [],
                                block: nil, promptsKeychain: false)
        let cause = ReaderCause.words("runtime_missing", tool: tool.tool)
        let hint = try XCTUnwrap(cause.nextStep)
        let model = SubscriptionRowModel.build(
            subscriptions: [], orderedIDs: [], hiddenIDs: [], tools: [tool],
            facts: [tool.tool: .init(state: .failed, cause: cause)],
            isReading: { $0 == tool.tool }, held: ["codex"], name: { .init($0.capitalized, $0.capitalized) })
        let waiting = try XCTUnwrap(model.added.first { $0.tool == tool.tool })
        XCTAssertTrue(waiting.isPending)
        XCTAssertFalse(waiting.needsAttention)
        XCTAssertEqual(waiting.fix?.isInformational, true)
        XCTAssertEqual(waiting.status, hint)
        let held = try XCTUnwrap(model.added.first { $0.tool == "codex" })
        XCTAssertFalse(held.showsStatus)
        let notice = RetryNotice.waiting(.reader).text

        for language in SettingsLanguage.allCases {
            let view = SubscriptionRowsView(.init(
                model: model, language: language, mark: { _ in NSView() }, toolName: { .init($0, $0) },
                lockedReason: { _ in nil }, canMutate: true, canSave: true, canResetOrder: false,
                fixAvailable: { _ in true }, notInstalledExpanded: false, notices: [held.id: notice],
                handlers: .init(), highlightedID: nil, expandedDetails: [], look: PlainHostedLook()))
            let status = try XCTUnwrap(find("subscriptions.status." + waiting.id, in: view) as? NSTextField)
            XCTAssertEqual(status.stringValue, hint.value(language))
            XCTAssertNil(find("subscriptions.fix." + waiting.id, in: view))
            XCTAssertNil(find("subscriptions.switchOff." + waiting.id, in: view))

            let note = try XCTUnwrap(find("subscriptions.notice." + held.id, in: view) as? NSTextField)
            XCTAssertEqual(note.stringValue, notice.value(language))
            XCTAssertNil(find("subscriptions.status." + held.id, in: view))
            XCTAssertNil(find("subscriptions.fix." + held.id, in: view))
        }
    }
}
