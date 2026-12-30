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

        let look = PlainHostedLook()
        for language in SettingsLanguage.allCases {
            for open in [false, true] {
                for actions in [["paths"], ["permissions", "update", "restore"], ["permissions", "retry"]] {
                    let item = SettingsScopeConsentView.SubscriptionManagement(
                        tool: tool.tool, details: [], actions: actions, notice: nil, needsInspection: false,
                        removed: false, pending: false, request: nil, perform: { _, _ in })
                    let view = SubscriptionRowsView(.init(
                        model: model, language: language, mark: { _ in NSView() }, toolName: { .init($0, $0) },
                        lockedReason: { _ in nil }, canMutate: true, canSave: true, canResetOrder: false,
                        fixAvailable: { _ in true }, notInstalledExpanded: false, notices: [held.id: notice],
                        handlers: .init(), highlightedID: nil, management: [waiting.id: item],
                        expandedDetails: open ? [waiting.id] : [], look: look, mayRead: { $0 == tool.tool }))
                    view.frame = NSRect(x: 0, y: 0, width: 432, height: 700)
                    view.layoutSubtreeIfNeeded()
                    view.layoutSubtreeIfNeeded()
                    try check(view, waiting: waiting, held: held, hint: hint, notice: notice, language: language,
                              actions: actions, open: open, look: look)
                }
            }
        }
    }

    private func check(_ view: SubscriptionRowsView, waiting: SubscriptionRow, held: SubscriptionRow,
                       hint: SettingsText, notice: SettingsText, language: SettingsLanguage, actions: [String],
                       open: Bool, look: PlainHostedLook) throws {
        let status = try XCTUnwrap(find("subscriptions.status." + waiting.id, in: view) as? NSTextField)
        XCTAssertEqual(status.stringValue, hint.value(language))
        XCTAssertEqual(status.textColor, look.color(.note))
        XCTAssertNil(find("subscriptions.fix." + waiting.id, in: view))
        XCTAssertEqual(find("subscriptions.management." + waiting.id, in: view) != nil, open)
        let row = try XCTUnwrap(find("subscriptions.row." + waiting.id, in: view))
        let name = try XCTUnwrap(find("subscriptions.name." + waiting.id, in: view))
        let toggle = try XCTUnwrap(find("subscriptions.visible." + waiting.id, in: view) as? NSSwitch)
        XCTAssertEqual(toggle.state, .on)
        let bounds = status.convert(status.bounds, to: row)
        XCTAssertEqual(bounds.minX + status.alignmentRectInsets.left,
                       name.convert(name.bounds, to: row).minX + name.alignmentRectInsets.left, accuracy: 1)
        XCTAssertFalse(bounds.intersects(toggle.convert(toggle.bounds, to: row)))
        XCTAssertTrue(row.bounds.insetBy(dx: -1, dy: -1).contains(bounds))
        let needed = try XCTUnwrap(status.cell).cellSize(forBounds: NSRect(x: 0, y: 0, width: bounds.width, height: 10_000))
        XCTAssertLessThanOrEqual(needed.height, bounds.height + 1)

        func buttons(_ root: NSView) -> [NSButton] {
            (root as? NSButton).map { [$0] } ?? root.subviews.flatMap { buttons($0) }
        }
        for action in ["permissions", "update", "retry", "restore"] {
            let id = "subscriptions." + action + "." + waiting.id
            let matches = buttons(row).filter { $0.accessibilityIdentifier() == id }
            let expected = actions.contains(action) && (open || action == "retry")
            XCTAssertEqual(matches.count, expected ? 1 : 0, id)
            if let button = matches.first {
                XCTAssertEqual(button.superview === status.superview, action == "retry")
                XCTAssertGreaterThanOrEqual(button.bounds.width + 0.5, button.fittingSize.width)
                XCTAssertFalse(bounds.intersects(button.convert(button.bounds, to: row)))
            }
        }
        let note = try XCTUnwrap(find("subscriptions.notice." + held.id, in: view) as? NSTextField)
        XCTAssertEqual(note.stringValue, notice.value(language))
        XCTAssertNil(find("subscriptions.status." + held.id, in: view))
        XCTAssertNil(find("subscriptions.fix." + held.id, in: view))
        XCTAssertNil(find("subscriptions.retry." + held.id, in: view))
    }
}
