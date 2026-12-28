// SPDX-License-Identifier: MIT
// #3515 (issue #3494): pictures of the real hover card with a reset row, and of the hosted Deck with the same two
// accounts, one arrived and both arrived; and of the Rocket cockpit's calendar with one, both or no arrivals
// (#3493). The engine is synthetic (D3494Scene). The capture harness sets the output directories; each test is skipped
// without its own.
import AppKit
import ImageIO
import WebKit
import XCTest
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

    /// Both displays use the same morning, with a 06:50 arrival and a 10:00 announcement.
    private func morning() throws -> D3494Scene {
        D3494Scene(now: try XCTUnwrap(Calendar.current.date(bySettingHour: 7, minute: 0, second: 0, of: Date())))
    }

    private func setClock(_ page: CockpitWindowController, scene: D3494Scene) {
        #if MODELPLAN_TEST_ONLY_SPI
        let milliseconds = UInt64(scene.now.timeIntervalSince1970 * 1_000)
        page.verificationNoWindowClock = { milliseconds }
        page.configureVerification = { config in
            config.userContentController.addUserScript(WKUserScript(source: "Date.now = () => \(milliseconds)",
                injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }
        #endif
    }

    /// The Deck's two states, by the accounts the reset has reached.
    private static let deckStates: [(name: String, arrived: [String])] = [("one-arrived", [a]), ("all-arrived", [a, b])]
    private static func ahead(_ scene: D3494Scene, arrived refs: [String]) -> [String: Any] {
        var event = scene.event(reset, "announced", published: -3_600,
                                arrivals: [a, b].map { refs.contains($0) ? scene.arrived($0, at: -600) : scene.answer($0, "not_arrived") })
        let at = scene.iso(3 * 3_600)
        event["schedule"] = ["precision": "window", "from": at, "through": at]
        return event
    }

    func testSyntheticResetArrivalsByAccount() async throws {
        let scene = D3494Scene(now: Date(timeIntervalSince1970: 0))
        let first = ["subscriptionRef": Self.a, "state": "arrived", "arrivedAt": scene.iso(-600)]
        let waiting = ["subscriptionRef": Self.b, "state": "not_arrived"]
        let second = ["subscriptionRef": Self.b, "state": "arrived", "arrivedAt": scene.iso(-600)]

        let card = Self.announced(scene)
        XCTAssertEqual(card["status"] as? String, "announced")
        XCTAssertEqual(card["arrivals"] as? [[String: String]], [first, waiting])

        XCTAssertEqual(Self.deckStates.map { $0.name }, ["one-arrived", "all-arrived"])
        for state in Self.deckStates {
            let event = Self.ahead(scene, arrived: state.arrived)
            XCTAssertEqual(event["status"] as? String, "announced", state.name)
            XCTAssertEqual(event["arrivals"] as? [[String: String]],
                           [first, state.name == "one-arrived" ? waiting : second], state.name)
            let schedule = try XCTUnwrap(event["schedule"] as? [String: String])
            XCTAssertEqual(schedule["from"], scene.iso(3 * 3_600), state.name)
            XCTAssertEqual(schedule["through"], schedule["from"], state.name)
        }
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
        let scene = try morning()
        let replies = try Self.deckStates.map { (name: $0.name, data: try cockpit(scene, Self.ahead(scene, arrived: $0.arrived))) }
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

        for (state, data) in replies {
          for finish in Self.finishes {
            for (locale, language) in Self.locales {
                let dark = finish.appearance == .night
                owner.appearance = .init(theme: dark ? .night : .day, locale: language == .english ? .en : .zhCN, profile: .full,
                                         reduceMotion: true, size: .percent100, skin: dark ? .teBlack : .teSilver)
                let page = owner.makePage(context: try CockpitEngineContext(sessionID: UUID(), storeEpoch: "test", generation: 1),
                                          verified: bundle)
                setClock(page, scene: scene)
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
                let web = try XCTUnwrap(page.web)
                let waiting = state == "one-arrived"
                let words = language == .english ? "announced reset" : "官方公告"
                try await waitDOM(web, "the waiting account's diamond and 10:00 line only while it waits", """
                    (() => {
                      const lanes = [...document.querySelectorAll('[data-role="quota-tape"] .te-tape-lane')];
                      const line = document.querySelector('.te-quota-conclusion');
                      if (lanes.length !== 2 || !line || lanes.some(l => l.querySelector('.te-tape-retained'))) return false;
                      const marks = lanes.map(l => l.querySelectorAll('.te-tape-announced[data-confirmed="false"]').length);
                      const diamond = lanes[1].querySelector('.te-tape-announced');
                      if (diamond && !diamond.getBoundingClientRect().width) return false;
                      const text = line.textContent;
                      return marks[0] === 0 && marks[1] === \(waiting ? 1 : 0) &&
                        text.includes('10:00') === \(waiting) && text.includes('\(words)') === \(waiting);
                    })()
                    """)
                try await picture(window, to: out.appendingPathComponent("quota-\(state)-\(finish.name)-\(locale).png"))

                let alerts = try XCTUnwrap(deck.input.parts["key-alert"])
                XCTAssertTrue(alerts.accessibilityPerformPress(), "the Alerts key took no press")
                try await wait("the Alerts page") { lit("key-alert") }
                try await picture(window, to: out.appendingPathComponent("alerts-\(state)-\(finish.name)-\(locale).png"))
            }
          }
        }
    }

    // MARK: - The calendar

    /// One picture of the calendar: its view, the announcement's chips on it, and what opens its popover.
    private struct CalendarShot {
        let name: String
        let data: WireCockpitData
        let range: CockpitRange
        let chips: String
        let count: Int
        var open: String? = nil
    }

    /// The calendar of the Rocket cockpit, the one surface that draws a chip for each announcement: two accounts of one
    /// tool, one arrived and one not, in the week, day and month views, and the day view with no answer at all.
    func testCaptureTheResetArrivalCalendar() async throws {
        let out = try output("ROCKETARRIVAL_CALENDAR_OUTPUT")
        let scene = try morning()
        let at = scene.iso(3 * 3_600)
        func timed(_ arrivals: [[String: Any]]?, old: Bool = false) throws -> WireCockpitData {
            var event = scene.event(Self.reset, "announced", published: -3_600, arrivals: arrivals)
            event["schedule"] = ["precision": "window", "from": at, "through": at]
            return try cockpit(scene, event, old: old)
        }
        let answers = [scene.arrived(Self.a, at: -600), scene.answer(Self.b, "not_arrived")]
        let one = try timed(answers)
        func hover(_ chip: String) -> String {
            "(()=>{document.querySelector('\(chip)').dispatchEvent(new PointerEvent('pointerover',{bubbles:true}));return true})()"
        }
        // The page's own event opens the calendar, and its own note of a picked day opens that day's list: a script's click
        // is not one the page takes.
        let calendar = "document.querySelector('.mfd-pk').dispatchEvent(new CustomEvent('cockpit-calendar',{bubbles:true,detail:{}}))"
        let shots = [
            CalendarShot(name: "week-one-arrived", data: one, range: .sevenDays, chips: ".w7-rc.official", count: 2),
            CalendarShot(name: "day-one-arrived", data: one, range: .today, chips: ".ag-rc.official", count: 2,
                         open: hover(".ag-rc.official.past")),
            CalendarShot(name: "month-one-arrived", data: one, range: .thirtyDays, chips: ".mo-m.official", count: 2,
                         open: "(()=>{document.querySelector('.cal-page').parentElement.dataset.calPop='0';\(calendar);return true})()"),
            CalendarShot(name: "day-no-answer", data: try timed(nil), range: .today, chips: ".ag-rc.official", count: 1,
                         open: hover(".ag-rc.official")),
            CalendarShot(name: "day-arrived-old-reading", data: try timed(answers, old: true), range: .today,
                         chips: ".ag-rc.official", count: 2, open: hover(".ag-rc.official.past")),
            CalendarShot(name: "day-all-arrived", data: try timed([scene.arrived(Self.a, at: -600), scene.arrived(Self.b, at: -600)]),
                         range: .today, chips: ".ag-rc.official", count: 1, open: hover(".ag-rc.official.past")),
        ]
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

        let skins: [(name: String, skin: CockpitAppearance.Skin)] = [("graphite", .graphite), ("grey", .grey)]
        for shot in shots {
            for finish in skins {
                for (locale, language) in Self.locales {
                    owner.appearance = .init(theme: .night, locale: language == .english ? .en : .zhCN, profile: .full,
                                             reduceMotion: true, size: .percent100, skin: finish.skin)
                    let page = owner.makePage(context: try CockpitEngineContext(sessionID: UUID(), storeEpoch: "test", generation: 1),
                                              verified: bundle)
                    setClock(page, scene: scene)
                    defer { page.discard() }
                    var rendered = false
                    page.onFailure = { XCTFail("Page failure: \($0)") }
                    page.onRendered = { rendered = true }
                    page.onReady = { [weak page] in
                        if let ticket = page?.queryTicket { page?.display(shot.data, ticket: ticket) }
                    }
                    page.updateRange(shot.range)
                    page.open()
                    application.activate(ignoringOtherApps: true)
                    let window = try XCTUnwrap(page.window)
                    window.center()
                    window.makeKeyAndOrderFront(nil)
                    try await wait("a rendered page") { rendered }
                    let web = try XCTUnwrap(page.web)
                    // The host starts at the Deck size. Give the open Rocket page its own unscaled geometry.
                    let size = NSSize(width: 636, height: 951)
                    window.setContentSize(size)
                    window.contentView?.setBoundsSize(size)
                    web.frame = NSRect(origin: .zero, size: size)
                    web.pageZoom = 1
                    window.center()
                    try await waitDOM(web, "the calendar", "(()=>{\(calendar);return document.querySelector('.cal-page[data-view=\"\(shot.range.rawValue)\"]')!==null})()")
                    // The picture is of the state its name says.
                    try await waitDOM(web, "\(shot.count) chips", "document.querySelectorAll('\(shot.chips)').length===\(shot.count)")
                    if shot.range != .thirtyDays {
                        // Scroll the actual hour grid before opening the tip, keeping both the arrival and 10:00 in view.
                        try await waitDOM(web, "the reset hours in view", """
                            (() => {
                              const chips = [...document.querySelectorAll('\(shot.chips)')];
                              const scroll = document.querySelector('.ag-body,.w7-body');
                              if (!scroll || !chips.length) return false;
                              const bounds = scroll.getBoundingClientRect();
                              const boxes = chips.map(e => e.getBoundingClientRect());
                              const top = Math.min(...boxes.map(b => b.top));
                              const bottom = Math.max(...boxes.map(b => b.bottom));
                              if (top >= bounds.top && bottom <= bounds.bottom) return true;
                              scroll.scrollTop += (top + bottom - bounds.top - bounds.bottom) / 2;
                              return false;
                            })()
                            """)
                    }
                    if shot.range == .today {
                        let waiting = shot.name != "day-all-arrived"
                        let arrived = shot.name != "day-no-answer"
                        let words = language == .english ? "Reset on this account since 06:50" : "本账号 06:50 起已重置"
                        try await waitDOM(web, "only waiting accounts count down", """
                            (() => {
                              const past = document.querySelector('.ag-rc.official.past');
                              const lines = [...document.querySelectorAll('.ag-w')].filter(e => e.querySelector('.aw-t b')?.textContent === '10:00');
                              return lines.length === \(waiting ? 1 : 0) && !!past === \(arrived) &&
                                (!past || (past.textContent.includes('\(words)') && !past.classList.contains('ann')));
                            })()
                            """)
                    }
                    if shot.range == .sevenDays {
                        try await waitDOM(web, "chips that do not cover each other",
                            "(()=>{const [a,b]=[...document.querySelectorAll('\(shot.chips)')].map(e=>e.getBoundingClientRect());return a.bottom<=b.top+.5||b.bottom<=a.top+.5})()")
                    }
                    if let open = shot.open {
                        try await waitDOM(web, "its popover's script", open)
                        try await waitDOM(web, "a popover with nothing cut off",
                            "(()=>{const p=[...document.querySelectorAll('.cal-pop,.cal-pop *')];return p.length>0&&p.every(e=>e.scrollWidth<=e.clientWidth+1)})()")
                    }
                    try await waitDOM(web, "the entire calendar, chips and popover in the viewport", """
                        (() => {
                          const nodes = [...document.querySelectorAll('.cal-page, \(shot.chips), .cal-pop')];
                          if (innerWidth !== 636 || innerHeight !== 951) return false;
                          const pop = document.querySelector('.cal-pop')?.getBoundingClientRect();
                          return nodes.length === \(shot.count + (shot.open == nil ? 1 : 2)) && nodes.every(e => {
                            const r = e.getBoundingClientRect();
                            if (pop && e.matches('\(shot.chips)') && r.left < pop.right && r.right > pop.left &&
                                r.top < pop.bottom && r.bottom > pop.top) return false;
                            return r.width > 0 && r.height > 0 && r.left >= 0 && r.top >= 0 &&
                              r.right <= innerWidth && r.bottom <= innerHeight &&
                              e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1;
                          });
                        })()
                        """)
                    try await calendarPicture(window, web: web, to: out.appendingPathComponent("\(shot.name)-\(finish.name)-\(locale).png"))
                }
            }
        }
    }

    /// The Rocket's web view fills its window. Ask WebKit for the whole view at 2x, independent of the display's backing scale.
    private func calendarPicture(_ window: NSWindow, web: WKWebView, to file: URL) async throws {
        XCTAssertEqual(web.bounds.size, window.frame.size)
        let configuration = WKSnapshotConfiguration()
        configuration.rect = web.bounds
        configuration.snapshotWidth = NSNumber(value: Double(web.bounds.width) * 2)
        let picture = try await web.takeSnapshot(configuration: configuration)
        let image = try XCTUnwrap(picture.cgImage(forProposedRect: nil, context: nil, hints: nil))
        let width = Int(window.frame.width * 2), height = Int(window.frame.height * 2)
        XCTAssertGreaterThanOrEqual(image.width, width)
        XCTAssertGreaterThanOrEqual(image.height, height)
        if image.width == width && image.height == height {
            try write(image, to: file)
            return
        }
        // A Retina backing may already have doubled the requested snapshot width.
        let bitmap = try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
            bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        bitmap.draw(image, in: CGRect(x: 0, y: 0, width: CGFloat(width), height: CGFloat(height)))
        try write(try XCTUnwrap(bitmap.makeImage()), to: file)
    }

    private func waitDOM(_ web: WKWebView, _ what: String, _ script: String) async throws {
        let end = ContinuousClock.now.advanced(by: .seconds(30))
        while try await web.evaluateJavaScript(script) as? Bool != true {
            guard ContinuousClock.now < end else { XCTFail("no " + what); throw CancellationError() }
            try await Task.sleep(for: .milliseconds(30))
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
                XCTAssertEqual(headline.value, language == .english ? "Quota available" : "现在有额度可用", state.name)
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
    private func cockpit(_ scene: D3494Scene, _ event: [String: Any], old: Bool = false) throws -> WireCockpitData {
        let capture = Self.repository().appendingPathComponent("schema/app-cli/captures/WireCockpitData.json")
        var root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: capture)) as? [String: Any])
        var projection = try XCTUnwrap(try scene.reply([event], outOfDate: old)["projection"] as? [String: Any])
        var rows = try XCTUnwrap(projection["rows"] as? [[String: Any]])
        var accounts = try XCTUnwrap(rows.first?["accounts"] as? [[String: Any]])
        // The Deck reads the engine's display verdict. Without it even a fresh window is held.
        for index in accounts.indices {
            let state = old ? "stale" : "normal"
            let display: [String: Any] = [
                "state": state, "available": !old, "payAsYouGo": false, "readingUsable": !old,
                "order": "000000000000000020.00", "limitingWindowId": "week", "tightestWindowId": "week",
                "cells": [[:], ["windowId": "week"]], "windows": [["id": "week", "state": state]]
            ]
            accounts[index]["quotaDisplay"] = [display]
        }
        rows[0]["accounts"] = accounts
        projection["rows"] = rows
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
        let data = try WireDecoder.decode(WireCockpitData.self, from: JSONSerialization.data(withJSONObject: root))
        XCTAssertEqual(data.projection.invalidRowCount, 0, "the synthetic row was refused")
        return data
    }

    /// A hosted runner cannot activate an app, and the page acts only for a visible key window of an active one: until the
    /// test ends, AppKit answers so.
    private func standInForTheFrontWindow() throws {
        func answer(_ owner: AnyClass, _ getter: Selector, with block: Any) throws {
            let method = try XCTUnwrap(class_getInstanceMethod(owner, getter))
            let original = method_setImplementation(method, imp_implementationWithBlock(block))
            addTeardownBlock { @MainActor in _ = method_setImplementation(method, original) }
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
