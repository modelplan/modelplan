// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanEngineClient
import ModelPlanWire
import XCTest
@testable import ModelPlanSettings

/// #3001: a tool that was never read can be switched off, and once it is paused its row says so and names the last cause.
@MainActor final class NeverReadRowTests: XCTestCase {
    private let sentence = SettingsText("Never read successfully; automatic reading is paused. No subscription any more?",
                                        "从未读取成功，已暂停自动读取。订阅已经停了？")

    private func find(_ root: NSView, _ id: String) -> NSView? {
        if root.accessibilityIdentifier() == id { return root }
        return root.subviews.lazy.compactMap { self.find($0, id) }.first
    }
    private func button(_ root: NSView, _ id: String) throws -> ConnectionButton {
        try XCTUnwrap(find(root, id) as? ConnectionButton, id)
    }

    /// The row the engine publishes for a paused tool: no account, so it is unverified.
    private func paused(_ tool: String = "cursor", _ name: String = "Cursor", lastCause: String? = nil) -> SettingsSubscription {
        SettingsSubscription(id: tool, name: .init(name, name), vendor: tool, source: .unavailable,
                             isUnstable: true, cause: .words("never_read", tool: tool, lastCause: lastCause), tool: tool)
    }

    private func model(_ subscription: SettingsSubscription? = nil) -> SubscriptionRowModel {
        let subscription = subscription ?? paused()
        return SubscriptionRowModel.build(subscriptions: [subscription], orderedIDs: [subscription.id], hiddenIDs: [], tools: [], facts: [:],
                                          isReading: { _ in true }, name: { .init($0, $0) })
    }

    func testPausedKiroStartupExitShowsTheEngineStepBesideBothControls() throws {
        let reason = try RowsReason(code: .neverRead, text: .init(
            en: "Never read successfully; automatic reading is paused. Last try: Kiro CLI exited during startup (exit code 2).",
            zh: "从未读取成功，已暂停自动读取。上次尝试：Kiro CLI 在启动时退出（退出码 2）。"), lastCause: .closed)
        let step = try RowsNextStep(action: .refresh, text: .init(en: "Update Kiro CLI, then refresh", zh: "更新 Kiro CLI 后刷新"))
        let cause = ReaderCause(reason, nextStep: step)
        let sub = SettingsSubscription(id: "kiro", name: .init("Kiro", "Kiro"), source: .unavailable,
                                       isUnstable: true, cause: cause, tool: "kiro")
        let built = model(sub)
        let row = try XCTUnwrap(built.added.first)
        XCTAssertNil(row.causeFix)
        XCTAssertEqual(row.withCapabilityFix.fix?.target, .retry)
        let tool = FirstRunTool(tool: "kiro", scopes: ["kiro.local"], routes: [], block: nil, promptsKeychain: false, detected: true)
        let pending = SubscriptionRowModel.build(subscriptions: [], orderedIDs: [], hiddenIDs: [], tools: [tool],
                                                 facts: ["kiro": .init(state: .off, cause: cause)],
                                                 isReading: { _ in true }, name: { _ in sub.name })
        for language in [SettingsLanguage.english, .chinese] {
            let expected = cause.reason.value(language) + " · " + (try XCTUnwrap(cause.nextStep)).value(language)
            XCTAssertEqual(row.status.value(language), expected)
            XCTAssertEqual(row.capability?.line?.value(language), expected)
            XCTAssertEqual(pending.added.first?.status.value(language), expected)
            let view = SubscriptionRowsView(.init(model: built, language: language, mark: { _ in NSView() }, toolName: { _ in .init("", "") },
                lockedReason: { _ in nil }, canMutate: true, canSave: true, canResetOrder: false, fixAvailable: { _ in true },
                notInstalledExpanded: false, notices: [:], handlers: .init(), highlightedID: nil, mayRead: { _ in true }))
            let status = try XCTUnwrap(find(view, "subscriptions.status.kiro") as? NSTextField)
            XCTAssertEqual(status.stringValue, expected)
            XCTAssertEqual(try button(view, "subscriptions.fix.kiro").title, language == .english ? "Try again" : "再试一次")
            XCTAssertEqual(try button(view, "subscriptions.switchOff.kiro").title, language == .english ? "Switch off" : "关掉")
        }
    }

    /// The opened row lists Retry unless the row already draws it, as its own button or as its fix; never both.
    func testTheOpenedHostedRowKeepsRetryExactlyOnce() throws {
        struct Case {
            let name: String, cause: ReaderCause, actions: [String], canFix: Bool, shown: [String]
        }
        func never(_ last: String?) -> ReaderCause { .words("never_read", tool: "kiro", lastCause: last) }
        let cases: [Case] = [
            .init(name: "permissions leads", cause: never("file_unreadable"), actions: ["permissions", "retry"], canFix: true,
                  shown: ["permissions", "retry"]),
            .init(name: "update leads", cause: never("schema_changed"), actions: ["update", "retry"], canFix: true,
                  shown: ["update", "retry"]),
            .init(name: "the row's fix is Retry", cause: never(nil), actions: ["retry"], canFix: true, shown: ["fix"]),
            .init(name: "Retry under the cause's step", cause: never("not_signed_in"), actions: ["retry"], canFix: true,
                  shown: ["causeFix", "fix"]),
            .init(name: "the closed row's Retry", cause: never(nil), actions: ["retry"], canFix: false, shown: ["retry"]),
        ]
        func identifiers(_ root: NSView) -> [String] {
            if let button = root as? NSButton { return [button.accessibilityIdentifier()] }
            return root.subviews.flatMap { identifiers($0) }
        }
        for item in cases {
            let management = SettingsScopeConsentView.SubscriptionManagement(
                tool: "kiro", details: [], actions: item.actions, notice: nil, needsInspection: false,
                removed: false, pending: false, request: nil, perform: { _, _ in })
            let subscription = SettingsSubscription(id: "kiro", name: .init("Kiro", "Kiro"), vendor: "kiro", source: .unavailable,
                                                    isUnstable: true, cause: item.cause, tool: "kiro")
            let view = SubscriptionRowsView(.init(
                model: model(subscription), language: .english, mark: { _ in NSView() }, toolName: { _ in .init("", "") },
                lockedReason: { _ in nil }, canMutate: true, canSave: true, canResetOrder: false,
                fixAvailable: { _ in item.canFix }, notInstalledExpanded: false, notices: [:], handlers: .init(),
                highlightedID: nil, management: ["kiro": management], expandedDetails: ["kiro"], look: PlainHostedLook(),
                mayRead: { _ in true }))
            let row = try XCTUnwrap(find(view, "subscriptions.row.kiro"), item.name)
            let drawn = identifiers(row)
            for action in ["fix", "causeFix", "permissions", "update", "retry"] {
                let count = drawn.filter { $0 == "subscriptions." + action + ".kiro" }.count
                XCTAssertEqual(count, item.shown.contains(action) ? 1 : 0, item.name + ": " + action)
            }
        }
    }

    func testThePausedRowSaysSoAndIsNoReminder() throws {
        let row = try XCTUnwrap(model().added.first)
        XCTAssertEqual(row.status, sentence)
        XCTAssertEqual(row.capability?.line, sentence)
        XCTAssertNil(row.causeFix, "no cause is known, so there is no button of its own")
        XCTAssertEqual(row.capability?.diagnosis, "cursor · never_read")
        XCTAssertEqual(row.withCapabilityFix.fix?.action.english, "Try again")
        XCTAssertEqual(row.withCapabilityFix.fix?.target, .retry)
        XCTAssertFalse(row.needsAttention)
    }

    /// The pause does not hide a cause the user can act on: the line names it, its button stays beside "Try again" and
    /// "Switch off", the diagnosis keeps the code, and the question about the subscription is left out.
    func testThePausedRowNamesTheCauseAndKeepsItsButton() throws {
        let cases: [(tool: String, name: String, cause: String, line: SettingsText, button: SettingsText, target: RowFixTarget)] = [
            ("kiro", "Kiro", "not_signed_in",
             .init("Never read successfully; automatic reading is paused. Last try: not signed in.", "从未读取成功，已暂停自动读取。上次尝试：未登录。"),
             .init("Sign in to kiro-cli", "登录 Kiro 命令行工具"), .explain),
        ]
        for item in cases {
            let built = model(paused(item.tool, item.name, lastCause: item.cause))
            let row = try XCTUnwrap(built.added.first)
            XCTAssertEqual(row.status, item.line)
            XCTAssertEqual(row.capability?.line, item.line)
            XCTAssertEqual(row.capability?.diagnosis, "\(item.tool) · never_read · \(item.cause)")
            XCTAssertEqual(row.withCapabilityFix.fix?.action.english, "Try again")
            for language in [SettingsLanguage.english, .chinese] {
                var pressed: [RowFixTarget] = []
                var handlers = SubscriptionRowsView.Handlers()
                handlers.fix = { if let target = $0.withCapabilityFix.fix?.target { pressed.append(target) } }
                let view = SubscriptionRowsView(.init(model: built, language: language, mark: { _ in NSView() }, toolName: { _ in .init("", "") },
                    lockedReason: { _ in nil }, canMutate: true, canSave: true, canResetOrder: false, fixAvailable: { _ in true },
                    notInstalledExpanded: false, notices: [:], handlers: handlers, highlightedID: nil, mayRead: { _ in true }))
                let status = try XCTUnwrap(find(view, "subscriptions.status." + item.tool) as? NSTextField)
                XCTAssertEqual(status.stringValue, item.line.value(language))
                let own = try button(view, "subscriptions.causeFix." + item.tool)
                XCTAssertEqual(own.title, item.button.value(language))
                _ = try button(view, "subscriptions.fix." + item.tool)
                _ = try button(view, "subscriptions.switchOff." + item.tool)
                own.invoke?()
                XCTAssertEqual(pressed, [item.target], "the host gets the cause's own step, not \"Try again\"")
            }
        }
    }

    /// One retry link: where the cause's own button would only read again, the row keeps "Try again" alone.
    func testACauseWhoseButtonOnlyReadsAgainAddsNoSecondLink() throws {
        let cases: [(cause: String, line: SettingsText)] = [
            ("network", .init("Never read successfully; automatic reading is paused. Last try: can't reach the service.",
                              "从未读取成功，已暂停自动读取。上次尝试：连不上服务。")),
            ("http_429", .init("Never read successfully; automatic reading is paused. Last try: the provider is limiting requests.",
                               "从未读取成功，已暂停自动读取。上次尝试：服务商正在限制请求。")),
        ]
        for item in cases {
            let built = model(paused(lastCause: item.cause))
            let row = try XCTUnwrap(built.added.first)
            XCTAssertEqual(row.status, item.line)
            XCTAssertEqual(row.capability?.line, item.line)
            XCTAssertEqual(row.capability?.diagnosis, "cursor · never_read · \(item.cause)")
            for language in [SettingsLanguage.english, .chinese] {
                let view = SubscriptionRowsView(.init(model: built, language: language, mark: { _ in NSView() }, toolName: { _ in .init("", "") },
                    lockedReason: { _ in nil }, canMutate: true, canSave: true, canResetOrder: false, fixAvailable: { _ in true },
                    notInstalledExpanded: false, notices: [:], handlers: .init(), highlightedID: nil, mayRead: { _ in true }))
                XCTAssertNil(find(view, "subscriptions.causeFix.cursor"), item.cause)
                XCTAssertEqual(try button(view, "subscriptions.fix.cursor").title, language == .english ? "Try again" : "再试一次")
                _ = try button(view, "subscriptions.switchOff.cursor")
            }
        }
    }

    /// The question about the subscription is asked only when the last cause does not explain the failure, and a cause
    /// whose only step is reading again adds no second button.
    func testOnlyAnUnexplainedCauseAsksAboutTheSubscription() throws {
        for cause in ["not_signed_in", "login_expired", "network", "runtime_missing", "keychain_temporarily_unavailable"] {
            let line = ReaderCause.words("never_read", tool: "kiro", lastCause: cause).reason
            XCTAssertFalse(line.english.contains("any more?"), line.english)
            XCTAssertFalse(line.english.contains("retry on its own"), line.english)
            XCTAssertFalse(line.chinese.contains("自动重试"), line.chinese)
        }
        for cause in ["closed", "rpc_error", "other"] {
            let line = ReaderCause.words("never_read", tool: "kiro", lastCause: cause).reason
            XCTAssertTrue(line.english.hasSuffix("No subscription any more?"), line.english)
            XCTAssertTrue(line.chinese.hasSuffix("订阅已经停了？"), line.chinese)
            XCTAssertNil(try XCTUnwrap(model(paused("kiro", "Kiro", lastCause: cause)).added.first).causeFix, cause)
        }
    }

    /// Before there is any subscription, and on the first-run list, the cause comes from the engine's row facts.
    func testTheFirstRunListAndTheRowWithoutASubscriptionNameTheCause() throws {
        let tool = FirstRunTool(tool: "kiro", scopes: ["kiro.local"], routes: [], block: nil, promptsKeychain: false, detected: true)
        let facts = ToolRowFacts(state: .off, cause: .words("never_read", tool: "kiro", lastCause: "not_signed_in"))
        let line = SettingsText("Never read successfully; automatic reading is paused. Last try: not signed in.",
                                "从未读取成功，已暂停自动读取。上次尝试：未登录。")
        XCTAssertEqual(SubscriptionRowModel.prerequisite(tool: tool, name: "Kiro", facts: facts).text, line)
        let pending = SubscriptionRowModel.build(subscriptions: [], orderedIDs: [], hiddenIDs: [], tools: [tool], facts: ["kiro": facts],
                                                 isReading: { _ in true }, name: { _ in .init("Kiro", "Kiro") })
        let row = try XCTUnwrap(pending.added.first)
        XCTAssertEqual(row.status, line)
        XCTAssertEqual(row.fix?.action.english, "Try again")
        XCTAssertEqual(row.causeFix?.action.english, "Sign in to kiro-cli")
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

    /// #3151: the new window's two-line row keeps the cause's button, "Switch off" and the switch that stops reading.
    func testTheTwoLineRowKeepsTheCausesButtonAndBothWaysOut() throws {
        var stopped: [String] = [], shown: [String] = [], pressed: [RowFixTarget] = []
        var handlers = SubscriptionRowsView.Handlers()
        handlers.stopReading = { stopped.append($0) }
        handlers.setVisible = { id, _ in shown.append(id) }
        handlers.fix = { if let target = $0.withCapabilityFix.fix?.target { pressed.append(target) } }
        let view = SubscriptionRowsView(.init(
            model: model(paused("kiro", "Kiro", lastCause: "not_signed_in")), language: .english, mark: { _ in NSView() },
            toolName: { _ in .init("", "") }, lockedReason: { _ in .init("Unverified", "未验证") }, canMutate: true, canSave: true,
            canResetOrder: false, fixAvailable: { _ in true }, notInstalledExpanded: false, notices: [:], handlers: handlers,
            highlightedID: nil, expandedDetails: ["kiro"], look: PlainHostedLook(), mayRead: { _ in true }))
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 432, height: 500), styleMask: .titled,
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = view
        window.orderFront(nil)
        defer { window.close() }
        let toggle = try XCTUnwrap(find(view, "subscriptions.visible.kiro") as? NSSwitch)
        XCTAssertTrue(toggle.isEnabled, "a tool that was never read can be switched off")
        XCTAssertEqual(toggle.state, .on, "it is being read")
        XCTAssertTrue(toggle.sendAction(toggle.action, to: toggle.target))
        try button(view, "subscriptions.switchOff.kiro").invoke?()
        try button(view, "subscriptions.causeFix.kiro").invoke?()
        _ = try button(view, "subscriptions.fix.kiro")
        XCTAssertEqual(stopped, ["kiro", "kiro"])
        XCTAssertEqual(pressed, [.explain])
        XCTAssertEqual(shown, [], "there is no subscription to show or hide")
        for id in ["subscriptions.added.note", "subscriptions.status.kiro"] {
            let line = try XCTUnwrap(find(view, id) as? SettingsHostedLabel, id)
            XCTAssertTrue(line.printsLikeWindow, id + " is printed as the window prints its rows")
        }
        for part in ReaderCapability.allCases {
            let cell = try XCTUnwrap(find(view, "subscriptions.cap." + part.rawValue + ".kiro"))
            XCTAssertTrue(cell.accessibilityLabel()?.contains(part.title.english) == true)
        }
    }

    /// A paused row with a sign-in problem offers that repair alone.
    func testTheClosedHostedRowOffersOnlyTheCausesStep() throws {
        let view = SubscriptionRowsView(.init(
            model: model(paused("kiro", "Kiro", lastCause: "not_signed_in")), language: .english, mark: { _ in NSView() },
            toolName: { _ in .init("", "") }, lockedReason: { _ in .init("Unverified", "未验证") }, canMutate: true, canSave: true,
            canResetOrder: false, fixAvailable: { _ in true }, notInstalledExpanded: false, notices: [:], handlers: .init(),
            highlightedID: nil, look: PlainHostedLook(), mayRead: { _ in true }))
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 432, height: 500), styleMask: .titled,
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = view
        defer { window.close() }
        view.layoutSubtreeIfNeeded()
        XCTAssertNil(find(view, "subscriptions.switchOff.kiro"), "the row is closed")
        let own = try button(view, "subscriptions.causeFix.kiro")
        XCTAssertEqual(own.title, "Sign in to kiro-cli")
        XCTAssertNil(find(view, "subscriptions.fix.kiro"))
        XCTAssertNil(find(view, "subscriptions.retry.kiro"))
        XCTAssertTrue(view.bounds.contains(own.convert(own.bounds, to: view)))
        for part in ReaderCapability.allCases {
            let cell = try XCTUnwrap(find(view, "subscriptions.cap." + part.rawValue + ".kiro") as? NSStackView)
            let word = try XCTUnwrap(cell.arrangedSubviews.last as? NSTextField)
            XCTAssertEqual(word.font?.pointSize, 11)
            func width(_ label: NSView) -> CGFloat {
                label.alignmentRect(forFrame: NSRect(origin: .zero, size: label.fittingSize)).width
            }
            let mark = cell.arrangedSubviews.dropLast().reduce(CGFloat(0)) { $0 + width($1) + cell.spacing }
            // #4291: the word of a part that waits for permission, in both languages.
            let permission = CapabilityCell(capability: part, mark: .hollow, word: .init("Needs permission", "需要授权"), isProblem: true).tableWord
            for said in [part == .quota ? "Unavailable" : "Not offered", permission.english, permission.chinese] {
                let longest = NSTextField(labelWithString: said)
                longest.font = word.font
                XCTAssertLessThanOrEqual(mark + width(longest), cell.frame.width + 1, said)
            }
        }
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

/// The least a hosting window supplies: the rows' actions do not depend on how it draws.
@MainActor final class PlainHostedLook: SettingsHostedLook {
    func font(_ role: SettingsHostedText) -> NSFont { .systemFont(ofSize: 13) }
    func color(_ role: SettingsHostedText) -> NSColor { .labelColor }
    func keySize(_ title: String, narrow: Bool) -> NSSize { NSSize(width: narrow ? 26 : 80, height: 26) }
    func drawKey(_ title: String, in bounds: NSRect, pressed: Bool, enabled: Bool, focused: Bool) {}
    func switchSize(_ labels: [String]) -> NSSize { NSSize(width: 92, height: 24) }
    func drawSwitch(_ labels: [String], selected: Int, in bounds: NSRect, enabled: Bool, focused: Bool) {}
    func popupSize(_ title: String) -> NSSize { NSSize(width: 80, height: 26) }
    func drawPopup(_ title: String, in bounds: NSRect, pressed: Bool, enabled: Bool, focused: Bool) {}
    func drawField(in bounds: NSRect) {}
    func drawGroupLine(in bounds: NSRect) {}
}
