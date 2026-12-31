// SPDX-License-Identifier: MIT
// #3515 (issue #3494): pictures of the real hover card with a reset row, and of the hosted Deck with the same two
// accounts, one arrived and one not. The engine is synthetic (D3494Scene). The capture harness sets the output
// directories; each capture is skipped without its own.
import AppKit
import ImageIO
import XCTest
import WebKit
@testable import ModelPlanCockpitWeb
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanSettings
import ModelPlanEngineClient
import ModelPlanEngineStore
import ModelPlanTEShell
import ModelPlanWire
@_spi(DockResourceChecks) @testable import ModelPlanAppIntegration

@MainActor final class D3515ResetArrivalCaptureTests: XCTestCase {
    private static let finishes: [(name: String, appearance: SettingsTheme)] = [("silver", .day), ("black", .night)]
    private static let locales: [(name: String, language: SettingsLanguage)] = [("en-US", .english), ("zh-CN", .chinese)]
    private static let a = "0123456789abcdef", b = "fedcba9876543210"
    private static let reset = "synthetic-reset-1"

    /// The account the card is of, and what its row says.
    private struct CardState {
        let name: String
        let event: [String: Any]
        var outOfDate = false
        let title: (english: String, chinese: String)
    }

    /// An open announcement that has arrived on the first account and not on the second.
    private static func announced(_ scene: D3494Scene) -> [String: Any] {
        scene.event(reset, "announced", published: -3_600, through: 3_600,
                    arrivals: [scene.arrived(a, at: -600), scene.answer(b, "not_arrived")])
    }

    func testCaptureTheResetArrivalCard() async throws {
        let out = try output("TEARRIVAL_CARD_OUTPUT")
        // Noon today: a time ten minutes earlier is named by its clock alone, the day before with its date.
        let scene = D3494Scene(now: try XCTUnwrap(Calendar.current.date(bySettingHour: 12, minute: 0, second: 0, of: Date())))
        let arrived = (english: "Reset on this account since ", chinese: "起已重置")
        let states: [CardState] = [
            CardState(name: "arrived-announced", event: Self.announced(scene), title: arrived),
            CardState(name: "arrived-confirmed", event: scene.event(Self.reset, "confirmed", published: -30,
                arrivals: [scene.arrived(Self.a, at: -600), scene.answer(Self.b, "not_arrived")]), title: arrived),
            CardState(name: "arrived-earlier-day", event: scene.event(Self.reset, "confirmed", published: -30,
                arrivals: [scene.arrived(Self.a, at: -86_400), scene.answer(Self.b, "not_arrived")]), title: arrived),
            CardState(name: "arrived-old-reading", event: Self.announced(scene), outOfDate: true, title: arrived),
            CardState(name: "confirmed-cannot-tell", event: scene.event(Self.reset, "confirmed", published: -900,
                arrivals: [scene.answer(Self.a, "cannot_tell"), scene.answer(Self.b, "not_arrived")]),
                title: (english: "Confirmation received ", chinese: "收到确认")),
        ]
        for state in states {
            for finish in Self.finishes {
                for (locale, language) in Self.locales {
                    let name = "card-\(state.name)-\(finish.name)-\(locale).png"
                    try await takeCard(scene, state, appearance: finish.appearance, language: language,
                                       to: out.appendingPathComponent(name))
                }
            }
        }
    }

    func testCaptureTheResetArrivalDeck() async throws {
        let out = try output("TEARRIVAL_DECK_OUTPUT")
        // The page reads this Mac's clock, so the Deck's scene is around the present instant.
        let scene = D3494Scene(now: Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970)))
        let waiting = scene.event(Self.reset, "announced", published: -3_600, through: 3_600,
                                  arrivals: [scene.answer(Self.a, "not_arrived"), scene.answer(Self.b, "not_arrived")])
        // The first account has already reset before the publication confirms it.
        var ahead = scene.event(Self.reset, "confirmed", published: -30,
            arrivals: [scene.arrived(Self.a, at: -600), scene.answer(Self.b, "not_arrived")])
        ahead["confirmedAt"] = scene.iso(-30)
        ahead["confirmedAtBasis"] = "published"
        let states = [("arrived", try cockpit(scene, Self.announced(scene))),
                      ("arrived-ahead", try cockpit(scene, ahead)), ("both-waiting", try cockpit(scene, waiting))]
        let root = Self.repository().appendingPathComponent("desktop/cockpit/.tmp/official")
        let manifest = try Data(contentsOf: root.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("d3515-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let owner = CockpitConsoleOwner(bundle: root,
            settingsStore: try SettingsStore(url: profile.appendingPathComponent("settings.json")))
        owner.hasSubscriptions = { true }
        let application = NSApplication.shared
        try standInForTheFrontWindow()
        let savedPolicy = application.activationPolicy()
        application.setActivationPolicy(.regular)
        defer { application.setActivationPolicy(savedPolicy) }

        for (state, data) in states {
            try await captureDeck(data, state: state, owner: owner, bundle: bundle, out: out)
        }
    }

    private func captureDeck(_ data: WireCockpitData, state: String, owner: CockpitConsoleOwner,
                             bundle: VerifiedCockpitBundle, out: URL) async throws {
        let application = NSApplication.shared
        for finish in Self.finishes {
            for (locale, language) in Self.locales {
                let dark = finish.appearance == .night
                owner.appearance = .init(theme: dark ? .night : .day, locale: language == .english ? .en : .zhCN, profile: .full,
                                         reduceMotion: true, size: .percent100, skin: dark ? .teBlack : .teSilver)
                let page = owner.makePage(context: try CockpitEngineContext(sessionID: UUID(), storeEpoch: "test", generation: 1),
                                          verified: bundle)
                defer { page.discard() }
                var rendered = false
                page.onFailure = { XCTFail("Page failure: \($0)") }
                page.onRendered = { rendered = true }
                page.onReady = { [weak page] in
                    if let ticket = page?.queryTicket { page?.display(data, ticket: ticket) }
                }
                page.open()
                application.activate(ignoringOtherApps: true)
                let window = try XCTUnwrap(page.window)
                window.center()
                window.makeKeyAndOrderFront(nil)
                try await wait("a rendered page") { rendered }
                let deck = try XCTUnwrap(window.contentView?.subviews.compactMap { $0 as? NativeDeckMount }.first)
                @MainActor func lamps() -> [String] { deck.lastFrame?.lamps.map(\.partId) ?? [] }
                @MainActor func lit(_ id: String) -> Bool { deck.lastFrame?.lamps.first { $0.partId == id + "-lamp" }?.state == .orange }
                // Both accounts have their key before the picture.
                try await wait("the Quota page with both accounts") { lit("key-page-quota") && lamps().contains("key-sub-2-lamp") }
                try await picture(window, to: out.appendingPathComponent("quota-\(state)-\(finish.name)-\(locale).png"))
                if state == "arrived-ahead" { continue }

                let alerts = try XCTUnwrap(deck.input.parts["key-alert"])
                XCTAssertTrue(alerts.accessibilityPerformPress(), "the Alerts key took no press")
                try await wait("the Alerts page") { lit("key-alert") }
                try await picture(window, to: out.appendingPathComponent("alerts-\(state)-\(finish.name)-\(locale).png"))
            }
        }
    }

    // MARK: - Deck and calendar reset news (#3956)

    func testD3515ConfirmedResetNewsKeepsWaitingAccounts() throws {
        let noon = try XCTUnwrap(Calendar.current.date(bySettingHour: 12, minute: 0, second: 0, of: Date()))
        let scene = D3494Scene(now: noon)
        for state in ["both-waiting", "two-same-plan"] {
            let data = try calendarScene(scene, state: state).data
            XCTAssertEqual(data.subscriptions.map(\.subscriptionRef), [Self.a, Self.b], state)
            let events = try XCTUnwrap(data.details?.resetEvents)
            XCTAssertEqual(events.count, 1, state)
            let event = try XCTUnwrap(events.first)
            XCTAssertEqual(event.id, Self.reset)
            XCTAssertEqual(event.kind, .directReset)
            XCTAssertEqual(event.status, .confirmed)
            XCTAssertEqual(event.confirmedAt?.rawValue, scene.iso(-120))

            let row = try XCTUnwrap(data.projection.rows.first { $0.id == event.rowId })
            XCTAssertEqual(row.accounts.compactMap(\.subscriptionRef), [Self.a, Self.b], state)
            XCTAssertTrue(row.accounts.allSatisfy { event.planIds?.contains($0.plan.id) ?? true })
            let arrivals = try XCTUnwrap(event.arrivals)
            XCTAssertEqual(arrivals.count, 2, state)
            // The Deck keeps the news while a matching account is still waiting.
            let waiting = arrivals.filter { $0.state == .notArrived }.map(\.subscriptionRef)
            XCTAssertEqual(waiting, state == "both-waiting" ? [Self.a, Self.b] : [Self.b], state)
            if state == "two-same-plan" {
                let first = try XCTUnwrap(arrivals.first { $0.subscriptionRef == Self.a })
                XCTAssertEqual(first.state, .arrived)
                XCTAssertEqual(first.arrivedAt?.rawValue, event.confirmedAt?.rawValue)
            }
        }
    }

    func testCaptureTheResetArrivalCalendar() async throws {
        let out = try output("ROCKETARRIVAL_CALENDAR_OUTPUT")
        let root = Self.repository().appendingPathComponent("desktop/cockpit/.tmp/official")
        let manifest = try Data(contentsOf: root.appendingPathComponent("bundle-manifest.json"))
        let bundle = try VerifiedCockpitBundle(root: root, manifestSHA256: VerifiedCockpitBundle.digest(manifest), allowOfficial: true)
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("d3956-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let owner = CockpitConsoleOwner(bundle: root,
            settingsStore: try SettingsStore(url: profile.appendingPathComponent("settings.json")))
        owner.hasSubscriptions = { true }
        try standInForTheFrontWindow()
        let application = NSApplication.shared
        let savedPolicy = application.activationPolicy()
        application.setActivationPolicy(.regular)
        defer { application.setActivationPolicy(savedPolicy) }

        for finish in Self.finishes {
            for (locale, language) in Self.locales {
                let dark = finish.appearance == .night
                owner.appearance = .init(theme: dark ? .night : .day, locale: language == .english ? .en : .zhCN,
                                         profile: .full, reduceMotion: true, size: .percent100, skin: dark ? .graphite : .grey)
                for state in ["not-arrived", "arrived", "cannot-tell", "both-waiting", "two-same-plan",
                              "confirmed-yesterday", "two-accounts", "two-accounts-banked", "timed"] {
                    let scene = D3494Scene(now: Date(timeIntervalSince1970: floor(Date().timeIntervalSince1970)))
                    let input = try calendarScene(scene, state: state)
                    try await captureCalendar(input.data, json: input.json, state: state, owner: owner, bundle: bundle,
                                              out: out, suffix: "-\(finish.name)-\(locale).png")
                }
            }
        }
    }

    private func calendarScene(_ scene: D3494Scene, state: String) throws -> (data: WireCockpitData, json: Data) {
        let midnight = Calendar.current.startOfDay(for: scene.now)
        if state == "timed" {
            let start = max(-600, midnight.timeIntervalSince(scene.now))
            let event = scene.event(Self.reset, "announced", published: start, through: 600,
                arrivals: [scene.arrived(Self.a, at: start), scene.answer(Self.b, "not_arrived")])
            return try cockpitReply(scene, event)
        }
        let offset = state == "confirmed-yesterday" ? midnight.timeIntervalSince(scene.now) - 1 :
            max(-120, midnight.timeIntervalSince(scene.now))
        let waiting = scene.answer(Self.a, "not_arrived")
        let arrived = scene.arrived(Self.a, at: offset)
        var answers = [waiting]
        switch state {
        case "arrived": answers = [arrived]
        case "cannot-tell": answers = [scene.answer(Self.a, "cannot_tell")]
        case "both-waiting": answers.append(scene.answer(Self.b, "not_arrived"))
        case "two-same-plan": answers = [arrived, scene.answer(Self.b, "not_arrived")]
        case "two-accounts": answers.append(scene.arrived(Self.b, at: offset))
        case "two-accounts-banked": answers = []
        default: break
        }
        let banked = state == "two-accounts-banked"
        let differentPlans = state == "two-accounts" || banked || state == "both-waiting"
        var event = scene.event(Self.reset, "confirmed", published: offset, arrivals: banked ? nil : answers)
        event["kind"] = banked ? "reset_credit" : "direct_reset"
        event["confirmedAt"] = scene.iso(offset)
        event["confirmedAtBasis"] = "published"
        if differentPlans { event.removeValue(forKey: "planIds") }
        let single = answers.count == 1
        return try cockpitReply(scene, event, without: single ? Self.b : nil, differentPlans: differentPlans)
    }

    private func captureCalendar(_ data: WireCockpitData, json: Data, state: String, owner: CockpitConsoleOwner,
                                 bundle: VerifiedCockpitBundle, out: URL, suffix: String) async throws {
        let page = owner.makePage(context: try CockpitEngineContext(sessionID: UUID(), storeEpoch: "test", generation: 1),
                                  verified: bundle)
        defer { page.discard() }
        page.updateRange(.today)
        var rendered = false
        page.onFailure = { XCTFail("Page failure: \($0)") }
        page.onRendered = { rendered = true }
        page.onReady = { [weak page] in
            if let ticket = page?.queryTicket { page?.display(data, ticket: ticket) }
        }
        page.open()
        NSApplication.shared.activate(ignoringOtherApps: true)
        let window = try XCTUnwrap(page.window)
        window.center()
        window.makeKeyAndOrderFront(nil)
        try await wait("a rendered Deck") { rendered }
        let web = try XCTUnwrap(window.contentView?.subviews.compactMap { $0 as? WKWebView }.first)
        let two = state == "both-waiting" || state.hasPrefix("two-") || state == "timed"
        try await checkRocket(web, selector: "[data-role=te-subscription]:enabled", count: two ? 2 : 1)
        try await press(web: web, window: window, selector: "[data-role=te-alert]")
        try await checkRocket(web, selector: "[data-role=te-reminder-list]", count: 1)
        try await checkRocket(web, selector: "[data-role=te-reminder-list] [data-news]", count: state == "arrived" ? 0 : 1)
        if ["not-arrived", "arrived", "both-waiting", "two-same-plan"].contains(state) {
            try await picture(window, to: out.appendingPathComponent("band-" + state + suffix))
        }
        if state == "two-same-plan" { return }

        // The Deck no longer mounts a calendar tab. Render the component with the
        // same verified bundle and the same decoded display, without a new route.
        _ = try await web.callAsyncJavaScript("""
            const { calendarModel } = await import('./src/calendar-model.js')
            const { paintCalendarPage } = await import('./src/calendar-page.js')
            const { setLanguage } = await import('./shared/runtime/i18n.js')
            const data = JSON.parse(payload)
            setLanguage(locale)
            const root = document.querySelector('#cockpit')
            const panel = document.createElement('div')
            panel.style.cssText = 'position:fixed;inset:0;margin:auto;width:380px;height:310px;background:#0d1015;z-index:10000'
            panel.style.setProperty('--f-lcd',getComputedStyle(root).getPropertyValue('--f-lcd'))
            root.after(panel)
            const options = {locale,range:'today',filter:null,filterName:null,day:0,pickDay:()=>draw()}
            function draw(){paintCalendarPage(panel,calendarModel(data,Date.now()),options)}
            window.drawRange = range => {options.range=range;draw()}
            await document.fonts.load('10px "JetBrains Mono"')
            draw()
            """, arguments: ["payload": String(decoding: json, as: UTF8.self),
                            "locale": suffix.contains("zh-CN") ? "zh-CN" : "en"], in: nil, contentWorld: .page)
        try await checkRocket(web, selector: ".cal-page[data-view=today]", count: 1)
        if state == "timed" {
            try await checkRocket(web, selector: ".ag-rc.official", count: 2)
            try await picture(window, to: out.appendingPathComponent("calendar-today-timed" + suffix))
            _ = try await web.evaluateJavaScript("window.drawRange('7d')")
            try await checkRocket(web, selector: ".cal-page[data-view='7d'] .w7-rc.official", count: 2)
            try await picture(window, to: out.appendingPathComponent("calendar-7d-timed" + suffix))
            try await press(web: web, window: window, selector: ".w7-dh[data-day='0']")
            try await checkRocket(web, selector: ".cal-pop.day .cp-r", count: 2)
            try await picture(window, to: out.appendingPathComponent("calendar-day-list" + suffix))
            return
        }
        let chip = state == "two-accounts-banked" ? ".ag-chip.credit" : ".ag-chip.official"
        // A waiting account and an arrived account keep separate records even at the same instant.
        let chips = two ? 2 : 1
        try await checkRocket(web, selector: chip, count: state == "confirmed-yesterday" ? 0 : chips)
        try await picture(window, to: out.appendingPathComponent("calendar-today-" + state + suffix))
        if ["not-arrived", "arrived", "cannot-tell"].contains(state) {
            // A window mouse move need not cross a WebKit target boundary. Send the
            // chip's pointerover through the calendar's delegated hover handler.
            _ = try await web.evaluateJavaScript("""
                document.querySelector('.cal-page[data-view=today] \(chip)[data-pop]')
                    .dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
                """)
            try await checkRocket(web, selector: ".cal-page[data-view=today] .cal-pop[role=tooltip] .cp-h", count: 1)
            try await picture(window, to: out.appendingPathComponent("calendar-popover-" + state + suffix))
        }
        if state == "two-accounts" {
            for range in [CockpitRange.sevenDays, .thirtyDays] {
                _ = try await web.evaluateJavaScript("window.drawRange('\(range.rawValue)')")
                try await checkRocket(web, selector: ".cal-page[data-view=\"\(range.rawValue)\"] .official", count: chips)
                try await picture(window, to: out.appendingPathComponent("calendar-\(range.rawValue)-" + state + suffix))
            }
        }
    }

    private func checkRocket(_ web: WKWebView, selector: String, count: Int) async throws {
        let end = ContinuousClock.now.advanced(by: .seconds(10))
        repeat {
            let found = try await web.callAsyncJavaScript("return document.querySelectorAll(selector).length",
                arguments: ["selector": selector], in: nil, contentWorld: .page) as? Int
            if found == count { return }
            try await Task.sleep(for: .milliseconds(30))
        } while ContinuousClock.now < end
        XCTFail("Expected \(count) matches for \(selector)")
        throw CancellationError()
    }

    // The Alerts key and day headers accept only a trusted press at the live element's centre.
    private func press(web: WKWebView, window: NSWindow, selector: String) async throws {
        let centre = try await web.evaluateJavaScript("""
            (() => {
                const r = document.querySelector("\(selector)").getBoundingClientRect()
                return [(r.left + r.width / 2) / innerWidth, (r.top + r.height / 2) / innerHeight]
            })()
            """)
        let xy = try XCTUnwrap(centre as? [Double])
        let point = web.convert(NSPoint(x: CGFloat(xy[0]) * web.bounds.width, y: CGFloat(xy[1]) * web.bounds.height), to: nil)
        let types: [NSEvent.EventType] = [.leftMouseDown, .leftMouseUp]
        for type in types {
            let event = try XCTUnwrap(NSEvent.mouseEvent(with: type, location: point, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil,
                eventNumber: 1, clickCount: 1, pressure: type == .leftMouseDown ? 1 : 0))
            window.sendEvent(event)
        }
    }

    // MARK: - The card

    /// The app through its normal entry with the state's rows, the first account's card presented as the hover presents it.
    private func takeCard(_ scene: D3494Scene, _ state: CardState, appearance: SettingsTheme, language: SettingsLanguage,
                          to file: URL) async throws {
        let profile = FileManager.default.temporaryDirectory.appendingPathComponent("d3515-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: profile) }
        let settings = try await expandedWidgetSettingsStore(applicationSupport: profile, preferredLanguages: ["en"])
        _ = try await settings.update { p in
            p.showDock = true; p.dockEdge = .right; p.size = .medium; p.language = language
            p.te.appearance = appearance; p.showPercentages = true
            for _ in 0..<16 { p.onboarding.next() }
        }
        let rows = try scene.rows([state.event], outOfDate: state.outOfDate)
        XCTAssertEqual(rows.projection.invalidRowCount, 0, "the synthetic row was refused")
        let now = scene.now
        let app = EngineRowsEntry.make(configuration: .init(executableURL: URL(fileURLWithPath: "/synthetic/never-launched"),
            applicationVersion: "d3515", allowedEnvironment: [:], offline: true, readOnly: true),
            settingsStore: settings, createsNativePanels: false, cockpitEntryEnabled: true,
            dockEnvironment: normalEntryTestEnvironment, deadlineNow: { now },
            makeClient: { _, store -> any EngineClient in S4RowsClient(store: store, rows: rows) },
            isolatedResetNotificationLedger: profile.appendingPathComponent("ledger.json"), activateSettings: {})
        app.composition.currentDate = { now }
        await app.prepare(); app.allowDockPresentation(); await app.composition.start()
        var failure: Error?
        do {
            let host = app.composition.dock
            @MainActor func row() throws -> DockCardRow? {
                host.refreshDockContent()
                return try host.cardContent(for: Self.a)?.rows.first { $0.id.hasPrefix("reset-event:" + Self.reset + ":") }
            }
            var waits = 0
            while try row() == nil, waits < 500 {
                waits += 1
                try await Task.sleep(for: .milliseconds(10))
            }
            // The picture is of the state its name says.
            let said = try XCTUnwrap(row(), "\(state.name): no reset row")
            XCTAssertTrue(said.value.contains(language == .english ? state.title.english : state.title.chinese),
                          "\(state.name): \(said.value)")
            let content = try XCTUnwrap(host.cardContent(for: Self.a))
            let week = try XCTUnwrap(content.rows.first { $0.id == "quota:week" })
            if state.outOfDate {
                XCTAssertEqual(said.detail, "")
            } else {
                XCTAssertEqual(week.remainingFraction, 0.8, state.name)
                let headline = try XCTUnwrap(content.rows.first { $0.id == "te.conclusion" })
                XCTAssertEqual(headline.value, language == .english ? "Can't tell yet if it will last" : "暂时无法估算", state.name)
                if state.name != "confirmed-cannot-tell" {
                    XCTAssertEqual(said.detail, language == .english ? "This Mac now reads the new weekly period"
                                                                    : "本机已读到新的每周周期", state.name)
                }
                XCTAssertFalse(content.rows.contains { $0.id == "te.conclusion" &&
                    ($0.value.contains("Can't read") || $0.value.contains("读不到")) }, state.name)
            }
            try presentSyntheticHostCard(host, id: Self.a)
            try write(try draw(card: host.card), to: file)
        } catch { failure = error }
        app.composition.dock.close()
        await app.composition.stop()
        if let failure { throw failure }
    }

    /// The card with its subviews at 2x, as DesignCapture3051 draws it: its rules and time-left markers are plain views
    /// whose colour sits on a layer, which caching a view outside a window leaves out, so those are filled in on top.
    private func draw(card: NSView) throws -> CGImage {
        card.layoutSubtreeIfNeeded()
        let size = card.bounds.size
        XCTAssertGreaterThan(size.height, 1, "The card was not laid out")
        let pixels = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2),
            pixelsHigh: Int(size.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        pixels.size = size
        card.cacheDisplay(in: card.bounds, to: pixels)
        let context = try XCTUnwrap(CGContext(data: nil, width: Int(size.width * 2), height: Int(size.height * 2),
            bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.draw(try XCTUnwrap(pixels.cgImage), in: CGRect(x: 0, y: 0, width: size.width * 2, height: size.height * 2))
        context.scaleBy(x: 2, y: 2)
        func fill(_ view: NSView) {
            for child in view.subviews where !child.isHidden {
                if type(of: child) == NSView.self, let color = child.layer?.backgroundColor {
                    var rect = child.convert(child.bounds, to: card)
                    if card.isFlipped { rect.origin.y = size.height - rect.maxY }
                    context.setFillColor(color)
                    context.fill(rect)
                }
                fill(child)
            }
        }
        fill(card)
        return try XCTUnwrap(context.makeImage())
    }

    private func write(_ image: CGImage, to file: URL) throws {
        let writer = try XCTUnwrap(CGImageDestinationCreateWithURL(file as CFURL, "public.png" as CFString, 1, nil))
        CGImageDestinationAddImage(writer, image, nil)
        XCTAssertTrue(CGImageDestinationFinalize(writer), "Could not write \(file.lastPathComponent)")
    }

    // MARK: - The Deck

    /// The engine's cockpit reply with the card's rows and event: the checked-in wire capture, without its own sessions,
    /// alerts and history.
    private func cockpit(_ scene: D3494Scene, _ event: [String: Any], without: String? = nil,
                         differentPlans: Bool = false) throws -> WireCockpitData {
        try cockpitReply(scene, event, without: without, differentPlans: differentPlans).data
    }

    private func cockpitReply(_ scene: D3494Scene, _ event: [String: Any], without: String? = nil,
                              differentPlans: Bool = false) throws -> (data: WireCockpitData, json: Data) {
        let capture = Self.repository().appendingPathComponent("schema/app-cli/captures/WireCockpitData.json")
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(try scene.reply([event], without: without)["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        var accounts = try XCTUnwrap(rows.first?["accounts"] as? [[String: Any]])
        if differentPlans {
            let second = try XCTUnwrap(accounts.firstIndex { $0["subscriptionRef"] as? String == Self.b })
            accounts[second]["plan"] = ["id": "plus", "name": ["en": "Plus", "zh": "Plus"]] as [String: Any]
            rows[0]["accounts"] = accounts
            projection["rows"] = rows
        }
        root["projection"] = projection
        var subscriptions: [[String: Any]] = []
        for account in accounts {
            let ref = try XCTUnwrap(account["subscriptionRef"] as? String)
            subscriptions.append(["subscriptionRef": ref, "accounts": [["tool": "codex", "account": account]]])
        }
        root["subscriptions"] = subscriptions
        var details = try XCTUnwrap(root["details"] as? [String: Any])
        details["resetEvents"] = [event]
        for key in ["subscriptions", "sessions", "alerts", "forecasts", "recentSessions", "peaks"] { details[key] = [Any]() }
        root["details"] = details
        root.removeValue(forKey: "history")
        let json = try JSONSerialization.data(withJSONObject: root)
        let data = try WireDecoder.decode(WireCockpitData.self, from: json)
        XCTAssertEqual(data.projection.invalidRowCount, 0, "the synthetic row was refused")
        return (data, json)
    }

    /// A hosted runner cannot activate an app, and the page acts only for a visible key window of an active one: until the
    /// test ends, AppKit answers so.
    private func standInForTheFrontWindow() throws {
        func answer(_ owner: AnyClass, _ getter: Selector, with block: Any) throws {
            let method = try XCTUnwrap(class_getInstanceMethod(owner, getter))
            let original = method_setImplementation(method, imp_implementationWithBlock(block))
            tearDownOnMain { _ = method_setImplementation(method, original) }
        }
        let yes: @convention(block) (AnyObject) -> Bool = { _ in true }
        let visible: @convention(block) (AnyObject) -> UInt = { _ in NSWindow.OcclusionState.visible.rawValue }
        try answer(NSWindow.self, #selector(getter: NSWindow.isKeyWindow), with: yes)
        try answer(type(of: NSApplication.shared), #selector(getter: NSApplication.isActive), with: yes)
        try answer(NSWindow.self, #selector(getter: NSWindow.occlusionState), with: visible)
    }

    private func wait(_ what: String, _ done: @MainActor () -> Bool) async throws {
        let end = ContinuousClock.now.advanced(by: .seconds(30))
        while !done() {
            guard ContinuousClock.now < end else { XCTFail("no " + what); throw CancellationError() }
            try await Task.sleep(for: .milliseconds(30))
        }
    }

    private func picture(_ window: NSWindow, to file: URL) async throws {
        try await Task.sleep(for: .milliseconds(600))
        let image = try await captureSingleWindow(window, scale: 2)
        try write(image, to: file)
    }

    // MARK: -

    private func output(_ variable: String) throws -> URL {
        guard let path = ProcessInfo.processInfo.environment[variable] else {
            throw XCTSkip("A capture: runs only with \(variable) naming an output directory")
        }
        let out = URL(fileURLWithPath: path, isDirectory: true)
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
        return out
    }

    private static func repository() -> URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../../").standardizedFileURL
    }
}
