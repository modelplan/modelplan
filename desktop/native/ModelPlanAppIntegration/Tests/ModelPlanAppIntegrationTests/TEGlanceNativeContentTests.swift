// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanWire
import XCTest
@testable import ModelPlanAppIntegration

/// The native face in the real Glance panel: AppKit's own events in, entries of the state machine out.
@MainActor final class TEGlanceNativeContentTests: XCTestCase {
    private var routed: [TEEntry] = []
    private var surface = WireOfflineSurfaces.loading.glance
    private var countsUsed = false
    private var resetRetired = false
    private var unread: [String] = []
    private var acknowledged: [[String]] = []
    private var wanted: [Bool] = []
    private var settings = 0
    private var managed = 0
    private var reviewed: [String] = []
    private var opened: [TEGlanceWindow] = []

    override func setUp() async throws {
        routed = []; unread = []; acknowledged = []; wanted = []; settings = 0; managed = 0; reviewed = []
        surface = try Self.scene("normal")
        tearDownOnMain { [self] in
            for glance in opened { glance.handOffToDeck() }
            opened = []
        }
    }

    private static func scene(_ name: String) throws -> WireSurface {
        struct Fixture: Decodable {
            struct Scene: Decodable { let name: String; let surfaces: WireSurfaces }
            let scenes: [Scene]
        }
        let data = try SurfaceScenes.data()
        return try XCTUnwrap(JSONDecoder().decode(Fixture.self, from: data).scenes.first { $0.name == name }, name).surfaces.glance
    }

    private func content(chinese: Bool = false, update: UUID? = nil, read: Bool = false,
                         viewUpdate: @escaping @MainActor (UUID) -> Void = { _ in },
                         onAlerts: @escaping (Bool) -> Void = { _ in }) -> TEGlanceNativeContent {
        let content = TEGlanceNativeContent(environment: .init(
            display: { [unowned self] in (surface, countsUsed) },
            want: { [unowned self] in wanted.append($0 != nil) },
            alerts: { [unowned self] _, _, chinese, used in
                onAlerts(used)
                if let update {
                    let version = chinese ? "1.0 测试版 9" : "1.0 Beta 9"
                    return TEGlanceAlerts(records: [], hidden: [], update: .init(id: update, read: read, version: version), inputs: [],
                                          runOuts: [:], names: [:], now: Date(), chinese: chinese)
                }
                let limit = unread.count > TEGlanceAlerts.most ? TEGlanceAlerts.most - 1 : TEGlanceAlerts.most
                return TEGlanceAlerts(rows: unread.prefix(limit).map { .init(id: $0, memberID: $0, name: $0, message: "", time: "") },
                                      ids: unread, update: nil, chinese: chinese)
            },
            acknowledge: { [unowned self] ids, _ in acknowledged.append(ids) },
            chinese: { chinese }, dark: { false }, zaiMarkEnabled: true, now: { Date(timeIntervalSince1970: 1_797_000_000) },
            retiredReset: { [unowned self] _, _ in resetRetired },
            addSubscription: { [unowned self] in settings += 1 },
            manageSubscriptions: { [unowned self] in managed += 1 },
            reviewConsent: { [unowned self] in reviewed.append($0) }, viewUpdate: viewUpdate))
        content.enabled = true
        return content
    }

    private func open(_ content: TEGlanceNativeContent) async throws -> (TEGlanceWindow, TEGlancePanel) {
        var environment = TEGlanceWindow.Environment()
        environment.visibleFrame = { _ in CGRect(x: 0, y: 0, width: 1512, height: 958) }
        environment.route = { [unowned self] in routed.append($0) }
        let glance = TEGlanceWindow(environment: environment)
        glance.content = content
        content.route = { [weak glance] in glance?.environment.route($0) }
        glance.show(origin: .mark, offersDeck: false, display: nil)
        opened.append(glance)
        try await waitFor(.open, glance)
        return (glance, try XCTUnwrap(glance.panel))
    }

    /// Yield the main actor so Glance's queued animation completion can enable input. A nested run loop
    /// inside a main-actor job cannot drain that queue. Same allowance as TEGlanceWindowTests.
    private func waitFor(_ phase: TEGlanceWindow.Phase, _ glance: TEGlanceWindow, file: StaticString = #filePath, line: UInt = #line) async throws {
        let deadline = Date().addingTimeInterval(15)
        while glance.phase != phase, Date() < deadline { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertEqual(glance.phase, phase, file: file, line: line)
    }

    /// `point` is in the points of the face, from the top left.
    private func mouse(_ type: NSEvent.EventType, _ point: CGPoint, _ panel: NSPanel) throws -> NSEvent {
        try XCTUnwrap(NSEvent.mouseEvent(with: type, location: CGPoint(x: point.x, y: TEGlanceFace.size.height - point.y), modifierFlags: [],
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber, context: nil, eventNumber: 1, clickCount: 1,
            pressure: type == .leftMouseUp ? 0 : 1))
    }

    private func click(_ point: CGPoint, _ panel: TEGlancePanel) throws {
        panel.sendEvent(try mouse(.leftMouseDown, point, panel))
        panel.sendEvent(try mouse(.leftMouseUp, point, panel))
    }

    private func press(_ panel: TEGlancePanel, _ code: UInt16, _ characters: String, _ flags: NSEvent.ModifierFlags = [], repeats: Bool = false) throws {
        panel.sendEvent(try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags,
            timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: panel.windowNumber, context: nil, characters: characters,
            charactersIgnoringModifiers: characters, isARepeat: repeats, keyCode: code)))
    }

    private let secondRow = CGPoint(x: 100, y: 52 + 40 + 48 + 20)
    private let alertsKey = CGPoint(x: 230, y: 32), panelKey = CGPoint(x: 318, y: 32)

    func testPressingTheUpdateAlertOpensItsOfferInBothLanguages() async throws {
        for chinese in [false, true] {
            let id = UUID()
            var opened: [UUID] = []
            let content = content(chinese: chinese, update: id, viewUpdate: { opened.append($0) })
            let (glance, panel) = try await open(content)
            try click(alertsKey, panel)
            let view = try XCTUnwrap(content.view as? TEGlanceFaceView)
            let row = try XCTUnwrap(view.face?.elements.first { $0.target == .alert(id.uuidString) })
            XCTAssertEqual(row.action, .viewUpdate(id))
            try click(CGPoint(x: row.frame.midX, y: row.frame.midY), panel)
            XCTAssertEqual(opened, [id])
            withExtendedLifetime(glance) {}
        }
    }

    func testReadUpdateStillOpensInBothLanguages() async throws {
        for chinese in [false, true] {
            let id = UUID()
            var opened: [UUID] = []
            let content = content(chinese: chinese, update: id, read: true, viewUpdate: { opened.append($0) })
            let (_, panel) = try await open(content)
            try click(alertsKey, panel)
            let view = try XCTUnwrap(content.view as? TEGlanceFaceView)
            let row = try XCTUnwrap(view.face?.elements.first { $0.target == .alert(id.uuidString) })
            XCTAssertEqual(row.spoken, chinese ? "ModelPlan｜有新版本 1.0 测试版 9 ›" : "ModelPlan｜update available 1.0 Beta 9 ›")
            XCTAssertEqual(view.face?.alerts?.count, 0)
            try click(CGPoint(x: row.frame.midX, y: row.frame.midY), panel)
            XCTAssertEqual(opened, [id])
        }
    }

    func testFullPanelOpensOnReleaseAndSlidingOffCancels() async throws {
        let content = content()
        let (_, panel) = try await open(content)
        var presses: [Bool] = []
        content.panelPress = { presses.append($0) }
        panel.sendEvent(try mouse(.mouseMoved, panelKey, panel))
        XCTAssertTrue(presses.isEmpty)
        panel.sendEvent(try mouse(.leftMouseDown, panelKey, panel))
        XCTAssertEqual(presses, [true])
        XCTAssertTrue(routed.isEmpty)
        panel.sendEvent(try mouse(.leftMouseDragged, secondRow, panel))
        XCTAssertEqual(presses, [true, false])
        panel.sendEvent(try mouse(.leftMouseDragged, panelKey, panel))
        panel.sendEvent(try mouse(.leftMouseUp, panelKey, panel))
        XCTAssertTrue(routed.isEmpty)
        try click(panelKey, panel)
        XCTAssertEqual(routed, [.glanceToDeck])
    }

    func testNineSubscriptionsOpenThePageOfTheFirstOmittedRowByClickAndReturn() async throws {
        surface = try Self.scene("nine")
        let content = content()
        let (_, panel) = try await open(content)
        let view = try XCTUnwrap(content.view as? TEGlanceFaceView)
        let last = try XCTUnwrap(view.face?.elements.first { $0.target == .row("#7") })
        try click(CGPoint(x: last.frame.midX, y: last.frame.midY), panel)
        for _ in 0..<8 { try press(panel, 48, "\t") }
        XCTAssertEqual(content.interaction.focused, last.target)
        try press(panel, 36, "\r")
        var surfaces = TEOpenSurfaces()
        surfaces.glance = true
        XCTAssertEqual(routed.count, 2)
        for entry in routed {
            XCTAssertEqual(TESurfaceRule.effects(entry, open: surfaces), [.expandGlance(scope: .allFromGlance(7))])
        }
        try click(panelKey, panel)
        XCTAssertEqual(routed.last, .glanceToDeck)
    }

    func testOpenAlertsFollowTheAcceptedDisplayOnRefresh() throws {
        var alertModes: [Bool] = []
        let content = content(onAlerts: { alertModes.append($0) })
        content.willShow(offersDeck: false) {}
        defer { content.didHide() }
        content.perform(.toggleAlerts)
        let view = try XCTUnwrap(content.view as? TEGlanceFaceView)
        XCTAssertNotNil(view.face?.alerts)
        XCTAssertEqual(alertModes.last, false)
        surface = try Self.scene("counted_used")
        countsUsed = true
        content.refresh()
        XCTAssertEqual(view.face?.countsUsed, true)
        XCTAssertNotNil(view.face?.alerts)
        XCTAssertEqual(alertModes.last, true)
    }

    func testAnAlertArrivingInAnEmptyOpenListStaysUnread() async throws {
        for chinese in [false, true] {
            unread = []
            acknowledged = []
            let content = content(chinese: chinese)
            let (_, panel) = try await open(content)
            let view = try XCTUnwrap(content.view as? TEGlanceFaceView)
            try click(alertsKey, panel)
            unread = ["new"]
            content.refresh()
            let face = try XCTUnwrap(view.face)
            let hint = chinese ? "再按收起，本次提醒标为已读" : "Press again to close and mark these as read"
            XCTAssertEqual(face.alerts?.hint, hint)
            let note = chinese ? "之后新到的仍算未读" : "New alerts stay unread"
            XCTAssertEqual(face.summary, (chinese ? "1 条未读提醒 " : "1 unread alert ") + hint + " " + note)
            try click(alertsKey, panel)
            XCTAssertEqual(acknowledged, [[]])
            XCTAssertEqual(view.face?.unread, true)
        }
    }

    func testAClickOnARowOpensItAndAKeyDoesItsOwnThing() async throws {
        let content = content()
        let (_, panel) = try await open(content)
        try click(secondRow, panel)
        XCTAssertEqual(routed, [.glanceOpenMember(surface.rows[1].memberId)])
        try click(panelKey, panel)
        XCTAssertEqual(routed.last, .glanceToDeck)
        XCTAssertEqual(routed.count, 2)
        // Pressed on a row, let go on another.
        panel.sendEvent(try mouse(.leftMouseDown, secondRow, panel))
        panel.sendEvent(try mouse(.leftMouseUp, CGPoint(x: 100, y: secondRow.y - 48), panel))
        XCTAssertEqual(routed.count, 2)
    }

    /// The pull takes the pointer from the row under it, whether it hands over or springs back.
    func testAPullThatBeganOnARowOpensNoRow() async throws {
        let content = content()
        let (glance, panel) = try await open(content)
        for (distance, entries) in [(CGFloat(40), [TEEntry]()), (80, [.glanceTearOff])] {
            let end = CGPoint(x: secondRow.x, y: secondRow.y + distance)
            panel.sendEvent(try mouse(.leftMouseDown, secondRow, panel))
            XCTAssertTrue(content.interaction.isPressing)
            panel.sendEvent(try mouse(.leftMouseDragged, end, panel))
            XCTAssertFalse(content.interaction.isPressing)
            panel.sendEvent(try mouse(.leftMouseUp, end, panel))
            XCTAssertEqual(routed, entries)
            XCTAssertEqual(glance.phase, .open)
        }
        // Esc in the middle of a pull ends the pull alone.
        routed = []
        panel.sendEvent(try mouse(.leftMouseDown, secondRow, panel))
        panel.sendEvent(try mouse(.leftMouseDragged, CGPoint(x: secondRow.x, y: secondRow.y + 90), panel))
        try press(panel, 53, "\u{1b}")
        panel.sendEvent(try mouse(.leftMouseUp, CGPoint(x: secondRow.x, y: secondRow.y + 90), panel))
        XCTAssertEqual(routed, [])
    }

    func testAPanelThatLosesTheKeyboardForgetsItsPressAndItsPull() async throws {
        let content = content()
        let (_, panel) = try await open(content)
        for distance in [CGFloat(0), 90] {
            let end = CGPoint(x: secondRow.x, y: secondRow.y + distance)
            panel.sendEvent(try mouse(.leftMouseDown, secondRow, panel))
            if distance > 0 { panel.sendEvent(try mouse(.leftMouseDragged, end, panel)) }
            NotificationCenter.default.post(name: NSWindow.didResignKeyNotification, object: panel)
            panel.sendEvent(try mouse(.leftMouseUp, end, panel))
            XCTAssertEqual(routed, [])
        }
    }

    func testTabEnterAndSpace() async throws {
        let content = content()
        let (_, panel) = try await open(content)
        try press(panel, 36, "\r")
        XCTAssertEqual(routed, [.glanceToDeck], "Enter alone is the panel key")
        try press(panel, 48, "\t")
        try press(panel, 48, "\t")
        XCTAssertEqual(content.interaction.focused, .row(surface.rows[1].memberId))
        try press(panel, 49, " ")
        try press(panel, 49, " ", repeats: true)
        XCTAssertEqual(routed, [.glanceToDeck, .glanceOpenMember(surface.rows[1].memberId)])
        try press(panel, 48, "\u{19}", .shift)
        XCTAssertEqual(content.interaction.focused, .row(surface.rows[0].memberId))
    }

    func testRetiringAConclusionClearsFocusAndRemovesItsTabStop() async throws {
        surface = try Self.scene("announced")
        let content = content()
        let (_, panel) = try await open(content)
        for _ in 0...surface.rows.count { try press(panel, 48, "\t") }
        XCTAssertEqual(content.interaction.focused, .conclusion)

        resetRetired = true
        content.refresh()
        XCTAssertNil(content.interaction.focused)
        XCTAssertFalse(content.interaction.controls.contains { $0.target == .conclusion })
        try press(panel, 36, "\r")
        XCTAssertEqual(routed, [.glanceToDeck])
        for _ in 0...surface.rows.count { try press(panel, 48, "\t") }
        XCTAssertEqual(content.interaction.focused, .alertsKey)
    }

    func testAClickOnTheNameInTheConclusionAndTabReachItsSubscription() async throws {
        for name in ["normal", "announced"] {
            routed = []
            surface = try Self.scene(name)
            let subject = try XCTUnwrap(surface.subject)
            let content = content()
            let (_, panel) = try await open(content)
            try click(CGPoint(x: 80, y: 52 + 232 + 15), panel)
            XCTAssertEqual(routed, [.glanceOpenMember(subject.memberId)], name)
            for _ in 0...surface.rows.count { try press(panel, 48, "\t") }
            XCTAssertEqual(content.interaction.focused, .conclusion, name)
            try press(panel, 49, " ")
            XCTAssertEqual(routed, [.glanceOpenMember(subject.memberId), .glanceOpenMember(subject.memberId)], name)
        }
    }

    func testEachRowHasItsTooltipWhileAnotherAppIsActive() async throws {
        surface = try Self.scene("all_kept")
        let content = content()
        let (_, panel) = try await open(content)
        let face = try XCTUnwrap(content.view as? TEGlanceFaceView)
        XCTAssertTrue(panel.allowsToolTipsWhenApplicationIsInactive)
        XCTAssertNil(surface.subject)
        let summary = try XCTUnwrap(face.face?.summary)
        XCTAssertEqual(summary, "Nothing can be read now")
        let rowTips = surface.rows.compactMap(\.tooltip?.en)
        XCTAssertEqual(face.tips.values.sorted(), (rowTips + [summary]).sorted())
        let summaryTag = try XCTUnwrap(face.tips.first { $0.value == summary }?.key)
        XCTAssertEqual(face.view(face, stringForToolTip: summaryTag, point: .zero, userData: nil), summary)
        let children = try XCTUnwrap(face.accessibilityChildren() as? [NSAccessibilityElement])
        let spoken = children.filter { $0.accessibilityLabel() == summary }
        XCTAssertEqual(spoken.count, 1)
        let conclusion = try XCTUnwrap(spoken.first)
        XCTAssertEqual(conclusion.accessibilityRole(), .staticText)
        XCTAssertFalse(conclusion.accessibilityPerformPress())
        try click(CGPoint(x: 80, y: 52 + 232 + 15), panel)
        XCTAssertTrue(routed.isEmpty)
        let (tag, words) = try XCTUnwrap(face.tips.first { $0.value != summary })
        XCTAssertEqual(face.view(face, stringForToolTip: tag, point: .zero, userData: nil), words)
        XCTAssertEqual(words, "Can't reach the service · last ok 09:20")
        content.didHide()
        XCTAssertTrue(face.tips.isEmpty)
    }

    /// The tooltip is the sentence and its grey note. The line under the strip is on screen, so only VoiceOver has it.
    func testAnUnnamedConclusionSaysItsSentenceAndBasisUnderThePointer() throws {
        let cases: [(String, Bool, String?, String)] = [
            ("all_kept", false, "Nothing can be read now", "Nothing can be read now"),
            ("all_kept", true, "现在都读不到", "现在都读不到"),
            ("peak_one", false, "Lasts to the reset (at current pace)",
             "Lasts to the reset (at current pace) Hatching = peak, weekdays 10–18"),
            ("peak_one", true, "够用到下次重置（按当前速度）", "够用到下次重置 （按当前速度） 斜线 = 高峰 工作日 10–18"),
            ("empty", false, nil, ""),
            ("empty", true, nil, ""),
        ]
        for (name, chinese, words, spoken) in cases {
            surface = try Self.scene(name)
            XCTAssertNil(surface.subject, name)
            let content = content(chinese: chinese)
            content.willShow(offersDeck: false) {}
            let face = try XCTUnwrap(content.view as? TEGlanceFaceView)
            let shown = try XCTUnwrap(face.face, name)
            XCTAssertEqual(shown.summary, spoken, name)
            let rowTips = shown.elements.compactMap(\.tooltip)
            XCTAssertEqual(face.tips.values.sorted(), (rowTips + [words].compactMap { $0 }).sorted(), name)
            content.didHide()
        }
    }

    /// With nothing unread the alerts add no element, so only the summary says that the tooltips are others now.
    func testAlertsWithNothingUnreadTakeTheTooltipOfTheConclusionAway() async throws {
        surface = try Self.scene("all_kept")
        let content = content()
        let (_, panel) = try await open(content)
        let face = try XCTUnwrap(content.view as? TEGlanceFaceView)
        let words = "Nothing can be read now", rowTips = surface.rows.compactMap(\.tooltip?.en)
        XCTAssertEqual(face.tips.values.sorted(), (rowTips + [words]).sorted())
        try click(alertsKey, panel)
        XCTAssertTrue(content.takesEscape)
        XCTAssertEqual(face.tips.values.sorted(), rowTips.sorted())
        try click(alertsKey, panel)
        XCTAssertEqual(face.tips.values.sorted(), (rowTips + [words]).sorted())
    }

    func testClosingAcknowledgesOnlyRowsWithTheirOwnLine() async throws {
        unread = ["a", "b", "c", "d", "e"]
        let content = content()
        let (_, panel) = try await open(content)
        try click(alertsKey, panel)
        let view = try XCTUnwrap(content.view as? TEGlanceFaceView)
        XCTAssertEqual(view.face?.alerts?.more, "+2 more")
        try click(alertsKey, panel)
        XCTAssertEqual(acknowledged, [["a", "b", "c"]])
    }

    func testAlertsOpenCloseAndMarkAsReadWhatWasUnreadThen() async throws {
        unread = ["a", "b"]
        let content = content()
        let (_, panel) = try await open(content)
        try click(alertsKey, panel)
        XCTAssertTrue(content.takesEscape)
        XCTAssertEqual(acknowledged, [])
        // One more arrives while the list is open: nobody has seen it yet.
        unread = ["a", "b", "c"]
        content.refresh()
        let view = try XCTUnwrap(content.view as? TEGlanceFaceView)
        XCTAssertEqual(view.face?.alerts?.hint, "Press again to close and mark these as read")
        try click(alertsKey, panel)
        XCTAssertEqual(acknowledged, [["a", "b"]])
        XCTAssertFalse(content.takesEscape)
        // Esc closes the list and marks nothing; the next one is the Glance's own.
        try click(alertsKey, panel)
        try press(panel, 53, "\u{1b}")
        XCTAssertFalse(content.takesEscape)
        XCTAssertEqual(acknowledged.count, 1)
        XCTAssertEqual(routed, [])
        try press(panel, 53, "\u{1b}")
        XCTAssertEqual(routed, [.glanceEscape])
        // An alert opens its subscription.
        routed = []
        try click(alertsKey, panel)
        try click(CGPoint(x: 100, y: 52 + 232 + 37 + 10), panel)
        XCTAssertEqual(routed, [.glanceOpenMember("a")])
    }

    func testSubscriptionsRowBypassesTheAddFlow() async throws {
        surface = try Self.scene("nothing_to_show")
        let content = content()
        let (_, panel) = try await open(content)
        try click(CGPoint(x: 100, y: 52 + 40 + 20), panel)
        XCTAssertEqual(routed, [.glanceDismiss])
        XCTAssertEqual(settings, 0, "never enter the add flow")
        XCTAssertEqual(managed, 1)
    }

    func testAddOpensSettingsAndConsentOpensTheDeckOnTheTool() async throws {
        surface = try Self.scene("empty")
        let content = content()
        let (_, panel) = try await open(content)
        let firstRow = CGPoint(x: 100, y: 52 + 40 + 20)
        try click(firstRow, panel)
        XCTAssertEqual(settings, 1)
        XCTAssertEqual(routed, [.glanceDismiss])
        surface = try Self.scene("waiting")
        content.refresh()
        try click(firstRow, panel)
        XCTAssertEqual(reviewed, [surface.rows[0].rowId])
        XCTAssertEqual(routed, [.glanceDismiss, .menuOpenDeck])
    }

    /// Rows are asked for and kept only while the Glance is on screen, and it grows once they are there.
    func testItWaitsForTheRowsAndForgetsThemWhenItCloses() throws {
        surface = WireOfflineSurfaces.loading.glance
        let content = content(), rows = try Self.scene("normal")
        var ready = 0
        content.willShow(offersDeck: false) { ready += 1 }
        XCTAssertEqual(wanted.last, true)
        XCTAssertEqual(ready, 0)
        surface = rows
        content.refresh()
        content.refresh()
        XCTAssertEqual(ready, 1)
        let face = try XCTUnwrap(content.view as? TEGlanceFaceView)
        XCTAssertEqual(face.face?.surface.rows.count, rows.rows.count)
        XCTAssertEqual(face.accessibilityChildren()?.count, rows.rows.count + 4, "the rows, the conclusion and the two keys")
        content.didHide()
        XCTAssertNil(face.face)
        XCTAssertEqual(wanted.last, false)
        content.refresh()
        XCTAssertNil(face.face, "nothing comes back into a closed Glance")
    }
}
