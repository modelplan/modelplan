// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanCockpitWeb
import ModelPlanShellInterface
import ModelPlanTEShell
import WebKit
import XCTest
@testable import ModelPlanAppIntegration

/// #4273: the knob part as the launch button. The change itself is tested by TELaunchMotionTests.
@MainActor final class DeckLaunchTests: XCTestCase {
    private final class Host: DeckLaunchDelegate {
        var presses = 0
        func deckLaunchPressed() { presses += 1 }
    }
    private final class SilentHost: DeckLaunchDelegate {}

    private func frame(_ face: HardwareKnobFace? = .button, preview: HardwareTier? = nil, view: Int = 1,
                       lock: HardwareInputLock? = nil) -> HardwareFrame {
        .init(context: "launch", viewRevision: view, lamps: [], disabled: [], currentTier: .h, previewTier: preview,
              recommendedTier: .m, knobFace: face, sliderPosition: 1, a11ySummary: "Models", inputLock: lock)
    }

    private func withDeck(locale: CockpitAppearance.Locale = .en, clock: TEControlClock = TESystemClock(),
                          _ run: (NativeDeckMount, DeckPartView, Host) throws -> Void) throws {
        _ = NSApplication.shared
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: locale, profile: .full, skin: .teSilver),
                                       clock: clock)
        let window = NSWindow(contentRect: deck.surfaceBounds, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        deck.install(WKWebView(), in: try XCTUnwrap(window.contentView))
        let host = Host()
        deck.launch.delegate = host
        try run(deck, try XCTUnwrap(deck.input.parts["knob"]), host)
    }

    /// A deck whose button stands with its picture: a new view opens on the face it asks for.
    private func withButton(locale: CockpitAppearance.Locale = .en, _ run: (NativeDeckMount, DeckPartView, Host) throws -> Void) throws {
        try withDeck(locale: locale) { deck, knob, host in
            deck.launch.canLaunch = true
            deck.launch.pictureReady = true
            deck.apply(frame())
            XCTAssertTrue(deck.metal.showsLaunchButton)
            try run(deck, knob, host)
        }
    }

    private func wait(_ what: String, _ done: () -> Bool) {
        let deadline = Date().addingTimeInterval(5)
        while !done(), Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.01)) }
        XCTAssertTrue(done(), what)
    }

    private func key(_ deck: NativeDeckMount, _ code: UInt16, _ text: String, up: Bool = false) throws -> Bool {
        deck.routeKey(try XCTUnwrap(NSEvent.keyEvent(with: up ? .keyUp : .keyDown, location: .zero, modifierFlags: [],
            timestamp: 0, windowNumber: try XCTUnwrap(deck.window).windowNumber, context: nil, characters: text,
            charactersIgnoringModifiers: text, isARepeat: false, keyCode: code)))
    }

    func testWithoutAHostThatCanLaunchTheKnobStays() throws {
        try withDeck { deck, knob, host in
            XCTAssertFalse(deck.launch.canLaunch, "no is the default")
            var events = [HardwareInputEvent]()
            deck.onInput = { events.append($0.event) }
            deck.apply(frame())
            XCTAssertFalse(deck.launch.showsButton)
            XCTAssertFalse(deck.metal.showsLaunchButton)
            XCTAssertEqual(knob.accessibilityRole(), .incrementor)
            XCTAssertEqual(knob.accessibilityLabel(), TEControlStrings.knobLabel(.en))
            XCTAssertTrue(knob.accessibilityPerformIncrement())
            XCTAssertEqual(deck.input.knob.shown, .xhigh)
            XCTAssertEqual(host.presses, 0)
            XCTAssertFalse(events.contains { if case .launchDisplay = $0 { return true } else { return false } })
        }
    }

    func testAPageThatDoesNotAskKeepsTheKnobOfAHostThatCanLaunch() throws {
        try withDeck { deck, knob, _ in
            deck.launch.canLaunch = true
            deck.apply(frame(nil))
            XCTAssertFalse(deck.metal.showsLaunchButton)
            deck.apply(frame(.knob))
            XCTAssertFalse(deck.metal.showsLaunchButton)
            XCTAssertEqual(knob.accessibilityRole(), .incrementor)
        }
    }

    func testTheButtonHasItsOwnRoleNameAndValueInBothLanguages() throws {
        for (locale, label, value) in [(CockpitAppearance.Locale.en, "Launch", "Ready"), (.zhCN, "发射", "可以发射")] {
            try withButton(locale: locale) { deck, knob, _ in
                XCTAssertEqual(knob.accessibilityRole(), .button)
                XCTAssertEqual(knob.accessibilityLabel(), label)
                XCTAssertEqual(knob.accessibilityValue() as? String, value)
                XCTAssertTrue(knob.isAccessibilityEnabled())
                // A new view that shows the 2D page is the knob again.
                deck.apply(frame(nil, view: 2))
                XCTAssertEqual(knob.accessibilityRole(), .incrementor)
                XCTAssertEqual(knob.accessibilityLabel(), TEControlStrings.knobLabel(locale == .en ? .en : .zh))
            }
        }
    }

    func testEveryPressCallsTheHostOnReleaseAndLeavesTheButtonReady() throws {
        for (locale, value) in [(CockpitAppearance.Locale.en, "Ready"), (.zhCN, "可以发射")] {
            try withButton(locale: locale) { deck, knob, host in
                var events = [HardwareInputEvent]()
                deck.onInput = { events.append($0.event) }
                let center = CGPoint(x: knob.bounds.midX, y: knob.bounds.midY)
                for press in 1...2 {
                    deck.input.begin(knob, at: center)
                    XCTAssertEqual(host.presses, press - 1)
                    deck.input.end(knob, at: center)
                    XCTAssertEqual(host.presses, press)
                    XCTAssertEqual(deck.metal.launchDisplay, .waiting, "no countdown that nothing runs, press \(press)")
                    XCTAssertEqual(knob.accessibilityValue() as? String, value, "press \(press)")
                }
                XCTAssertEqual(events, [], "the page hears of no tier and of no other display")
            }
        }
    }

    /// The page asks for the knob while Alerts lock the part (te-hardware.spec.mjs).
    func testALockedPartDoesNotSayThatItCanLaunch() throws {
        try withButton { deck, knob, host in
            var displays = [HardwareLaunchDisplayState]()
            deck.onInput = { if case .launchDisplay(let next) = $0.event { displays.append(next.display) } }
            deck.apply(frame(nil, lock: .init(reason: "Reminders are open", allowedParts: ["key-alert"])))
            XCTAssertEqual(knob.accessibilityRole(), .incrementor)
            XCTAssertEqual(knob.accessibilityLabel(), TEControlStrings.knobLabel(.en))
            XCTAssertNotEqual(knob.accessibilityValue() as? String, "Ready")
            XCTAssertFalse(knob.isAccessibilityEnabled())
            XCTAssertFalse(knob.accessibilityPerformPress())
            wait("the knob's face") { displays == [.normal] }
            XCTAssertEqual(host.presses, 0)
            deck.apply(frame())
            wait("the button again") { displays == [.normal, .waiting] }
            XCTAssertEqual(knob.accessibilityValue() as? String, "Ready")
        }
    }

    func testANewViewWithTheSameFaceStartsWithoutThePressAndTheChangeOfTheOldOne() throws {
        try withDeck { deck, knob, host in
            deck.launch.canLaunch = true
            deck.launch.pictureReady = true
            deck.apply(frame(nil))
            deck.apply(frame())
            XCTAssertTrue(knob.accessibilityPerformPress())
            deck.apply(frame(view: 2))
            XCTAssertEqual(deck.metal.launchDisplay, .waiting, "the new view shows its face at once")
            RunLoop.current.run(until: Date().addingTimeInterval(0.6))
            XCTAssertEqual(host.presses, 0, "the press was made on the old view")
            // A pointer that went down in the old view does not launch the new one.
            let center = CGPoint(x: knob.bounds.midX, y: knob.bounds.midY)
            deck.input.begin(knob, at: center)
            deck.apply(frame(view: 3))
            deck.input.end(knob, at: center)
            XCTAssertEqual(host.presses, 0)
            XCTAssertTrue(knob.accessibilityPerformPress())
            XCTAssertEqual(host.presses, 1)
        }
    }

    func testClearingOrReplacingTheViewDropsAPressDueBeforeTheNextTick() throws {
        for replace in [false, true] {
            let clock = TEManualClock()
            try withDeck(clock: clock) { deck, knob, host in
                deck.launch.canLaunch = true
                deck.launch.pictureReady = true
                deck.apply(frame(nil))
                deck.apply(frame())
                clock.advance(300)
                XCTAssertTrue(knob.accessibilityPerformPress())
                XCTAssertEqual(host.presses, 0)
                // Arrival is at 420 ms. The first sample after that must belong to the new view.
                clock.advance(121)
                if replace {
                    deck.apply(frame(view: 2))
                    XCTAssertEqual(deck.metal.launchDisplay, .waiting)
                } else {
                    deck.clear()
                    XCTAssertEqual(deck.metal.launchDisplay, .normal)
                    XCTAssertFalse(deck.metal.showsLaunchButton)
                }
                XCTAssertEqual(host.presses, 0, "the old press must not count on repaint, replacing: \(replace)")
            }
        }
    }

    func testAPressThatSlidesOffOrTurnsDoesNothing() throws {
        try withButton { deck, knob, host in
            var events = [HardwareInputEvent]()
            deck.onInput = { events.append($0.event) }
            let center = CGPoint(x: knob.bounds.midX, y: knob.bounds.midY)
            let away = CGPoint(x: center.x + 48, y: center.y)
            deck.input.begin(knob, at: center)
            deck.input.move(knob, to: away)
            deck.input.end(knob, at: away)
            // The printed tiers around the button are gone, and so are their targets.
            deck.input.begin(knob, at: away)
            deck.input.end(knob, at: away)
            XCTAssertEqual(host.presses, 0)
            XCTAssertEqual(deck.input.knob.shown, .high)
            XCTAssertFalse(events.contains { event in
                switch event {
                case .knobStep, .knobDrag, .knobScroll, .knobHold, .lockedKeyHint: return true
                default: return false
                }
            }, "\(events)")
        }
    }

    func testSpaceReturnAndVoiceOverPressTheButtonAndArrowsDoNotTurnIt() throws {
        for press in ["space", "return", "voiceover"] {
            try withButton { deck, knob, host in
                XCTAssertTrue(try XCTUnwrap(deck.window).makeFirstResponder(knob))
                for (code, text) in [(UInt16(126), "\u{F700}"), (125, "\u{F701}"), (115, "\u{F729}"), (119, "\u{F72B}")] {
                    XCTAssertTrue(try key(deck, code, text), "the page must not turn the hidden dial")
                }
                XCTAssertEqual(deck.input.knob.shown, .high)
                XCTAssertFalse(knob.accessibilityPerformIncrement())
                switch press {
                case "space": XCTAssertTrue(try key(deck, 49, " ")); _ = try key(deck, 49, " ", up: true)
                case "return": XCTAssertTrue(try key(deck, 36, "\r"))
                default: XCTAssertTrue(knob.accessibilityPerformPress())
                }
                XCTAssertEqual(host.presses, 1, press)
                XCTAssertFalse(deck.input.knob.holdingSpace)
            }
        }
    }

    func testTheKnobTurnsRoundMidwayAndThePageHearsEveryDisplay() throws {
        try withDeck { deck, _, _ in
            deck.launch.canLaunch = true
            deck.launch.pictureReady = true
            deck.apply(frame(nil))
            var displays = [HardwareLaunchDisplayState]()
            deck.onInput = { if case .launchDisplay(let next) = $0.event { displays.append(next.display) } }
            deck.apply(frame())
            XCTAssertEqual(deck.metal.launchDisplay, .normal, "the display changes on the seat, not at the press")
            wait("the button's face") { displays == [.waiting] }
            deck.apply(frame(nil))
            XCTAssertFalse(deck.metal.showsLaunchButton)
            wait("the knob's face") { displays == [.waiting, .normal] }
            wait("the whole scale") { deck.metal.launchPrint == 1 && deck.controls.scalePrint == 1 }
        }
    }

    func testAPressDuringTheRiseCountsWhenTheButtonStandsAndGoingBackDropsIt() throws {
        let clock = TEManualClock()
        try withDeck(clock: clock) { deck, knob, host in
            deck.launch.canLaunch = true
            deck.launch.pictureReady = true
            deck.apply(frame(nil))
            deck.apply(frame())
            XCTAssertTrue(knob.accessibilityPerformPress())
            XCTAssertEqual(host.presses, 0)
            clock.advance(421)
            wait("the kept press") { host.presses == 1 }
            deck.apply(frame(nil))
            // Reversing immediately would leave the button standing, so the next press would count at once.
            clock.advance(321)
            wait("the knob before the second rise") { deck.metal.launchPrint == 1 }
            deck.apply(frame())
            clock.advance(300)
            XCTAssertTrue(knob.accessibilityPerformPress())
            XCTAssertEqual(host.presses, 1, "the second press is still waiting")
            deck.apply(frame(nil))
            clock.advance(500)
            wait("the knob") { deck.metal.launchPrint == 1 }
            XCTAssertEqual(host.presses, 1)
        }
    }

    func testALatePictureShowsPreparingUntilItIsThere() throws {
        try withDeck { deck, knob, host in
            deck.launch.canLaunch = true
            var displays = [HardwareLaunchDisplayState]()
            deck.onInput = { if case .launchDisplay(let next) = $0.event { displays.append(next.display) } }
            deck.apply(frame())
            XCTAssertEqual(displays, [.preparing])
            XCTAssertEqual(knob.accessibilityValue() as? String, "Preparing")
            _ = knob.accessibilityPerformPress()
            deck.launch.pictureReady = true
            XCTAssertEqual(displays, [.preparing, .waiting])
            XCTAssertEqual(knob.accessibilityValue() as? String, "Ready")
            XCTAssertEqual(host.presses, 0, "the dark button does nothing")
        }
    }

    func testAPressHeldAcrossTheChangeOfFaceIsCancelled() throws {
        try withDeck { deck, knob, host in
            deck.launch.canLaunch = true
            deck.launch.pictureReady = true
            deck.apply(frame(nil))
            let center = CGPoint(x: knob.bounds.midX, y: knob.bounds.midY)
            deck.input.begin(knob, at: center)
            deck.apply(frame())
            deck.input.end(knob, at: center)
            wait("the button") { deck.metal.launchDisplay == .waiting }
            XCTAssertEqual(host.presses, 0)
            deck.input.begin(knob, at: center)
            deck.apply(frame(nil))
            deck.input.end(knob, at: center)
            XCTAssertEqual(host.presses, 0)
        }
    }

    /// Nothing is launched yet: a host that implements nothing has a press that does nothing.
    func testTheDefaultHostDoesNothing() throws {
        try withButton { deck, knob, _ in
            let silent = SilentHost()
            deck.launch.delegate = silent
            XCTAssertTrue(knob.accessibilityPerformPress())
            XCTAssertEqual(deck.metal.launchDisplay, .waiting)
            deck.clear()
            XCTAssertEqual(deck.metal.launchDisplay, .normal)
            XCTAssertFalse(deck.metal.showsLaunchButton)
        }
    }
}
