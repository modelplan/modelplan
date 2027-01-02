// SPDX-License-Identifier: MIT
import AppKit
import WebKit
import ModelPlanCockpitWeb
import ModelPlanShellInterface
@testable import ModelPlanTEShell
import XCTest
@testable import ModelPlanAppIntegration

@MainActor final class NativeDeckInputTests: XCTestCase {
    private func withFocusDeck(_ run: (NativeDeckMount, NSWindow) throws -> Void) throws {
        _ = NSApplication.shared
        for dark in [false, true] {
            let deck = try NativeDeckMount(appearance: .init(theme: dark ? .night : .day,
                locale: .en, profile: .full, skin: dark ? .teBlack : .teSilver))
            let window = NSWindow(contentRect: deck.surfaceBounds, styleMask: [.titled], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            defer { window.close() }
            deck.install(WKWebView(), in: try XCTUnwrap(window.contentView))
            deck.place(in: deck.surfaceBounds, scale: 1)
            try run(deck, window)
        }
    }

    private func focusFrame(_ focus: String? = nil, lock: HardwareInputLock? = nil) -> HardwareFrame {
        .init(context: "synthetic", viewRevision: 1, lamps: [], disabled: [],
              legends: [.init(partId: "key-all", text: "All"), .init(partId: "key-alert", text: "Alerts")],
              currentTier: .h, sliderPosition: 1, a11ySummary: "Summary",
              focus: focus.map { .focusRequest(.init(partId: $0)) }, inputLock: lock)
    }

    func testAlertsKeyShowsTheNoUnreadHintOnlyWhileTheLampIsOff() throws {
        try withFocusDeck { deck, _ in
            let key = try XCTUnwrap(deck.input.parts["key-alert"])
            for state in [HardwareLampState.off, .white, .orange, .off] {
                deck.apply(.init(context: "synthetic", viewRevision: 1,
                                 lamps: [.init(partId: "key-alert-lamp", state: state)], disabled: [],
                                 currentTier: .h, sliderPosition: 1, a11ySummary: "Summary"))
                XCTAssertEqual(key.toolTip, state == .off ? "No unread alerts" : nil)
            }
        }
    }

    func testCloseAndReopenRestoresLastDeckPart() throws {
        try withFocusDeck { deck, window in
            deck.apply(focusFrame())
            let all = try XCTUnwrap(deck.input.parts["key-all"])
            XCTAssertTrue(window.makeFirstResponder(all))
            deck.setInputSuspended(true)
            XCTAssertTrue(window.makeFirstResponder(nil))
            deck.setInputSuspended(false)
            XCTAssertTrue(window.firstResponder === all)
            XCTAssertEqual(all.accessibilityLabel(), "All")
            XCTAssertTrue(all.isAccessibilityEnabled())
        }
    }

    func testOverlayDismissalWithoutDirectiveRestoresPreviousPart() throws {
        try withFocusDeck { deck, window in
            deck.apply(focusFrame())
            let all = try XCTUnwrap(deck.input.parts["key-all"])
            XCTAssertTrue(window.makeFirstResponder(all))
            deck.apply(focusFrame("lcd-main", lock: .init(reason: "Help")))
            XCTAssertFalse(all.isAccessibilityEnabled())
            deck.apply(focusFrame())
            XCTAssertTrue(window.firstResponder === all)
            XCTAssertTrue(all.isAccessibilityEnabled())
            deck.input.advance(from: all.id, backwards: true)
            XCTAssertTrue(window.firstResponder === deck.input.parts["key-close"])
        }
    }

    func testFocusReturnSurvivesLaterRepaintDuringClose() throws {
        try withFocusDeck { deck, window in
            deck.apply(focusFrame("key-all"))
            deck.setInputSuspended(true)
            // The page's focus request arrives during suspension. A later repaint has no directive.
            deck.apply(focusFrame("key-alert"))
            deck.apply(focusFrame())
            deck.setInputSuspended(false)
            XCTAssertTrue(window.firstResponder === deck.input.parts["key-alert"])
        }
    }

    func testCommitRequiresReleaseAndStaysCancelledAfterSlidingBack() throws {
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        var events = [HardwareInputEvent]()
        deck.onInput = { events.append($0.event) }
        var sequence = 0
        deck.nextPointer = { sequence += 1; return sequence }
        deck.apply(.init(context: "a", viewRevision: 1, lamps: [], disabled: [], a11ySummary: "Reading"))
        let key = try XCTUnwrap(deck.input.parts["key-close"])
        XCTAssertEqual(key.accessibilityRole(), .button)
        let center = CGPoint(x: key.bounds.midX, y: key.bounds.midY)
        deck.input.begin(key, at: center)
        XCTAssertTrue(events.isEmpty)
        deck.input.move(key, to: CGPoint(x: -3, y: 0))
        deck.input.end(key, at: center)
        XCTAssertEqual(events, [.cancel(.init(partId: "key-close", pointerGen: 1, reason: .slidOff))])
        deck.input.begin(key, at: center)
        deck.input.end(key, at: center)
        XCTAssertEqual(events.last, .commit(.init(partId: "key-close", pointerGen: 2)))
        deck.input.begin(key, at: center)
        deck.input.cancel(.windowResignedKey)
        deck.input.end(key, at: center)
        XCTAssertEqual(events.last, .cancel(.init(partId: "key-close", pointerGen: 3, reason: .windowResignedKey)))
    }
}

extension NativeDeckInputTests {
    func testControlsFollowLayoutAndPageFocusAndExposeDisabledReasons() throws {
        _ = NSApplication.shared
        let deck = try NativeDeckMount(appearance: .init(theme: .night, locale: .en, profile: .full, skin: .teBlack))
        let window = NSWindow(contentRect: deck.surfaceBounds, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        let page = WKWebView()
        deck.install(page, in: try XCTUnwrap(window.contentView))
        deck.place(in: deck.surfaceBounds, scale: 1)
        var events = [HardwareInputEvent]()
        deck.onInput = { events.append($0.event) }
        let frame = HardwareFrame(context: "test", viewRevision: 1, lamps: [],
            disabled: [.init(partId: "key-next", reason: "One page"), .init(partId: "key-model-2", reason: "No more models")],
            legends: [.init(partId: "key-all", text: "All"), .init(partId: "key-next", text: "Next"),
                      .init(partId: "key-page-models", text: "Models")],
            currentTier: .h, sliderPosition: 1, a11ySummary: "Four plans",
            focus: .focusRequest(.init(partId: "key-all")))
        deck.apply(frame)
        let all = try XCTUnwrap(deck.input.parts["key-all"])
        XCTAssertTrue(window.firstResponder === all)
        XCTAssertEqual(all.accessibilityLabel(), "All")
        XCTAssertEqual(events.last, .focusChanged(.init(partId: "key-all")))
        let next = try XCTUnwrap(deck.input.parts["key-next"])
        XCTAssertEqual(next.accessibilityHelp(), "One page")
        let empty = try XCTUnwrap(deck.input.parts["key-model-2"])
        XCTAssertEqual(empty.accessibilityLabel(), "Models 2")
        XCTAssertEqual(empty.accessibilityHelp(), "No more models")
        XCTAssertFalse(empty.isAccessibilityEnabled())
        XCTAssertFalse(next.accessibilityPerformPress())
        deck.input.advance(from: "key-sub-4", backwards: false)
        XCTAssertTrue(window.firstResponder === deck.input.parts["key-alert"])
        deck.input.advance(from: "lcd-main", backwards: false)
        let knob = try XCTUnwrap(deck.input.parts["knob"])
        XCTAssertTrue(window.firstResponder === knob)
        XCTAssertEqual(knob.accessibilityRole(), .incrementor)
        XCTAssertTrue(knob.accessibilityPerformIncrement())
        XCTAssertTrue(events.contains(.knobStep(.init(partId: "knob", tier: .xh))))
        let lever = try XCTUnwrap(deck.input.parts["range-lever"])
        XCTAssertEqual(lever.accessibilityRole(), .slider)
        XCTAssertTrue(lever.accessibilityPerformDecrement())
        XCTAssertTrue(events.contains(.slider(.init(partId: lever.id, phase: .committed, position: 0))))
        XCTAssertTrue(all.accessibilityPerformPress())
        XCTAssertTrue(deck.input.pressed.keys.contains("key-all"))
    }
}

extension NativeDeckInputTests {
    func testUnknownCurrentTierTurnsFromRecommendation() throws {
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        var events = [HardwareInputEvent]()
        deck.onInput = { events.append($0.event) }
        let knob = try XCTUnwrap(deck.input.parts["knob"])
        deck.apply(.init(context: "deck", viewRevision: 1, lamps: [],
                         disabled: [.init(partId: "knob-tier-h", reason: "Unavailable")],
                         recommendedTier: .m, a11ySummary: "Models"))
        XCTAssertTrue(knob.isAccessibilityEnabled())
        XCTAssertEqual(knob.accessibilityValue() as? String, "Recommended ★M")
        XCTAssertNil(deck.controls.currentTier)
        XCTAssertEqual(deck.controls.recommendedTier, .m)
        XCTAssertTrue(knob.accessibilityPerformIncrement())
        XCTAssertTrue(events.contains(.knobStep(.init(partId: "knob", tier: .xh))))

        deck.apply(.init(context: "deck", viewRevision: 1, lamps: [], disabled: [],
                         previewTier: .max, recommendedTier: .m, a11ySummary: "Models"))
        XCTAssertEqual(knob.accessibilityValue() as? String, "Preview MAX, recommended ★M")
        XCTAssertNil(deck.controls.currentTier)

        deck.apply(.init(context: "deck", viewRevision: 2, lamps: [],
                         disabled: [.init(partId: "knob", reason: "No efforts")], a11ySummary: "Models"))
        XCTAssertFalse(knob.isAccessibilityEnabled())
        XCTAssertFalse(knob.accessibilityPerformIncrement())
    }

    func testUnknownCurrentTierRestsAndTurnsFromPublishedFallback() throws {
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full,
                                                       reduceMotion: true, skin: .teSilver))
        var events = [HardwareInputEvent]()
        deck.onInput = { events.append($0.event) }
        let knob = try XCTUnwrap(deck.input.parts["knob"])
        func frame(preview: String? = nil) throws -> HardwareFrame {
            var fields: [String: Any] = ["context": "deck", "viewRevision": 1, "lamps": [], "disabled": [],
                                         "fallbackTier": "XH", "a11ySummary": "Models"]
            fields["previewTier"] = preview
            return try JSONDecoder().decode(HardwareFrame.self, from: JSONSerialization.data(withJSONObject: fields))
        }

        deck.apply(try frame())
        let angles = TEControlParameters.d26.knob
        XCTAssertEqual(deck.metal.displayedKnobAngle, angles.angle(of: .xhigh))
        XCTAssertNil(deck.controls.currentTier)
        XCTAssertNil(deck.controls.recommendedTier)
        XCTAssertEqual(knob.accessibilityValue() as? String, "Current tier unknown")
        XCTAssertTrue(knob.accessibilityPerformIncrement())
        XCTAssertTrue(events.contains(.knobStep(.init(partId: "knob", tier: .max))))

        deck.apply(try frame(preview: "MAX"))
        XCTAssertEqual(deck.metal.displayedKnobAngle, angles.angle(of: .max))
        deck.apply(try frame())
        XCTAssertEqual(deck.metal.displayedKnobAngle, angles.angle(of: .xhigh))
    }

    func testKeyboardHelpOwnsNativeRespondersAndHardwareActions() throws {
        _ = NSApplication.shared
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        let window = NSWindow(contentRect: deck.surfaceBounds, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        let page = WKWebView()
        deck.install(page, in: try XCTUnwrap(window.contentView))
        deck.place(in: deck.surfaceBounds, scale: 1)
        var events: [HardwareInputEvent] = []
        deck.onInput = { events.append($0.event) }
        let knob = try XCTUnwrap(deck.input.parts["knob"])
        let lever = try XCTUnwrap(deck.input.parts["range-lever"])
        let close = try XCTUnwrap(deck.input.parts["key-close"])
        @MainActor func apply(focus: String, lock: HardwareInputLock? = nil) {
            deck.apply(.init(context: "deck", viewRevision: 1, lamps: [], disabled: [], currentTier: .h,
                             previewTier: .xh, sliderPosition: 1, a11ySummary: "Summary",
                             focus: .focusRequest(.init(partId: focus)), inputLock: lock))
        }
        @MainActor func key(_ code: UInt16, _ characters: String) throws -> Bool {
            let event = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
                timestamp: 0, windowNumber: window.windowNumber, context: nil, characters: characters,
                charactersIgnoringModifiers: characters, isARepeat: false, keyCode: code))
            return deck.routeKey(event)
        }
        apply(focus: lever.id)
        XCTAssertTrue(window.firstResponder === lever)
        XCTAssertTrue(try key(44, "?"))
        apply(focus: "lcd-main", lock: .init(reason: "Keyboard shortcuts are open"))
        XCTAssertTrue((window.firstResponder as? NSView)?.isDescendant(of: deck.lcd) == true)
        events.removeAll()
        deck.input.begin(close, at: .zero)
        deck.input.end(close, at: .zero)
        XCTAssertFalse(close.accessibilityPerformPress())
        XCTAssertFalse(lever.accessibilityPerformDecrement())
        XCTAssertFalse(knob.accessibilityPerformIncrement())
        XCTAssertFalse(try key(36, "\r"), "Return belongs to WebKit")
        XCTAssertTrue(try key(53, "\u{1b}"))
        XCTAssertEqual(events, [.key(.init(key: "Escape", code: "Escape", modifiers: [], isRepeat: false))])
        apply(focus: lever.id)
        XCTAssertTrue(window.firstResponder === lever)
        XCTAssertTrue(lever.accessibilityPerformDecrement())
    }

    func testAlertsAllowsNativeNavigationAndRestoresTheOpener() throws {
        _ = NSApplication.shared
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        let window = NSWindow(contentRect: deck.surfaceBounds, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        deck.install(WKWebView(), in: try XCTUnwrap(window.contentView))
        deck.place(in: deck.surfaceBounds, scale: 1)
        let alert = try XCTUnwrap(deck.input.parts["key-alert"])
        let usage = try XCTUnwrap(deck.input.parts["key-page-usage"])
        let lever = try XCTUnwrap(deck.input.parts["range-lever"])
        var events: [HardwareInputEvent] = []
        deck.onInput = { events.append($0.event) }
        deck.apply(.init(context: "deck", viewRevision: 1, lamps: [], disabled: [], currentTier: .h,
                         sliderPosition: 1, a11ySummary: "Alerts", focus: .focusRequest(.init(partId: "lcd-main")),
                         inputLock: .init(reason: "Reminders are open", allowedParts: [alert.id, usage.id])))
        XCTAssertTrue((window.firstResponder as? NSView)?.isDescendant(of: deck.lcd) == true)
        XCTAssertTrue(alert.isAccessibilityEnabled())
        XCTAssertFalse(lever.accessibilityPerformDecrement())
        XCTAssertTrue(usage.accessibilityPerformPress())
        XCTAssertTrue(events.contains { event in
            if case .commit(let commit) = event { return commit.partId == usage.id }
            return false
        })
        deck.apply(.init(context: "deck", viewRevision: 1, lamps: [], disabled: [], a11ySummary: "Usage",
                         focus: .focusRequest(.init(partId: alert.id))))
        XCTAssertTrue(window.firstResponder === alert)
    }

    func testAnAttachedSheetCancelsThePressAndOwnsDeckInput() throws {
        _ = NSApplication.shared
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        let window = NSWindow(contentRect: deck.surfaceBounds, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        deck.install(WKWebView(), in: try XCTUnwrap(window.contentView))
        deck.place(in: deck.surfaceBounds, scale: 1)
        var events: [HardwareInputEvent] = []
        deck.onInput = { events.append($0.event) }
        deck.apply(.init(context: "deck", viewRevision: 1, lamps: [], disabled: [], currentTier: .h,
                         sliderPosition: 1, a11ySummary: "Summary"))
        let close = try XCTUnwrap(deck.input.parts["key-close"])
        let knob = try XCTUnwrap(deck.input.parts["knob"])
        let point = CGPoint(x: close.bounds.midX, y: close.bounds.midY)
        let sheet = NSWindow(contentRect: CGRect(x: 0, y: 0, width: 160, height: 80),
                             styleMask: [.titled], backing: .buffered, defer: false)
        sheet.isReleasedWhenClosed = false
        window.orderFront(nil)
        deck.input.begin(close, at: point)
        window.beginSheet(sheet)
        defer {
            if window.attachedSheet === sheet { window.endSheet(sheet) }
            sheet.orderOut(nil)
            sheet.close()
        }
        XCTAssertTrue(window.attachedSheet === sheet)
        XCTAssertTrue(deck.ownsDeckInput)
        deck.input.end(close, at: point)
        XCTAssertFalse(close.accessibilityPerformPress())
        XCTAssertFalse(knob.accessibilityPerformIncrement())
        XCTAssertFalse(events.contains { if case .commit = $0 { return true }; return false })
        let cancelled = events.compactMap { event -> HardwareCancel? in
            if case .cancel(let cancellation) = event { return cancellation }
            return nil
        }
        XCTAssertEqual(cancelled.map(\.partId), [close.id])
    }

    func testControlsStayQuietUntilTheFirstFrameAndAfterClear() throws {
        _ = NSApplication.shared
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        var messages = [HardwareInputEvent]()
        deck.onInput = { messages.append($0.event) }
        let key = try XCTUnwrap(deck.input.parts["key-all"])
        func checkQuiet() {
            XCTAssertTrue(deck.input.parts.values.allSatisfy { !$0.enabled && !$0.isAccessibilityEnabled() })
            XCTAssertNil(deck.controls.range)
            XCTAssertNil(deck.controls.currentTier)
            XCTAssertNil(deck.controls.recommendedTier)
            XCTAssertEqual(Set(deck.controls.legends.map(\.partId)), Self.fixedKeys)
            deck.input.begin(key, at: .zero)
            deck.input.end(key, at: .zero)
            XCTAssertFalse(key.accessibilityPerformPress())
            XCTAssertTrue(deck.input.pressed.isEmpty)
            XCTAssertTrue(messages.isEmpty)
        }
        checkQuiet()
        deck.apply(.init(context: "first", viewRevision: 1, lamps: [.init(partId: "key-all-lamp", state: .orange)],
                         disabled: [], legends: [.init(partId: "key-all", text: "All")], currentTier: .h,
                         sliderPosition: 2, a11ySummary: "All"))
        XCTAssertTrue(key.enabled)
        deck.clear()
        checkQuiet()
    }

    func testFocusRingFollowsNavigationRatherThanInitialResponderOrShortcuts() throws {
        _ = NSApplication.shared
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        let window = NSWindow(contentRect: deck.surfaceBounds, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        deck.install(WKWebView(), in: try XCTUnwrap(window.contentView))
        deck.place(in: deck.surfaceBounds, scale: 1)
        let frame = HardwareFrame(context: "synthetic", viewRevision: 1, lamps: [], disabled: [],
                                  currentTier: .h, sliderPosition: 1, a11ySummary: "Summary")
        deck.input.fullKeyboardAccess = { false }
        deck.apply(frame)
        let lever = try XCTUnwrap(deck.input.parts["range-lever"])
        XCTAssertTrue(window.makeFirstResponder(lever))
        func press(_ code: UInt16, _ text: String, flags: NSEvent.ModifierFlags = []) throws {
            let event = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags,
                timestamp: 0, windowNumber: window.windowNumber, context: nil, characters: text,
                charactersIgnoringModifiers: text, isARepeat: false, keyCode: code))
            XCTAssertTrue(deck.routeKey(event))
        }
        deck.input.fullKeyboardAccess = { true }
        XCTAssertEqual(deck.input.focusRing, "range-lever")
        deck.input.fullKeyboardAccess = { false }
        XCTAssertNil(deck.input.focusRing)
        try press(18, "1", flags: .command)
        XCTAssertNil(deck.input.focusRing)
        try press(124, "\u{F703}")
        XCTAssertEqual(deck.input.focusRing, "range-lever")
        let point = CGPoint(x: lever.bounds.midX, y: lever.bounds.midY)
        deck.input.fullKeyboardAccess = { true }
        deck.input.begin(lever, at: point)
        deck.input.end(lever, at: point)
        XCTAssertNil(deck.input.focusRing)
        try press(48, "\t")
        XCTAssertEqual(deck.input.focusRing, "key-close")
        try press(48, "\t")
        XCTAssertEqual(deck.input.focusRing, "key-all")
        deck.input.begin(lever, at: point)
        deck.input.end(lever, at: point)
        XCTAssertNil(deck.input.focusRing)
        try press(48, "\t", flags: .shift)
        XCTAssertEqual(deck.input.focusRing, "range-lever")
        deck.input.fullKeyboardAccess = { false }
        deck.clear()
        deck.apply(frame)
        XCTAssertTrue(window.makeFirstResponder(lever))
        XCTAssertNil(deck.input.focusRing)
    }

    func testKnobScrollKeepsKeyboardFocusVisibleButPointerFocusQuiet() throws {
        try withFocusDeck { deck, window in
            deck.apply(focusFrame("key-page-quota"))
            let knob = try XCTUnwrap(deck.input.parts["knob"])
            let wheel = try XCTUnwrap(CGEvent(scrollWheelEvent2Source: nil, units: .line,
                                              wheelCount: 1, wheel1: 1, wheel2: 0, wheel3: 0))
            let scroll = try XCTUnwrap(NSEvent(cgEvent: wheel))
            knob.scrollWheel(with: scroll)
            deck.apply(focusFrame("knob"))
            XCTAssertNil(deck.input.focusRing)

            deck.apply(focusFrame("key-page-quota"))
            // Tab after a pointer starts again from the end of the order. An arrow first turns
            // the focused key into a keyboard focus.
            let arrow = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [],
                timestamp: 0, windowNumber: window.windowNumber, context: nil, characters: "\u{F702}",
                charactersIgnoringModifiers: "\u{F702}", isARepeat: false, keyCode: 123))
            XCTAssertTrue(deck.routeKey(arrow))
            XCTAssertEqual(deck.input.focusRing, "key-page-quota")
            let tab = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: .shift,
                timestamp: 0, windowNumber: window.windowNumber, context: nil, characters: "\t",
                charactersIgnoringModifiers: "\t", isARepeat: false, keyCode: 48))
            XCTAssertTrue(deck.routeKey(tab))
            XCTAssertEqual(deck.input.focusRing, "key-alert")
            knob.scrollWheel(with: scroll)
            deck.apply(focusFrame("knob"))
            XCTAssertEqual(deck.input.focusRing, "knob")
        }
    }

    func testWindowShortcutsAndLCDTabHandoff() throws {
        _ = NSApplication.shared
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        let window = NSWindow(contentRect: deck.surfaceBounds, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        let page = WKWebView()
        deck.install(page, in: try XCTUnwrap(window.contentView))
        deck.place(in: deck.surfaceBounds, scale: 1)
        var events = [HardwareInputEvent]()
        deck.onInput = { events.append($0.event) }
        func frame(_ focus: HardwareFocus? = nil) -> HardwareFrame {
            .init(context: "deck", viewRevision: 3, lamps: [], disabled: [], currentTier: .h,
                  sliderPosition: 1, a11ySummary: "Summary", focus: focus)
        }
        deck.apply(frame())
        func route(_ code: UInt16, _ text: String, _ flags: NSEvent.ModifierFlags = []) throws -> Bool {
            let event = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: flags,
                timestamp: 0, windowNumber: window.windowNumber, context: nil, characters: text,
                charactersIgnoringModifiers: text, isARepeat: false, keyCode: code))
            return deck.routeKey(event)
        }
        for (code, text, expected, flags): (UInt16, String, String, NSEvent.ModifierFlags) in [
            (13, "w", "w", .command), (53, "\u{1b}", "Escape", []), (36, "\r", "Enter", .command),
            (18, "1", "1", .command), (19, "2", "2", .command), (20, "3", "3", .command), (21, "4", "4", .command)
        ] {
            XCTAssertTrue(try route(code, text, flags))
            guard case .key(let key) = events.last else { return XCTFail("Missing shortcut") }
            XCTAssertEqual(key.key, expected)
            XCTAssertEqual(key.modifiers, flags.isEmpty ? [] : [.meta])
        }
        deck.apply(frame(.focusRequest(.init(partId: "lcd-main"))))
        XCTAssertFalse(try route(48, "\t"))
        deck.apply(frame(.focusExit(.init(partId: "lcd-main", direction: .next))))
        XCTAssertTrue(window.firstResponder === deck.input.parts["knob"])
        deck.apply(frame(.focusExit(.init(partId: "lcd-main", direction: .prev))))
        XCTAssertTrue(window.firstResponder === deck.input.parts["key-model-more"])
        deck.clear()
        XCTAssertFalse(try route(13, "w", .command))
        XCTAssertFalse(try XCTUnwrap(deck.input.parts["key-all"]).accessibilityPerformPress())
    }
}

extension NativeDeckInputTests {
    func testKnobHintSitsBelowChassisAndSharesItsRightAlignment() {
        let chassis = CGRect(x: 120, y: 360, width: 580, height: 528)
        let hint = NativeDeckMount.knobHintFrame(chassis: chassis, size: CGSize(width: 220, height: 22))
        XCTAssertEqual(hint.maxY, chassis.minY - 8)
        XCTAssertEqual(hint.maxX, chassis.maxX - 20)
    }

    func testTierHitUsesThePrintedLabelAndLampOutsideTheRim() throws {
        let lamp = CGRect(x: 529, y: 490, width: 5, height: 5)
        let target = DeckTierTarget(level: .max, lamp: lamp)
        let center = CGPoint(x: 496, y: 472)
        XCTAssertTrue(target.contains(CGPoint(x: 549, y: 493), center: center))
        XCTAssertTrue(target.contains(CGPoint(x: 527, y: 493), center: center))
        XCTAssertFalse(target.contains(CGPoint(x: 523, y: 489), center: center))
        XCTAssertFalse(target.contains(CGPoint(x: 549, y: 507), center: center))
    }
}

extension NativeDeckInputTests {
    func testViewKeysCommitOnceAtPressAndIgnoreSlideOut() throws {
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        var events = [HardwareInputEvent]()
        deck.onInput = { events.append($0.event) }
        var sequence = 0
        deck.nextPointer = { sequence += 1; return sequence }
        deck.apply(.init(context: "deck", viewRevision: 1, lamps: [], disabled: [], a11ySummary: ""))
        for view in deck.input.parts.values where view.part.kind == .key && view.id != "key-close" {
            events.removeAll()
            deck.input.begin(view, at: .zero)
            let expected = HardwareInputEvent.commit(.init(partId: view.id, pointerGen: sequence))
            XCTAssertEqual(events, [expected], view.id)
            XCTAssertNotNil(deck.input.pressed[view.id])
            deck.input.move(view, to: CGPoint(x: -3, y: 0))
            deck.input.end(view, at: CGPoint(x: -3, y: 0))
            XCTAssertEqual(events, [expected], view.id)
        }
        let next = try XCTUnwrap(deck.input.parts["key-next"])
        deck.apply(.init(context: "deck", viewRevision: 2, lamps: [],
                         disabled: [.init(partId: next.id, reason: "One page")], a11ySummary: ""))
        events.removeAll()
        deck.input.begin(next, at: .zero)
        XCTAssertTrue(events.isEmpty)
    }

    private final class Counter: TEHapticPerforming {
        var events: [TEHapticKind] = []
        func perform(_ kind: TEHapticKind) { events.append(kind) }
    }

    func testNeedleTracksAtThresholdAndRegrabsTheLastPaintedAngle() throws {
        _ = NSApplication.shared
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        let clock = TEManualClock()
        let input = DeckInput(deck: deck, clock: clock)
        deck.input = input
        let knob = try XCTUnwrap(input.parts["knob"])
        let center = CGPoint(x: knob.bounds.midX, y: knob.bounds.midY)
        let frame = HardwareFrame(context: "deck", viewRevision: 1, lamps: [], disabled: [],
                                  currentTier: .h, sliderPosition: 1, a11ySummary: "")
        deck.apply(frame)
        func up(_ delta: CGFloat) -> CGPoint { CGPoint(x: center.x, y: center.y - delta) }
        input.begin(knob, at: center)
        input.move(knob, to: up(3))
        XCTAssertEqual(input.knob.needleAngle, 0)
        input.move(knob, to: up(4))
        XCTAssertEqual(input.knob.needleAngle, 4 * 60.0 / 26, accuracy: 0.001)
        XCTAssertEqual(input.knob.shown, .high)
        input.move(knob, to: up(16))
        let selected = input.knob.shown
        XCTAssertNotEqual(selected, .high)
        input.end(knob, at: up(16))
        let painted = input.knob.needleAngle
        clock.advance(40)
        XCTAssertGreaterThan(input.knob.needleAngle, painted)
        input.begin(knob, at: center)
        XCTAssertEqual(input.knob.needleAngle, painted, accuracy: 0.001)
        XCTAssertEqual(input.knob.shown, selected)
        input.move(knob, to: up(4))
        XCTAssertEqual(input.knob.needleAngle, painted + 4 * 60.0 / 26, accuracy: 0.001)
        input.end(knob, at: up(4))
        clock.advance(116)
        XCTAssertEqual(input.knob.needleAngle, 60, accuracy: 0.001)
    }

    func testForceTouchDragFeedbackIsLocalAndCorrectionsAreSilent() throws {
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        let counter = Counter(), clock = TEManualClock()
        let input = DeckInput(deck: deck, clock: clock, haptics: counter)
        deck.input = input
        var enabled = true
        input.hapticsEnabled = { enabled }
        let knob = try XCTUnwrap(input.parts["knob"])
        let center = CGPoint(x: knob.bounds.midX, y: knob.bounds.midY)
        let frame = HardwareFrame(context: "deck", viewRevision: 1, lamps: [], disabled: [],
                                  currentTier: .h, sliderPosition: 0, a11ySummary: "")
        deck.apply(frame)
        input.begin(knob, at: center, forceTouch: true)
        func drag(_ dy: Double) {
            clock.advance(81)
            input.move(knob, to: CGPoint(x: center.x, y: center.y - dy))
        }
        drag(26)
        XCTAssertEqual(counter.events, [.detent])
        drag(52)
        drag(62)
        drag(80)
        XCTAssertEqual(counter.events, [.detent, .detent, .endStop])
        input.end(knob, at: center)
        clock.advance(81)
        input.update(.init(context: "deck", viewRevision: 1, lamps: [], disabled: [],
                           currentTier: .l, sliderPosition: 2, a11ySummary: ""), previous: frame)
        XCTAssertEqual(counter.events.count, 3)
        input.begin(knob, at: center)
        drag(26)
        input.end(knob, at: center)
        enabled = false
        input.begin(knob, at: center, forceTouch: true)
        drag(26)
        input.end(knob, at: center)
        XCTAssertEqual(counter.events.count, 3)
        enabled = true
        let lever = try XCTUnwrap(input.parts["range-lever"])
        input.begin(lever, at: CGPoint(x: 200, y: 12), forceTouch: true)
        input.move(lever, to: CGPoint(x: 100, y: 12))
        XCTAssertEqual(counter.events.count, 3)
        input.end(lever, at: CGPoint(x: 100, y: 12))
        XCTAssertEqual(counter.events, [.detent, .detent, .endStop, .leverSeat])
    }
}

extension NativeDeckInputTests {
    private final class SoundCounter: TESoundPlaying {
        var cues: [TESoundCue] = []
        func startLatencyMs(for cue: TESoundCue) -> Double? { 0 }
        func play(_ cue: TESoundCue) { cues.append(cue) }
    }

    func testKeySoundFollowsLivePreferenceAndPhysicalRelease() throws {
        func appearance(_ enabled: Bool) -> CockpitAppearance {
            .init(theme: .day, locale: .en, profile: .full, skin: .teSilver, teKeySounds: enabled)
        }
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        let clock = TEManualClock(), sound = SoundCounter()
        let input = DeckInput(deck: deck, clock: clock, sound: sound)
        deck.input = input
        deck.apply(.init(context: "deck", viewRevision: 1, lamps: [],
                         disabled: [.init(partId: "key-next", reason: "One page")], a11ySummary: ""))
        let all = try XCTUnwrap(input.parts["key-all"])
        let close = try XCTUnwrap(input.parts["key-close"])
        input.begin(all, at: .zero)
        clock.advance(50)
        input.end(all, at: .zero)
        XCTAssertTrue(sound.cues.isEmpty)
        deck.update(appearance(true))
        input.begin(try XCTUnwrap(input.parts["key-next"]), at: .zero)
        XCTAssertTrue(sound.cues.isEmpty)
        input.begin(all, at: .zero)
        XCTAssertEqual(sound.cues, [.press(0)])
        clock.advance(50)
        input.end(all, at: .zero)
        XCTAssertEqual(sound.cues, [.press(0), .release])
        input.begin(close, at: .zero)
        clock.advance(50)
        input.move(close, to: CGPoint(x: -3, y: 0))
        input.end(close, at: .zero)
        XCTAssertEqual(sound.cues, [.press(0), .release, .press(1), .release])
        XCTAssertTrue(input.activate(all))
        XCTAssertEqual(sound.cues.last, .press(2))
        input.begin(close, at: .zero)
        clock.advance(50)
        deck.update(appearance(false))
        input.end(close, at: .zero)
        XCTAssertEqual(sound.cues.last, .press(0))
        deck.update(appearance(true))
        input.begin(close, at: .zero)
        let beforeClose = sound.cues
        clock.advance(100)
        deck.setInputSuspended(true)
        input.end(close, at: .zero)
        XCTAssertFalse(input.activate(all))
        XCTAssertEqual(sound.cues, beforeClose)
    }
}

extension NativeDeckInputTests {
    private final class KeyWindow: NSWindow {
        override var isKeyWindow: Bool { true }
    }

    func testPressOnAPrintedTierTheModelLacksAsksForItsLine() throws {
        _ = NSApplication.shared
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        let window = KeyWindow(contentRect: deck.surfaceBounds, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        deck.install(WKWebView(), in: try XCTUnwrap(window.contentView))
        deck.place(in: deck.surfaceBounds, scale: 1)
        var events = [HardwareInputEvent]()
        deck.onInput = { events.append($0.event) }
        deck.apply(dialFrame(missing: ["xh", "max"]))
        let knob = try XCTUnwrap(deck.input.parts["knob"])
        let lamp = try XCTUnwrap(deck.surface.parts.first { $0.id == "tier-lamp-max" }).rect
        let printed = CGPoint(x: lamp.x + lamp.w / 2, y: lamp.y + lamp.h / 2)
        XCTAssertEqual(deck.input.missingTier(at: printed), .max)
        XCTAssertNil(deck.input.tier(at: printed))
        XCTAssertTrue(deck.controls.hitTest(printed) === knob)
        let rect = knob.part.rect
        let press = CGPoint(x: knob.bounds.midX + printed.x - (rect.x + rect.w / 2),
                            y: knob.bounds.midY + printed.y - (rect.y + rect.h / 2))
        events.removeAll()
        // A press can interrupt the hover delay before the pointer moves again on the same tier.
        deck.input.hoverTier(at: printed)
        deck.input.begin(knob, at: press)
        deck.input.end(knob, at: press)
        XCTAssertEqual(events, [.lockedKeyHint(.init(partId: "knob-tier-max"))])
        events.removeAll()
        deck.input.hoverTier(at: printed)
        XCTAssertTrue(events.isEmpty)
        // The first hover's timer must stay cancelled. Only the second hover can send this hint.
        // The hint comes from a 0.35 s timer; a busy Mac runs it late (#4477).
        let hinted = Date().addingTimeInterval(10)
        while events.isEmpty, Date() < hinted {
            RunLoop.current.run(until: Date().addingTimeInterval(0.02))
        }
        XCTAssertEqual(events, [.lockedKeyHint(.init(partId: "knob-tier-max"))])
    }

    private func dialFrame(_ preview: HardwareTier? = nil, missing: [String] = []) -> HardwareFrame {
        .init(context: "dial", viewRevision: 1, lamps: [],
              disabled: missing.map { .init(partId: "knob-tier-" + $0, reason: "Unavailable") },
              currentTier: .h, previewTier: preview, sliderPosition: 0, a11ySummary: "")
    }

    func testOnlyOfferedTiersCanStepPulseOrSettle() throws {
        _ = NSApplication.shared
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        let clock = TEManualClock(), pulses = Counter()
        let input = DeckInput(deck: deck, clock: clock, haptics: pulses)
        deck.input = input
        input.hapticsEnabled = { true }
        let knob = try XCTUnwrap(input.parts["knob"])
        var events = [HardwareInputEvent]()
        deck.onInput = { events.append($0.event) }
        deck.apply(dialFrame(missing: ["l", "m", "xh"]))
        let center = CGPoint(x: knob.bounds.midX, y: knob.bounds.midY)
        input.begin(knob, at: center, forceTouch: true)
        input.move(knob, to: CGPoint(x: center.x, y: center.y - 26))
        XCTAssertTrue(pulses.events.isEmpty)
        XCTAssertEqual(input.knob.shown, .high)
        clock.advance(90)
        input.move(knob, to: CGPoint(x: center.x, y: center.y - 52))
        input.end(knob, at: center)
        clock.advance(120)
        XCTAssertEqual(pulses.events, [.detent])
        XCTAssertEqual(input.knob.needleAngle, 120, accuracy: 0.001)
        XCTAssertTrue(knob.accessibilityPerformDecrement())
        XCTAssertEqual(events.last, .knobStep(.init(partId: "knob", tier: .h)))
        input.knob.scrollNotches(1)
        XCTAssertEqual(input.knob.shown, .max)
        _ = input.knob.keyDown(.home, isRepeat: false)
        XCTAssertEqual(input.knob.shown, .high)
        XCTAssertFalse(input.knob.labelDown(.xhigh, button: .primary, pointerId: 2).isEmpty)
        input.knob.scrollContinuous(dx: 0, dy: TEDesignParams.KnobAddendum.Values.wheelFirstPt, phase: .began)
        XCTAssertEqual(input.knob.shown, .max)
        deck.apply(dialFrame(.max, missing: ["l", "m", "xh"]))
        input.begin(knob, at: center)
        deck.apply(dialFrame(missing: ["l", "m", "xh", "max"]))
        input.end(knob, at: center)
        XCTAssertEqual(input.knob.shown, .high)
        XCTAssertEqual(input.knob.needleAngle, 0)
        let lever = try XCTUnwrap(input.parts["range-lever"])
        clock.advance(100)
        input.begin(lever, at: .init(x: lever.bounds.maxX - 1, y: lever.bounds.midY), forceTouch: true)
        deck.setInputSuspended(true)
        input.end(lever, at: .zero)
        XCTAssertEqual(pulses.events, [.detent])
    }
}

extension NativeDeckInputTests {
    func testQuestionMarkReachesThePageFromANativeKey() throws {
        try withDial { deck, _, window in
            var events = [HardwareInputEvent]()
            deck.onInput = { events.append($0.event) }
            let event = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [.shift],
                timestamp: 0, windowNumber: window.windowNumber, context: nil, characters: "?",
                charactersIgnoringModifiers: "/", isARepeat: false, keyCode: 44))
            XCTAssertTrue(deck.routeKey(event))
            guard case .key(let question) = events.last else { return XCTFail("The question mark was not sent to the page") }
            XCTAssertEqual(question.key, "?")
            XCTAssertEqual(question.code, "Slash")
            XCTAssertEqual(question.modifiers, [.shift])
            // Escape follows the same road, so the page can close the dialog it opened.
            try key(deck, 53, "\u{1b}")
            guard case .key(let escape) = events.last else { return XCTFail("Escape was not sent to the page") }
            XCTAssertEqual(escape.key, "Escape")
        }
    }

    func testPA03ClockwiseRimAndDiagonalCapUseTheSameDetent() throws {
        let clock = TEManualClock()
        try withDial(clock: clock) { deck, knob, _ in
            let input = deck.input
            let center = CGPoint(x: knob.bounds.midX, y: knob.bounds.midY)
            func rim(_ degrees: Double) -> CGPoint {
                let radians = degrees * Double.pi / 180
                return CGPoint(x: center.x + 21 * sin(radians), y: center.y - 21 * cos(radians))
            }
            input.begin(knob, at: rim(90))
            input.move(knob, to: rim(150))
            XCTAssertEqual(input.knob.shown, .xhigh)
            input.move(knob, to: rim(330))
            XCTAssertEqual(input.knob.needleAngle, 60, accuracy: 0.001)
            input.move(knob, to: rim(290))
            XCTAssertEqual(input.knob.needleAngle, 20, accuracy: 0.001)
            XCTAssertEqual(input.knob.shown, .high)
            input.end(knob, at: rim(290))
            clock.advance(116)
            deck.apply(dialFrame())
            input.begin(knob, at: center)
            input.move(knob, to: CGPoint(x: center.x + 30, y: center.y - 26))
            XCTAssertEqual(input.knob.shown, .xhigh)
            XCTAssertEqual(input.knob.needleAngle, 60, accuracy: 0.001)
        }
    }

    func testPA03EscapeInterruptsTheReleaseSnapWithoutKnobFocus() throws {
        let clock = TEManualClock()
        try withDial(clock: clock) { deck, knob, window in
            XCTAssertTrue(window.makeFirstResponder(try XCTUnwrap(deck.input.parts["key-all"])))
            var events = [HardwareInputEvent]()
            deck.onInput = { events.append($0.event) }
            let center = CGPoint(x: knob.bounds.midX, y: knob.bounds.midY)
            let end = CGPoint(x: center.x + 30, y: center.y - 16)
            deck.input.begin(knob, at: center)
            deck.input.move(knob, to: end)
            deck.input.end(knob, at: end)
            let machine = deck.input.knob
            XCTAssertEqual(machine.shown, .xhigh)
            XCTAssertTrue(machine.settlingAfterDrag)
            clock.advance(30)
            let before = machine.needleAngle
            XCTAssertGreaterThan(before, 16 * 60.0 / 26)
            XCTAssertLessThan(before, 60)
            try key(deck, 53, "\u{1b}")
            XCTAssertFalse(machine.settlingAfterDrag)
            XCTAssertEqual(machine.shown, .high)
            XCTAssertEqual(machine.needleAngle, before, accuracy: 0.001)
            XCTAssertEqual(events.last, .knobPreviewExit(.init(partId: "knob")))
            clock.advance(116)
            XCTAssertEqual(machine.needleAngle, 0, accuracy: 0.001)
        }
    }

    private func withDial(clock: TEControlClock? = nil, _ run: (NativeDeckMount, DeckPartView, NSWindow) throws -> Void) throws {
        _ = NSApplication.shared
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        if let clock { deck.input = DeckInput(deck: deck, clock: clock) }
        let window = NSWindow(contentRect: deck.surfaceBounds, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        deck.install(WKWebView(), in: try XCTUnwrap(window.contentView))
        deck.apply(dialFrame())
        let knob = try XCTUnwrap(deck.input.parts["knob"])
        XCTAssertTrue(window.makeFirstResponder(knob))
        try run(deck, knob, window)
    }

    private func key(_ deck: NativeDeckMount, _ code: UInt16, _ text: String, up: Bool = false) throws {
        let e = try XCTUnwrap(NSEvent.keyEvent(with: up ? .keyUp : .keyDown, location: .zero, modifierFlags: [],
            timestamp: 0, windowNumber: try XCTUnwrap(deck.window).windowNumber, context: nil, characters: text,
            charactersIgnoringModifiers: text, isARepeat: false, keyCode: code))
        if !deck.routeKey(e), !up { XCTFail("Unhandled key " + text) }
    }

    func testReturnDropsPreviewForVoiceOverAndNextStep() throws {
        try withDial { deck, knob, _ in
            let initial = try XCTUnwrap(knob.accessibilityValue() as? String)
            XCTAssertTrue(knob.accessibilityPerformIncrement())
            deck.apply(dialFrame(.xh))
            XCTAssertNotEqual(knob.accessibilityValue() as? String, initial)
            try key(deck, 36, "\r")
            deck.apply(dialFrame())
            XCTAssertEqual(knob.accessibilityValue() as? String, initial)
            XCTAssertFalse(deck.input.knob.previewActive)
            XCTAssertTrue(knob.accessibilityPerformIncrement())
            XCTAssertEqual(deck.input.knob.shown, .xhigh)
            deck.apply(dialFrame(.max))
            XCTAssertEqual(deck.input.knob.shown, .max)
        }
    }
}

extension NativeDeckInputTests {
    /// #4295: the knob's clock is the only one that ends a comparison. Whatever stops it ends the comparison in the page too.
    func testCoverSleepAndDisplayChangeEndAReleasedPreviewHereAndInThePage() throws {
        let exit = HardwareInputEvent.knobPreviewExit(.init(partId: "knob"))
        let ways: [(String, (NativeDeckMount, NSWindow) -> Void)] = [
            ("covered", { deck, _ in deck.setInputSuspended(true) }),
            ("sleep", { _, _ in
                NSWorkspace.shared.notificationCenter.post(name: NSWorkspace.willSleepNotification, object: nil) }),
            ("displays changed", { _, _ in
                NotificationCenter.default.post(name: NSApplication.didChangeScreenParametersNotification, object: nil) }),
            ("another display", { _, window in
                NotificationCenter.default.post(name: NSWindow.didChangeScreenNotification, object: window) }),
        ]
        for (way, leave) in ways {
            let clock = TEManualClock()
            try withDial(clock: clock) { deck, knob, window in
                var events = [HardwareInputEvent]()
                deck.onInput = { events.append($0.event) }
                XCTAssertTrue(knob.accessibilityPerformIncrement())
                deck.apply(dialFrame(.xh))
                XCTAssertTrue(knob.accessibilityPerformDecrement())
                deck.apply(dialFrame(.h))
                XCTAssertTrue(deck.input.knob.previewActive, way)
                clock.advance(1000)
                XCTAssertFalse(events.contains(exit), way)
                leave(deck, window)
                XCTAssertEqual(events.filter { $0 == exit }, [exit], way)
                XCTAssertFalse(deck.input.knob.previewActive, way)
                // The page's answer arrives while the Deck is away; the old deadline passes.
                deck.apply(dialFrame())
                clock.advance(4000)
                deck.setInputSuspended(false)
                XCTAssertFalse(deck.input.knob.previewActive, way)
                XCTAssertEqual(deck.input.knob.shown, .high, way)
                XCTAssertTrue(deck.input.knob.enabled, way)
                XCTAssertEqual(events.filter { $0 == exit }, [exit], way)

                // A preview of another tier has no clock: the page keeps it, and the knob is back on it.
                XCTAssertTrue(knob.accessibilityPerformIncrement())
                deck.apply(dialFrame(.xh))
                leave(deck, window)
                deck.setInputSuspended(false)
                XCTAssertEqual(events.filter { $0 == exit }, [exit], way)
                XCTAssertEqual(deck.input.knob.shown, .xhigh, way)
            }
        }
    }

    func testOverlayAndTierUpdatesEndOnlyTheRestingComparison() throws {
        let exit = HardwareInputEvent.knobPreviewExit(.init(partId: "knob"))
        for change in ["Alerts", "Keyboard help", "Recommendation", "Fallback"] {
            let lock: HardwareInputLock? = switch change {
            case "Alerts": .init(reason: change, allowedParts: ["key-alert"])
            case "Keyboard help": .init(reason: change)
            default: nil
            }
            func changed(_ preview: HardwareTier?, open: Bool = true) -> HardwareFrame {
                .init(context: "dial", viewRevision: 1, lamps: [], disabled: [],
                      currentTier: .h, previewTier: preview,
                      recommendedTier: change == "Recommendation" ? .m : nil,
                      fallbackTier: change == "Fallback" ? .l : nil,
                      sliderPosition: 0, a11ySummary: "Quota", inputLock: open ? lock : nil)
            }
            for resting in [true, false] {
                let clock = TEManualClock()
                try withDial(clock: clock) { deck, knob, _ in
                    var events: [HardwareInputEvent] = []
                    deck.onInput = { events.append($0.event) }
                    XCTAssertTrue(knob.accessibilityPerformIncrement())
                    deck.apply(dialFrame(.xh))
                    if resting {
                        XCTAssertTrue(knob.accessibilityPerformDecrement())
                        deck.apply(dialFrame(.h))
                    }
                    XCTAssertTrue(deck.input.knob.previewActive, change)
                    clock.advance(1000)
                    deck.apply(changed(resting ? .h : .xh))
                    XCTAssertEqual(deck.input.knob.enabled, lock == nil, change)
                    XCTAssertEqual(deck.input.knob.shown, resting ? .high : .xhigh, change)
                    XCTAssertEqual(deck.input.knob.previewActive, !resting, change)
                    if lock != nil {
                        XCTAssertFalse(knob.accessibilityPerformIncrement(), change)
                        XCTAssertFalse(knob.accessibilityPerformDecrement(), change)
                        let lamps = deck.metal.frameState.lamps
                        XCTAssertEqual(lamps["tier-lamp-h"]?.core, .orange, change)
                        XCTAssertEqual(lamps["tier-lamp-xh"]?.core, resting ? nil : .white, change)
                    }
                    XCTAssertEqual(events.filter { $0 == exit }, resting ? [exit] : [], change)

                    // The page answers the exit while still locked. A different tier stays in its frame.
                    let remaining: HardwareTier? = resting ? nil : .xh
                    deck.apply(changed(remaining))
                    clock.advance(4000)
                    XCTAssertEqual(deck.input.knob.poll(), [], change)
                    XCTAssertEqual(deck.input.knob.shown, resting ? .high : .xhigh, change)
                    let expected = deck.input.knob.params.knob.angle(of: resting ? .high : .xhigh)
                    XCTAssertEqual(deck.input.knob.needleAngle, expected, accuracy: 0.01, change)
                    deck.apply(changed(remaining, open: false))
                    if lock != nil && !resting {
                        XCTAssertFalse(deck.input.knob.reduceMotion, change)
                        XCTAssertEqual(deck.input.knob.needleAngle, expected, accuracy: 0.01, change)
                        XCTAssertNil(deck.input.knob.nextDeadlineMs, "No sweep after closing " + change)
                    }
                    XCTAssertTrue(deck.input.knob.enabled, change)
                    XCTAssertEqual(deck.input.knob.previewActive, !resting, change)
                    XCTAssertEqual(deck.input.knob.shown, resting ? .high : .xhigh, change)
                    XCTAssertEqual(events.filter { $0 == exit }, resting ? [exit] : [], change)
                }
            }
        }
    }

    /// The page leaves Quota: its frame has no preview, and the clock of the old one must not run on.
    func testAChangeOfPageEndsTheReleasedPreviewAndItsClock() throws {
        let clock = TEManualClock()
        try withDial(clock: clock) { deck, knob, _ in
            XCTAssertTrue(knob.accessibilityPerformIncrement())
            deck.apply(dialFrame(.xh))
            XCTAssertTrue(knob.accessibilityPerformDecrement())
            deck.apply(dialFrame(.h))
            XCTAssertTrue(deck.input.knob.previewActive)
            deck.apply(dialFrame())
            XCTAssertFalse(deck.input.knob.previewActive)
            clock.advance(4000)
            XCTAssertEqual(deck.input.knob.poll(), [])
            XCTAssertNil(deck.input.knob.nextDeadlineMs)
        }
    }

    func testTabDuringSpaceCancelsPendingAndActiveComparison() throws {
        try withDial { deck, knob, window in
            for active in [false, true] {
                XCTAssertTrue(window.makeFirstResponder(knob))
                deck.apply(dialFrame(.xh))
                try key(deck, 49, " ")
                XCTAssertTrue(deck.input.knob.capPressed)
                if active {
                    // The hold starts the comparison on a timer; a busy Mac may run it late.
                    let deadline = Date().addingTimeInterval(5)
                    while !deck.input.knob.comparing, Date() < deadline {
                        RunLoop.current.run(until: Date().addingTimeInterval(0.02))
                    }
                    XCTAssertTrue(deck.input.knob.comparing)
                }
                try key(deck, 48, "\t")
                XCTAssertTrue(window.firstResponder === deck.input.parts["range-lever"])
                try key(deck, 49, " ", up: true)
                RunLoop.current.run(until: Date().addingTimeInterval(0.32))
                XCTAssertFalse(deck.input.knob.comparing)
                XCTAssertFalse(deck.input.knob.capPressed)
            }
            for notice in [NSWindow.didResignKeyNotification, NSApplication.willResignActiveNotification] {
                XCTAssertTrue(window.makeFirstResponder(knob))
                deck.apply(dialFrame(.xh))
                try key(deck, 49, " ")
                NotificationCenter.default.post(name: notice, object: window)
                XCTAssertFalse(deck.input.knob.holdingSpace)
            }
        }
    }
}

extension NativeDeckInputTests {
    /// A blank More key has no legend, and a blank numbered key may have no section legend either; both still speak a
    /// name and their disabled reason, in English and Chinese. (Swift runs only in the hosted compile.)
    func testBlankMoreAndNumberedKeysKeepNameAndReason() throws {
        _ = NSApplication.shared
        for (locale, more, numbered) in [(CockpitAppearance.Locale.en, "More models", "Models 3"),
                                         (.zhCN, "更多模型", "模型 3")] {
            let deck = try NativeDeckMount(appearance: .init(theme: .night, locale: locale, profile: .full, skin: .teBlack))
            let section = numbered.hasPrefix("Models") ? "Models" : "模型"
            deck.apply(HardwareFrame(context: "blank", viewRevision: 1, lamps: [],
                disabled: [.init(partId: "key-model-more", reason: "No more"), .init(partId: "key-model-3", reason: "No more")],
                legends: [.init(partId: "key-page-models", text: section)], a11ySummary: ""))
            let moreKey = try XCTUnwrap(deck.input.parts["key-model-more"])
            XCTAssertEqual(moreKey.accessibilityLabel(), more)
            XCTAssertEqual(moreKey.accessibilityHelp(), "No more")
            XCTAssertFalse(moreKey.isAccessibilityEnabled())
            let slot = try XCTUnwrap(deck.input.parts["key-model-3"])
            XCTAssertEqual(slot.accessibilityLabel(), numbered)
            XCTAssertEqual(slot.accessibilityHelp(), "No more")
        }
    }

    /// Two populated keys and two empty positions, with the production legend layer over the native Metal shell.
    func testTwoModelEmptyKeysOffscreenEvidence() throws {
        let renderer = try TEShellRenderer()
        let output = ProcessInfo.processInfo.environment["MODELPLAN_EMPTY_KEYS_PROOF"]
        let empty: Set<String> = ["key-model-3", "key-model-more"]
        let legends: [HardwareLegend] = [
            .init(partId: "key-close", text: "Collapse", icon: "close"),
            .init(partId: "key-range-today", text: "Today"),
            .init(partId: "key-range-7d", text: "7d"),
            .init(partId: "key-range-30d", text: "30d"),
            .init(partId: "key-all", text: "All"),
            .init(partId: "key-sub-1", text: "1", dimmed: true),
            .init(partId: "key-sub-2", text: "2", dimmed: true),
            .init(partId: "key-sub-3", text: "3", dimmed: true),
            .init(partId: "key-sub-4", text: "4", dimmed: true),
            .init(partId: "key-next", icon: "next"),
            .init(partId: "key-alert", text: "Alerts", icon: "alert"),
            .init(partId: "key-page-quota", text: "Quota", icon: "quota"),
            .init(partId: "key-page-usage", text: "Usage", icon: "usage"),
            .init(partId: "key-page-where", text: "Projects", icon: "where"),
            .init(partId: "key-page-models", text: "Models", icon: "models"),
            .init(partId: "key-model-1", text: "Sol 6.2", detail: "M"),
            .init(partId: "key-model-2", text: "GLM-5.4", detail: "H", recommended: true),
        ]
        let lamps: [HardwareLamp] = [
            .init(partId: "key-all-lamp", state: .orange),
            .init(partId: "key-alert-lamp", state: .off),
            .init(partId: "key-page-quota-lamp", state: .orange),
            .init(partId: "key-model-1-lamp", state: .off),
            .init(partId: "key-model-2-lamp", state: .orange),
        ]
        let frame = HardwareFrame(context: "empty-model-proof", viewRevision: 1, lamps: lamps,
            disabled: empty.sorted().map { .init(partId: $0, reason: "No model") } +
                [.init(partId: "key-next", reason: "One page")], legends: legends,
            currentTier: .h, recommendedTier: .h, sliderPosition: 1, a11ySummary: "Two synthetic models")
        for dark in [false, true] {
            let appearance = CockpitAppearance(theme: dark ? .night : .day, locale: .en,
                                               profile: .full, skin: dark ? .teBlack : .teSilver)
            let deck = try NativeDeckMount(appearance: appearance)
            deck.apply(frame)
            XCTAssertEqual(deck.controls.legends.filter { $0.partId.hasPrefix("key-model-") }.count, 2)
            for id in empty {
                let target = try XCTUnwrap(deck.input.parts[id])
                XCTAssertFalse(target.enabled)
                deck.input.begin(target, at: CGPoint(x: target.bounds.midX, y: target.bounds.midY))
                XCTAssertNil(deck.input.pressed[id])
            }
            let animator = TEShellAnimator(clock: TEManualClock())
            animator.reduceMotion = true
            animator.setHardwareLamps(lamps, disabled: empty, blank: empty)
            let drawing = try XCTUnwrap(animator.nextFrame())
            let theme = dark ? "black" : "silver"
            let scene = try TEShellScene.bundled(theme)
            let shell = try renderer.render(scene, dpr: 2, frame: drawing, layout: deck.surface)
            let bitmap = try XCTUnwrap(NSBitmapImageRep(data: shell.pngData()))
            let cgImage = try XCTUnwrap(bitmap.cgImage)
            let origin = try XCTUnwrap(scene.uniforms["uOrigin"])
            let width = Int(deck.surface.width * 2), height = Int(deck.surface.height * 2)
            let plate = try XCTUnwrap(cgImage.cropping(to: CGRect(x: origin[0] * 2, y: origin[1] * 2,
                                                                width: Double(width), height: Double(height))))
            let space = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB))
            let ctx = try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                             bytesPerRow: 0, space: space,
                                             bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            ctx.draw(plate, in: CGRect(x: 0, y: 0, width: width, height: height))
            ctx.translateBy(x: 0, y: CGFloat(height))
            ctx.scaleBy(x: 2, y: -2)
            NSGraphicsContext.saveGraphicsState()
            NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
            let rocket = try XCTUnwrap(deck.metal.subviews.compactMap { ($0 as? NSImageView)?.image }.first)
            let brand = try XCTUnwrap(deck.surface.parts.first { $0.id == "wordmark-logo" }).rect
            rocket.draw(in: CGRect(x: brand.x, y: brand.y, width: brand.w, height: brand.h),
                        from: .zero, operation: .sourceOver, fraction: 1, respectFlipped: true, hints: nil)
            deck.controls.draw(deck.surfaceBounds)
            NSGraphicsContext.restoreGraphicsState()
            let image = try XCTUnwrap(ctx.makeImage())
            XCTAssertEqual(image.width, 1160)
            XCTAssertEqual(image.height, 1056)
            if let output {
                let file = URL(fileURLWithPath: output, isDirectory: true).appendingPathComponent("two-models-\(theme)@2x.png")
                let data = try XCTUnwrap(NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]))
                try data.write(to: file)
            }
        }
    }
}

extension NativeDeckInputTests {
    func testTourOverlayFollowsAllFramesAndKeepsModelFaces() throws {
        _ = NSApplication.shared
        let ids = ["key-model-1", "key-model-2", "key-model-3", "key-model-more"]
        let legends: [HardwareLegend] = ids.map { .init(partId: $0, text: $0, detail: "H") }
        let lamps: [HardwareLamp] = ids.map { .init(partId: $0 + "-lamp", state: .off) }

        for theme in [CockpitAppearance.Theme.day, .night] {
            let deck = try NativeDeckMount(appearance: .init(theme: theme, locale: .en, profile: .full,
                                                              skin: theme == .night ? .teBlack : .teSilver))
            deck.place(in: CGRect(x: 0, y: 0, width: 464, height: 422.4), scale: 0.8)
            let overlay = deck.tourOverlay
            XCTAssertTrue(deck.subviews.last === overlay)
            XCTAssertEqual(overlay.frame, deck.bounds)
            XCTAssertEqual(overlay.bounds, deck.surfaceBounds)
            XCTAssertNil(overlay.hitTest(CGPoint(x: 200, y: 200)))

            func apply(_ tour: HardwareTour?, empty: Bool = false) {
                let disabled: [HardwareDisabledPart] = empty ? [.init(partId: ids[3], reason: "No more models")] : []
                deck.apply(.init(context: "tour", viewRevision: 1, lamps: empty ? Array(lamps.dropLast()) : lamps,
                                 disabled: disabled, legends: empty ? Array(legends.dropLast()) : legends,
                                 a11ySummary: "", tour: tour))
            }
            apply(nil)
            XCTAssertTrue(deck.allowsKnobHint)
            for id in ids { XCTAssertTrue(try XCTUnwrap(deck.input.parts[id]).enabled) }

            let pageKey = try XCTUnwrap(deck.input.parts["key-page-usage"])
            for step in 1...5 {
                // Use synthetic highlights that move through the LCD. The browser case pins the real page geometry.
                let rect = HardwareTourRect(x: 90 + step, y: 110 + step, width: 100, height: 50)
                let lockedParts = step == 2 ? ids : ids + [pageKey.id]
                let tour = HardwareTour(step: step, rect: rect, lockReason: "Locked during the tour", lockedParts: lockedParts)
                apply(tour)
                XCTAssertFalse(deck.allowsKnobHint)
                XCTAssertEqual(overlay.tour, tour)
                XCTAssertEqual(overlay.highlight, CGRect(x: rect.x, y: rect.y, width: rect.width, height: rect.height))
                XCTAssertEqual(pageKey.enabled, step == 2)
                XCTAssertTrue(deck.blankModelKeys.isEmpty)
                XCTAssertTrue(deck.controls.disabled.isEmpty)
                XCTAssertEqual(deck.controls.legends, legends)
                for id in ids {
                    let key = try XCTUnwrap(deck.input.parts[id])
                    XCTAssertFalse(key.enabled)
                    XCTAssertEqual(key.accessibilityHelp(), tour.lockReason)
                }
                let rgba = try tourPixels(overlay)
                XCTAssertLessThanOrEqual(abs(rgba(4, 200)[3] - 71), 1)
                XCTAssertEqual(rgba(250, 250)[3], 0)
                XCTAssertEqual(rgba(110, rect.y + 4)[3], 0, "Overlap keeps the LCD clear")
                XCTAssertEqual(rgba(100, rect.y + 4)[3], 0, "Highlight keeps the hull clear")
                XCTAssertEqual(rgba(150, rect.y), [223, 96, 76, 255], "Frame crosses the LCD")
            }

            let intro = HardwareTour(step: 1, rect: .init(x: 14, y: 46, width: 88, height: 370),
                                     lockReason: "Locked during the tour", lockedParts: ids)
            apply(intro, empty: true)
            XCTAssertEqual(deck.blankModelKeys, Set([ids[3]]))
            deck.setInputSuspended(true)
            XCTAssertTrue(overlay.isHidden)
            deck.clear()
            deck.setInputSuspended(false)
            apply(nil)
            XCTAssertNil(overlay.tour)
            XCTAssertEqual(try tourPixels(overlay)(4, 200)[3], 0)
            for id in ids { XCTAssertTrue(try XCTUnwrap(deck.input.parts[id]).enabled) }
        }
    }

    private func tourPixels(_ overlay: DeckTourOverlay) throws -> (Int, Int) -> [Int] {
        let width = Int(overlay.bounds.width), height = Int(overlay.bounds.height)
        let space = try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB))
        let order = CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
        let ctx = try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                         bytesPerRow: width * 4, space: space, bitmapInfo: order))
        ctx.translateBy(x: 0, y: CGFloat(height))
        ctx.scaleBy(x: 1, y: -1)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
        overlay.draw(overlay.bounds)
        NSGraphicsContext.restoreGraphicsState()
        let pixels = try XCTUnwrap(ctx.data?.assumingMemoryBound(to: UInt8.self))
        let rowBytes = ctx.bytesPerRow
        let data = Array(UnsafeBufferPointer(start: pixels, count: rowBytes * height))
        return { x, y in
            let offset = y * rowBytes + x * 4
            return data[offset..<offset + 4].map(Int.init)
        }
    }
}

/// #4268: the keys whose word depends on no account and no reading carry it without a frame of the page.
extension NativeDeckInputTests {
    private static let fixedKeys: Set<String> = ["key-close", "key-all", "key-next", "key-alert",
                                                 "key-page-quota", "key-page-usage", "key-page-where", "key-page-models",
                                                 "key-range-today", "key-range-7d", "key-range-30d"]

    /// The legends of the page's own first frame. te-fixed-keys.spec.mjs holds this file to the page.
    private func firstPageLegends(_ locale: CockpitAppearance.Locale) throws -> [HardwareLegend] {
        let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
            .appendingPathComponent("../../../../tests/cockpit/deck-first-frame-legends.json").standardizedFileURL
        let recorded = try JSONDecoder().decode([String: [HardwareLegend]].self, from: Data(contentsOf: file))
        return try XCTUnwrap(recorded[locale.rawValue])
    }

    private func appearance(_ locale: CockpitAppearance.Locale, dark: Bool = false) -> CockpitAppearance {
        .init(theme: dark ? .night : .day, locale: locale, profile: .full, skin: dark ? .teBlack : .teSilver)
    }

    private func names(_ legends: [HardwareLegend]) -> [String: String] {
        Dictionary(uniqueKeysWithValues: legends.map { ($0.partId, ($0.text ?? "") + "|" + ($0.icon ?? "")) })
    }

    private func fixedNames(_ locale: CockpitAppearance.Locale) throws -> [String: String] {
        names(try firstPageLegends(locale).filter { Self.fixedKeys.contains($0.partId) })
    }

    /// The pixels the control layer draws inside each fixed key and each place of the range switch.
    private func fixedKeyPixels(_ deck: NativeDeckMount) throws -> [String: [UInt8]] {
        let scale = 2
        let width = Int(deck.surfaceBounds.width) * scale, height = Int(deck.surfaceBounds.height) * scale
        let context = try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
            bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.translateBy(x: 0, y: CGFloat(height))
        context.scaleBy(x: CGFloat(scale), y: -CGFloat(scale))
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        deck.controls.draw(deck.surfaceBounds)
        NSGraphicsContext.restoreGraphicsState()
        let pixels = try XCTUnwrap(context.data).assumingMemoryBound(to: UInt8.self)
        var keys = [String: [UInt8]]()
        func read(_ id: String, _ x: Double, _ y: Double, _ w: Double, _ h: Double) {
            let left = Int(x) * scale, right = Int(x + w) * scale
            var bytes = [UInt8]()
            for row in Int(y) * scale..<Int(y + h) * scale {
                for index in (row * width + left) * 4..<(row * width + right) * 4 { bytes.append(pixels[index]) }
            }
            keys[id] = bytes
        }
        for part in deck.surface.parts where Self.fixedKeys.contains(part.id) {
            read(part.id, part.rect.x, part.rect.y, part.rect.w, part.rect.h)
        }
        typealias Print = TEDesignParams.DeckPrint
        let slider = try XCTUnwrap(deck.surface.parts.first { $0.kind == .slider }).rect
        for (stop, id) in Self.rangeKeys.enumerated() {
            read(id, Print.rangeFirst + (Double(stop) - 0.5) * Print.rangePitch, slider.y, Print.rangePitch, slider.h)
        }
        return keys
    }

    private static let rangeKeys = ["key-range-today", "key-range-7d", "key-range-30d"]

    /// The key Next as the Metal plate under the print draws it: cap and lamp lens.
    private func nextPlate(_ deck: NativeDeckMount, _ renderer: TEShellRenderer) throws -> [UInt8] {
        let scene = deck.metal.scene
        let image = try renderer.render(scene, dpr: 2, frame: deck.metal.frameState, layout: deck.surface)
        let origin = try XCTUnwrap(scene.uniforms["uOrigin"])
        let rect = try XCTUnwrap(deck.surface.parts.first { $0.id == "key-next" }).rect
        let left = Int((origin[0] + rect.x) * 2), top = Int((origin[1] + rect.y) * 2)
        var bytes = [UInt8]()
        for y in top..<top + Int(rect.h * 2) {
            for x in left..<left + Int(rect.w * 2) {
                let pixel = image.pixel(x, y)
                bytes += [pixel.r, pixel.g, pixel.b, pixel.a]
            }
        }
        return bytes
    }

    func testFixedNamesStandBeforeTheFirstFrameAndMatchThePage() throws {
        _ = NSApplication.shared
        for locale in [CockpitAppearance.Locale.en, .zhCN] {
            let expected = try fixedNames(locale)
            XCTAssertEqual(Set(expected.keys), Self.fixedKeys)
            for dark in [false, true] {
                let deck = try NativeDeckMount(appearance: appearance(locale, dark: dark))
                XCTAssertNil(deck.lastFrame)
                // Equal as a whole: no subscription or model word stands beside the fixed names.
                XCTAssertEqual(names(deck.controls.legends), expected)
            }
        }
    }

    func testClearLeavesOnlyTheFixedNamesInEveryOrder() throws {
        _ = NSApplication.shared
        for locale in [CockpitAppearance.Locale.en, .zhCN] {
            let expected = try fixedNames(locale)
            let deck = try NativeDeckMount(appearance: appearance(locale))
            func apply(_ context: String, legends: [HardwareLegend]?) {
                deck.apply(.init(context: context, viewRevision: 1, lamps: [.init(partId: "key-sub-1-lamp", state: .orange)],
                                 disabled: [], legends: legends, currentTier: .h, recommendedTier: .m, sliderPosition: 2,
                                 a11ySummary: "Account"))
            }
            var account = try firstPageLegends(locale).filter { !$0.partId.hasPrefix("key-sub-") }
            account += [
                .init(partId: "key-sub-1", text: "1", icon: "openai"), .init(partId: "key-sub-2", text: "2", detail: "Ac"),
                .init(partId: "key-model-1", text: "Synthetic Model", detail: "H", recommended: true),
                .init(partId: "key-model-more", text: "More", detail: "+2")]
            // A clear before any frame, after one, and twice.
            deck.clear()
            XCTAssertEqual(names(deck.controls.legends), expected)
            apply("first", legends: account)
            XCTAssertEqual(deck.controls.legends, account)
            deck.clear()
            deck.clear()
            XCTAssertNil(deck.lastFrame)
            XCTAssertEqual(names(deck.controls.legends), expected)
            // A view without a print of its own never shows the print of the view before it.
            apply("second", legends: account)
            apply("third", legends: nil)
            XCTAssertEqual(names(deck.controls.legends), expected)
            // A page that prints nothing is obeyed.
            apply("third", legends: [])
            XCTAssertTrue(deck.controls.legends.isEmpty)
        }
    }

    func testLanguageAndFinishFollowThePresentationBeforeTheFirstFrame() throws {
        _ = NSApplication.shared
        let deck = try NativeDeckMount(appearance: appearance(.en))
        let silver = try fixedKeyPixels(deck)
        deck.update(appearance(.zhCN))
        XCTAssertEqual(names(deck.controls.legends), try fixedNames(.zhCN))
        deck.update(appearance(.en, dark: true))
        XCTAssertEqual(names(deck.controls.legends), try fixedNames(.en))
        let black = try fixedKeyPixels(deck)
        let opened = try NativeDeckMount(appearance: appearance(.en, dark: true))
        XCTAssertTrue(try fixedKeyPixels(opened) == black)
        // The word on the thumb may have one ink for both finishes.
        for id in Self.fixedKeys where id != "key-range-7d" { XCTAssertTrue(silver[id] != black[id], id) }
        // The same after a clear, when the language changes while the page is away.
        deck.apply(.init(context: "first", viewRevision: 1, lamps: [], disabled: [],
                         legends: try firstPageLegends(.en), a11ySummary: ""))
        deck.clear()
        deck.update(appearance(.zhCN, dark: true))
        XCTAssertEqual(names(deck.controls.legends), try fixedNames(.zhCN))
        XCTAssertTrue(deck.input.parts.values.allSatisfy { !$0.enabled && !$0.isAccessibilityEnabled() })
    }

    func testTheFirstFrameTakesTheFixedKeysOverWithoutMovingThem() throws {
        _ = NSApplication.shared
        for locale in [CockpitAppearance.Locale.en, .zhCN] {
            for dark in [false, true] {
                let deck = try NativeDeckMount(appearance: appearance(locale, dark: dark))
                let before = try fixedKeyPixels(deck)
                XCTAssertEqual(Set(before.keys), Self.fixedKeys)
                for (id, pixels) in before { XCTAssertTrue(pixels.contains { $0 != 0 }, "\(id) is blank") }
                // With one page of subscriptions the page's first frame has Next disabled: neither place nor ink changes.
                let legends = try firstPageLegends(locale)
                deck.apply(.init(context: "first", viewRevision: 1, lamps: [],
                                 disabled: [.init(partId: "key-next", reason: "One page")], legends: legends,
                                 sliderPosition: 1, a11ySummary: ""))
                let after = try fixedKeyPixels(deck)
                for id in Self.fixedKeys { XCTAssertTrue(before[id] == after[id], "\(id) \(locale) dark=\(dark)") }
                // A second page turns on Next alone, and a clear turns it off again.
                deck.apply(.init(context: "first", viewRevision: 1, lamps: [], disabled: [], legends: legends,
                                 sliderPosition: 1, a11ySummary: ""))
                let ready = try fixedKeyPixels(deck)
                for id in Self.fixedKeys { XCTAssertEqual(before[id] == ready[id], id != "key-next", "\(id) \(locale) dark=\(dark)") }
                deck.clear()
                XCTAssertTrue(try fixedKeyPixels(deck) == before)
            }
        }
    }

    func testTheRangeWordsStandWithoutASelectionBeforeTheFirstFrame() throws {
        _ = NSApplication.shared
        typealias Print = TEDesignParams.DeckPrint
        for locale in [CockpitAppearance.Locale.en, .zhCN] {
            for dark in [false, true] {
                let deck = try NativeDeckMount(appearance: appearance(locale, dark: dark))
                XCTAssertNil(deck.controls.range)
                // The drawn plate has its thumb under the word that gets the ink for it.
                let thumb = try XCTUnwrap(deck.metal.scene.uniforms["uThumb"])
                XCTAssertEqual(thumb[0] + thumb[2] / 2,
                               Print.rangeFirst + Double(TEControlLayer.restingRange) * Print.rangePitch)
                let before = try fixedKeyPixels(deck)
                for (stop, chosen) in Self.rangeKeys.enumerated() {
                    deck.apply(.init(context: "first", viewRevision: 1, lamps: [],
                                     disabled: [.init(partId: "key-next", reason: "One page")],
                                     legends: try firstPageLegends(locale), sliderPosition: stop, a11ySummary: ""))
                    XCTAssertEqual(deck.controls.range, stop)
                    let after = try fixedKeyPixels(deck)
                    // Only the word the thumb leaves and the word it reaches change their ink.
                    let changed: Set<String> = stop == TEControlLayer.restingRange ? []
                        : [chosen, Self.rangeKeys[TEControlLayer.restingRange]]
                    for id in Self.rangeKeys {
                        XCTAssertEqual(before[id] != after[id], changed.contains(id), "\(id) at \(stop) \(locale) dark=\(dark)")
                    }
                    deck.clear()
                    XCTAssertNil(deck.controls.range)
                    XCTAssertTrue(try fixedKeyPixels(deck) == before)
                }
            }
        }
    }

    func testThePlateOfNextIsTheSameBeforeAndAfterTheFirstFrame() throws {
        _ = NSApplication.shared
        let renderer = try TEShellRenderer()
        for dark in [false, true] {
            let deck = try NativeDeckMount(appearance: appearance(.en, dark: dark))
            let before = try nextPlate(deck, renderer)
            func apply(disabled: [HardwareDisabledPart]) throws {
                deck.apply(.init(context: "first", viewRevision: 1, lamps: [.init(partId: "key-next-lamp", state: .off)],
                                 disabled: disabled, legends: try firstPageLegends(.en), sliderPosition: 1, a11ySummary: ""))
            }
            try apply(disabled: [.init(partId: "key-next", reason: "One page")])
            XCTAssertTrue(try nextPlate(deck, renderer) == before, "dark=\(dark)")
            // A second page lights the lens up to its full strength, and a clear dims it again.
            try apply(disabled: [])
            XCTAssertFalse(try nextPlate(deck, renderer) == before, "dark=\(dark)")
            deck.clear()
            XCTAssertTrue(try nextPlate(deck, renderer) == before, "dark=\(dark)")
        }
    }
}
