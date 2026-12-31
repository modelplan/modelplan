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
        XCTAssertTrue(notice.promisesRead)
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

    /// #3496: the menu's Refresh asks for every tool, so any started quota read is an answer and the earliest time counts.
    func testTheAnswerForEveryToolNamesTheEarliestRead() throws {
        let utc = try XCTUnwrap(TimeZone(identifier: "UTC"))
        func every(_ scheduled: [WireRefreshScheduled]) -> RetryNotice? { RetryNotice.reply(scheduled, tool: nil, timeZone: utc) }
        let codex = try entry("codex.runtime_usage", .cooldown, at: "2026-12-25T14:20:00Z"), kiro = try entry("kiro.runtime_usage", .cooldown)
        XCTAssertEqual(every([codex, kiro, try entry("codex.local_history")])?.short.english, "Retries at 14:06")
        XCTAssertNil(every([codex, try entry("kiro.runtime_usage")]))
        let hidden = try entry("cursor.runtime_usage", .withheld)
        XCTAssertEqual(every([hidden, try entry("kiro.runtime_usage", .readOnly)])?.text.english, "Not read: reading is not allowed right now")
        XCTAssertEqual(every([hidden])?.text.english, "Not read: this subscription is hidden")

        // Beside a problem of one tool the time is that of the others and says so. An old reading keeps its own.
        let both = try XCTUnwrap(every([codex, kiro]))
        XCTAssertEqual(both.besideProblem(of: ["claude"], timeZone: utc), .init("others: next read 14:06", "其他订阅 14:06 读取"))
        XCTAssertEqual(both.besideProblem(of: ["kiro"], timeZone: utc), .init("others: next read 14:20", "其他订阅 14:20 读取"))
        XCTAssertNil(both.besideProblem(of: ["kiro", "codex"], timeZone: utc))
        XCTAssertEqual(both.next(of: "codex", timeZone: utc), .init("Retries at 14:20", "14:20 自动重试"))
        XCTAssertNil(both.next(of: "claude", timeZone: utc))
        XCTAssertEqual(RetryNotice.unanswered.besideProblem(of: ["claude"]), RetryNotice.unanswered.short, "no time to mistake")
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
                                        cause: .words("rpc_error", tool: "kiro"), tool: "kiro")
        view.setSubscriptionRows(SubscriptionRowsContext(subscriptions: [kiro], orderedIDs: [kiro.id], hiddenIDs: [], canSave: true))
        let fix = try XCTUnwrap(views(view).first { $0.accessibilityIdentifier() == "subscriptions.fix." + kiro.id } as? ConnectionButton)
        // The view is offscreen, where ConnectionButton.pressed ignores clicks by design; run its own action.
        try XCTUnwrap(fix.invoke)()
        let notice = views(view).first { $0.accessibilityIdentifier() == "subscriptions.notice." + kiro.id } as? NSTextField
        XCTAssertEqual(notice?.stringValue, answer.text.english)
    }

    /// Every note a press of "Retry" can leave on a row shows whole at the smallest Settings window, in both languages and
    /// in both row layouts. The manager's short forms are measured in te-subscriptions.spec.mjs (native-values.mjs).
    func testEveryNoteShowsCompletelyInItsRow() throws {
        var notes = RetryNotice.Wait.allCases.map(RetryNotice.waiting) + [RetryNotice.unanswered, RetryNotice.retriesOnItsOwn]
        notes.append(try XCTUnwrap(reply([entry("kiro.runtime_usage")])))
        for reason in [WireRefreshDisabledReason.cooldown, .withheld, .offline, .budgetUnknown, .readOnly] {
            notes.append(try XCTUnwrap(reply([entry("kiro.runtime_usage", reason)])))
        }
        let width = SettingsWindowController.minimumPaneWidth - NSScroller.scrollerWidth(for: .regular, scrollerStyle: .legacy)
        let kiro = SettingsSubscription(id: "kiro#runtime_rpc", name: .init("Kiro", "Kiro"), vendor: "kiro", source: .unavailable,
                                        cause: .words("rpc_error", tool: "kiro"), tool: "kiro")
        let model = SubscriptionRowModel.build(subscriptions: [kiro], orderedIDs: [kiro.id], hiddenIDs: [], tools: [], facts: [:],
                                               isReading: { _ in false }, name: { .init($0, $0) })
        let looks: [(any SettingsHostedLook)?] = [nil, PlainHostedLook()]
        for note in notes {
            for language in [SettingsLanguage.english, .chinese] {
                for look in looks {
                    let view = SubscriptionRowsView(.init(
                        model: model, language: language, mark: { _ in NSView() }, toolName: { _ in .init("", "") },
                        lockedReason: { _ in nil }, canMutate: true, canSave: true, canResetOrder: false, fixAvailable: { _ in true },
                        notInstalledExpanded: false, notices: [kiro.id: note.text], handlers: .init(), highlightedID: nil, look: look))
                    view.frame = NSRect(x: 0, y: 0, width: width, height: 600)
                    // A wrapping label's height follows the width the first pass gives it.
                    view.layoutSubtreeIfNeeded(); view.layoutSubtreeIfNeeded()
                    let expected = note.text.value(language)
                    let elements = views(view)
                    let field = try XCTUnwrap(elements.first { $0.accessibilityIdentifier() == "subscriptions.notice." + kiro.id } as? NSTextField, expected)
                    let row = try XCTUnwrap(elements.first { $0.accessibilityIdentifier() == "subscriptions.row." + kiro.id }, expected)
                    let cell = try XCTUnwrap(field.cell)
                    XCTAssertEqual(field.stringValue, expected)
                    let needed = cell.cellSize(forBounds: NSRect(x: 0, y: 0, width: field.bounds.width, height: 10_000))
                    XCTAssertLessThanOrEqual(needed.height, field.bounds.height + 1, "cut off: \(expected)")
                    let single = cell.cellSize(forBounds: NSRect(x: 0, y: 0, width: 10_000, height: 10_000)).width
                    XCTAssertGreaterThanOrEqual(field.bounds.width, min(single, 160) - 1, "squeezed: \(expected)")
                    let box = view.convert(field.alignmentRect(forFrame: field.frame), from: field.superview)
                    let bounds = view.convert(row.alignmentRect(forFrame: row.frame), from: row.superview)
                    XCTAssertTrue(bounds.insetBy(dx: -0.5, dy: -0.5).contains(box), "outside the row: \(expected) \(box) \(bounds)")
                }
            }
        }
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
                                        cause: .words("never_read", tool: "kiro", lastCause: "not_signed_in"), tool: "kiro")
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
        controller.setRowForTesting("cursor", state: .failed, cause: .words("never_read", tool: "cursor", lastCause: "not_signed_in"))
        try press(controller, [], tool: "cursor", id: "cursor", reason: .readOnly,
                  expected: .init("Not read: reading is not allowed right now", "没有读取：现在不允许读取"))
    }

    /// The engine drops a read that waited for a tool whose reading was switched off since: the row no longer says that it follows.
    func testASwitchedOffToolNeverSaysThatAReadFollows() throws {
        for (reads, expected) in [(true, waits), (false, nil)] as [(Bool, SettingsText?)] {
            let controller = makeController()
            controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts(cursorDefault: reads))
            XCTAssertEqual(controller.isToolReading("cursor"), reads)
            controller.setRowForTesting("cursor", state: .failed, cause: .words("never_read", tool: "cursor", lastCause: "not_signed_in"))
            try press(controller, [], tool: "cursor", id: "cursor", expected: expected)
        }
    }

    /// The engine does not read a hidden subscription. Its row says so, and never that a read follows.
    func testAHiddenRowNeverSaysThatAReadFollows() throws {
        let controller = makeController()
        controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts())
        let kiro = SettingsSubscription(id: "kiro#runtime_rpc", name: .init("Kiro", "Kiro"), vendor: "kiro", source: .unavailable,
                                        cause: .words("never_read", tool: "kiro", lastCause: "not_signed_in"), tool: "kiro")
        try press(controller, [kiro], tool: "kiro", id: kiro.id, expected: waits)
        try press(controller, [kiro], tool: "kiro", id: kiro.id, hidden: [kiro.id], expected: nil)
        try press(controller, [kiro], tool: "kiro", id: kiro.id, reason: .withheld, hidden: [kiro.id],
                  expected: .init("Not read: this subscription is hidden", "没有读取：这项订阅已隐藏"))
    }

    /// A held press keeps its tool's row with no permissions, readings or subscription: the row names no state, shows the
    /// note and offers no button. A privacy clear leaves that note and takes every other one.
    func testAHeldPressKeepsItsRowThroughAPrivacyClear() throws {
        let controller = makeController()
        controller.setRetryNotice(.waiting(.reader), tool: "codex")
        controller.setRetryNotice(.unanswered, tool: "kiro")
        controller.clearAcceptedPrivateState()
        XCTAssertEqual(controller.heldRetryTools, ["codex"])
        XCTAssertEqual(controller.retryNotice(tool: "codex"), RetryNotice.waiting(.reader))
        XCTAssertNil(controller.retryNotice(tool: "kiro"))

        let view = SettingsScopeConsentView(controller: controller, language: .english, compactTools: true)
        view.setSubscriptionRows(SubscriptionRowsContext(subscriptions: [], orderedIDs: [], hiddenIDs: [], canSave: true))
        func node(_ id: String) -> NSView? { views(view).first { $0.accessibilityIdentifier() == id } }
        XCTAssertNotNil(node("subscriptions.row.codex"))
        XCTAssertEqual((node("subscriptions.notice.codex") as? NSTextField)?.stringValue, RetryNotice.waiting(.reader).text.english)
        XCTAssertNil(node("subscriptions.status.codex"))
        XCTAssertNil(node("subscriptions.fix.codex"))
        controller.setRetryNotice(nil, tool: "codex")
        XCTAssertNil(node("subscriptions.row.codex"))
    }

    /// The row the facts already list is not doubled, and keeps the state they give it.
    func testAHeldPressAddsNoSecondRow() throws {
        let kiro = SettingsSubscription(id: "kiro#runtime_rpc", name: .init("Kiro", "Kiro"), vendor: "kiro", source: .unavailable,
                                        cause: .words("rpc_error", tool: "kiro"), tool: "kiro")
        let model = SubscriptionRowModel.build(subscriptions: [kiro], orderedIDs: [kiro.id], hiddenIDs: [], tools: [], facts: [:],
                                               isReading: { _ in false }, held: ["kiro", "codex"], name: { .init($0, $0) })
        XCTAssertEqual(model.added.map(\.tool), ["kiro", "codex"])
        XCTAssertEqual(model.added.last?.showsStatus, false)
        XCTAssertEqual(model.added.first?.showsStatus, true)
        XCTAssertEqual(model.added.first?.causeCode, "rpc_error")
    }

    private func rowWithoutAccounts(_ state: RowsState, sequence: UInt64) throws -> WireRowsSnapshot {
        let text = try RowsText(en: "Quota", zh: "额度")
        let reason = try RowsReason(code: state == .failed ? .timeout : .keychainUnset, text: text)
        let row = try RowsRow(id: "kiro", kind: .tool, order: 0, name: .init(en: "Kiro", zh: "Kiro"),
                              surfaces: [.settings], consent: .allowed, state: state, reason: reason, accounts: [])
        return try WireRowsSnapshot(sequence: sequence, projection: .init(
            rowsVersion: WireProtocol.rowsVersion, rows: [row], rowsSummary: .init(state: .ok, reason: reason, text: text)))
    }

    func testReadingExpiresFromReplyEvenWithoutAnAccountOrAnotherSnapshot() throws {
        let controller = makeController()
        var now = Date(timeIntervalSince1970: 1_000)
        controller.clock = { now }
        let started = try XCTUnwrap(reply([entry("kiro.runtime_usage")]))
        controller.receiveAcceptedRows(try rowWithoutAccounts(.failed, sequence: 1))
        controller.setRetryNotice(started, tool: "kiro")
        XCTAssertEqual(controller.retryNotice(tool: "kiro"), started)
        controller.receiveAcceptedRows(try rowWithoutAccounts(.failed, sequence: 2))
        now = now.addingTimeInterval(29)
        let running = controller.beginRetry(tool: "kiro")
        XCTAssertEqual(running, started)
        let repeated = try XCTUnwrap(reply([entry("kiro.runtime_usage", at: "2026-12-25T14:05:10Z")]))
        controller.setRetryNotice(repeated, tool: "kiro", continuing: running)
        XCTAssertEqual(controller.retryNotice(tool: "kiro"), started)
        now = now.addingTimeInterval(1)
        XCTAssertNil(controller.retryNotice(tool: "kiro"))
        XCTAssertEqual(controller.toolRowFacts["kiro"]?.state, .failed)

        controller.setRetryNotice(started, tool: "kiro")
        XCTAssertEqual(controller.retryNotice(tool: "kiro"), started)
        now = now.addingTimeInterval(31)
        XCTAssertNil(controller.retryNotice(tool: "kiro"))
    }

    func testReadingEndsWhenTheRowNeedsKeychainAccess() throws {
        let controller = makeController()
        controller.receiveAcceptedRows(try rowWithoutAccounts(.failed, sequence: 1))
        controller.setRetryNotice(try reply([entry("kiro.runtime_usage")]), tool: "kiro")
        XCTAssertNotNil(controller.retryNotice(tool: "kiro"))
        controller.receiveAcceptedRows(try rowWithoutAccounts(.needsKeychain, sequence: 2))
        XCTAssertNil(controller.retryNotice(tool: "kiro"))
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
        let repeated = try XCTUnwrap(reply([entry("kiro.runtime_usage", at: "2026-12-25T14:05:10Z")]))
        let running = controller.beginRetry(tool: "kiro")
        controller.setRetryNotice(repeated, tool: "kiro", continuing: running)
        XCTAssertEqual(controller.retryNotice(tool: "kiro"), started, "the second press joined the first read")
        let pending = controller.beginRetry(tool: "kiro")
        controller.receiveAcceptedRows(try rows(3, observed: old, failed: finished))
        XCTAssertNil(controller.retryNotice(tool: "kiro"), "the new failure kept the old value")
        controller.setRetryNotice(repeated, tool: "kiro", continuing: pending)
        XCTAssertNil(controller.retryNotice(tool: "kiro"), "the read finished before the second reply arrived")
        controller.setRetryNotice(started, tool: "kiro")
        XCTAssertNil(controller.retryNotice(tool: "kiro"), "a late reply cannot revive a finished read")

        let next = try XCTUnwrap(reply([entry("kiro.runtime_usage", at: "2026-12-25T14:05:10Z")]))
        controller.setRetryNotice(next, tool: "kiro")
        XCTAssertEqual(controller.retryNotice(tool: "kiro"), next)
        controller.receiveAcceptedRows(try rows(4, observed: "2026-12-25T14:05:11Z"))
        XCTAssertNil(controller.retryNotice(tool: "kiro"))
    }

    func testReadingDisappearsWhenTheRowIsHiddenOrSwitchedOff() throws {
        for language in [SettingsLanguage.english, .chinese] {
            let controller = makeController()
            controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts(cursorDefault: true))
            let view = SettingsScopeConsentView(controller: controller, language: language, compactTools: true)
            let sub = SettingsSubscription(id: "cursor", name: .init("Cursor", "Cursor"), source: .unavailable,
                                           cause: .words("never_read", tool: "cursor", lastCause: "not_signed_in"), tool: "cursor")
            let answer = try XCTUnwrap(RetryNotice.reply([entry("cursor.account_usage")], tool: sub.tool))
            view.rowActions.retry = { controller.setRetryNotice(answer, tool: $0) }
            func show(hidden: Set<String>) {
                view.setSubscriptionRows(.init(subscriptions: [sub], orderedIDs: [sub.id], hiddenIDs: hidden, canSave: true))
            }
            func notice() -> NSTextField? {
                views(view).first { $0.accessibilityIdentifier() == "subscriptions.notice." + sub.id } as? NSTextField
            }
            show(hidden: [])
            let button = try XCTUnwrap(views(view).first { $0.accessibilityIdentifier() == "subscriptions.fix." + sub.id } as? ConnectionButton)
            try XCTUnwrap(button.invoke)()
            XCTAssertEqual(notice()?.stringValue, answer.text.value(language))
            show(hidden: [sub.id])
            XCTAssertNil(notice())
            show(hidden: [])
            let second = try XCTUnwrap(views(view).first { $0.accessibilityIdentifier() == "subscriptions.fix." + sub.id } as? ConnectionButton)
            try XCTUnwrap(second.invoke)()
            XCTAssertEqual(notice()?.stringValue, answer.text.value(language))
            controller.receiveAcceptedFacts(try ScopeConsentFixtures.facts(cursorDefault: false))
            XCTAssertNil(notice())
        }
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

    /// #3496: the menu's answer to Refresh ends with the next reading, also when a sign-in or a permission brings that
    /// reading before the time it named. The answer of one tool waits for a reading of that tool.
    func testANewerReadingTakesTheMenusAnswerAwayBeforeItsTime() throws {
        let controller = makeController()
        let now = Date(timeIntervalSince1970: 1_000)
        controller.clock = { now }
        controller.receiveAcceptedRows(try rows("2026-10-29T12:00:00Z"))
        let waiting = RetryNotice(text: .init("wait", "等"), short: .init("wait", "等"), until: now.addingTimeInterval(240))
        for tool in [ScopeConsentController.everyTool, "kiro"] { controller.setRetryNotice(waiting, tool: tool) }
        controller.receiveAcceptedRows(try rows("2026-10-29T12:00:00Z"))
        XCTAssertEqual(controller.retryNotice(tool: ScopeConsentController.everyTool), waiting, "the same reading answers nothing")
        controller.receiveAcceptedRows(try rows("2026-10-29T12:01:00Z"))
        XCTAssertNil(controller.retryNotice(tool: ScopeConsentController.everyTool), "a read has started since")
        XCTAssertEqual(controller.retryNotice(tool: "kiro"), waiting, "Kiro was not read")
    }

    /// So does the promised read when a sign-in or a permission brings it forward and it fails: the last reading keeps its
    /// time and only the failure is new. A failure from before the answer, or of a tool it says nothing about, is no such read.
    func testAFailedReadTakesTheAnswerThatPromisedItAwayBeforeItsTime() throws {
        let utc = try XCTUnwrap(TimeZone(identifier: "UTC")), every = ScopeConsentController.everyTool
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-25T14:01:00Z"))
        for (waiting, failedAt, ends) in [("codex", "2026-12-25T14:00:59Z", false), ("codex", "2026-12-25T14:02:00.5Z", true),
                                          ("kiro", "2026-12-25T14:02:00.5Z", false)] {
            let controller = makeController()
            controller.clock = { now }
            controller.receiveAcceptedRows(try rows("2026-12-25T13:00:00Z", failedAt: "2026-12-25T14:00:07Z"))
            let scheduled = [try entry(waiting + ".runtime_usage", .cooldown)]
            controller.setRetryNotice(RetryNotice.reply(scheduled, tool: nil, timeZone: utc), tool: every)
            controller.setRetryNotice(RetryNotice.reply(scheduled, tool: waiting, timeZone: utc), tool: waiting)
            controller.setRetryNotice(RetryNotice.unanswered, tool: "cursor")
            for tool in [every, waiting] { XCTAssertNotNil(controller.retryNotice(tool: tool), "\(waiting) \(failedAt)") }
            controller.receiveAcceptedRows(try rows("2026-12-25T13:00:00Z", failedAt: failedAt))
            for tool in [every, waiting] { XCTAssertEqual(controller.retryNotice(tool: tool) == nil, ends, "\(tool): \(waiting) \(failedAt)") }
            XCTAssertEqual(controller.retryNotice(tool: "cursor"), RetryNotice.unanswered)
        }
    }

    private func rows(_ observedAt: String, failedAt: String? = nil) throws -> WireRowsSnapshot {
        var url = URL(fileURLWithPath: #filePath)
        for _ in 0..<6 { url.deleteLastPathComponent() }
        let file = url.appendingPathComponent("schema/app-cli/captures/WireRowsSnapshot.json")
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
        var projection = try XCTUnwrap(json["projection"] as? [String: Any])
        var row = try XCTUnwrap((projection["rows"] as? [[String: Any]])?.first)
        var account = try XCTUnwrap((row["accounts"] as? [[String: Any]])?.first)
        account["observedAt"] = observedAt
        if let failedAt {
            var failure = try XCTUnwrap(account["lastFailure"] as? [String: Any])
            failure["code"] = "timeout"; failure["at"] = failedAt
            account["lastFailure"] = failure
        }
        row["accounts"] = [account]; projection["rows"] = [row]; json["projection"] = projection
        return try WireDecoder.decode(WireRowsSnapshot.self, from: JSONSerialization.data(withJSONObject: json))
    }
}
