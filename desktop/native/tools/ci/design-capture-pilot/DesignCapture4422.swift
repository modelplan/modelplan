// SPDX-License-Identifier: MIT
// #4422 The Deck tour and its Chinese Next button in a key window.
import AppKit
@testable import ModelPlanTEShell
import WebKit
import XCTest
@testable import ModelPlanAppIntegration
@testable import ModelPlanCockpitWeb

/// Like the widget strip capture, supply key status to the view even when the test process is in the background.
@MainActor
private final class TourCaptureWindow: NSWindow {
    override var isKeyWindow: Bool { true }
}

/// Read the live nodes on failure. The tour can replace its buttons while the window is changing.
private let tourCaptureState = """
(() => {
    const deck = document.querySelector('.te-deck');
    const guide = document.querySelector('.te-tour');
    const describe = node => {
        if (!node) return null;
        const style = getComputedStyle(node), box = node.getBoundingClientRect();
        return {
            tag: node.tagName, role: node.dataset.role, action: node.dataset.tour, connected: node.isConnected,
            disabled: node.matches(':disabled'), hidden: !!node.closest('[hidden]'), inert: !!node.closest('[inert]'),
            display: style.display, visibility: style.visibility, opacity: style.opacity,
            rect: [box.x, box.y, box.width, box.height], focused: node === document.activeElement,
            matchesFocus: node.matches(':focus'), outline: style.outlineStyle, width: style.outlineWidth
        };
    };
    const next = guide?.querySelector('[data-tour=next]');
    return JSON.stringify({
        ready: document.readyState, visibility: document.visibilityState, pageFocused: document.hasFocus(),
        language: document.documentElement.lang, finish: deck?.dataset.finish, active: deck?.dataset.active,
        keyboard: deck?.hasAttribute('data-kbd-nav'), step: guide?.dataset.step, fonts: document.fonts.status,
        animations: document.getAnimations().map(a => [a.effect?.target?.className, a.playState, a.currentTime]),
        focus: describe(document.activeElement), heading: describe(guide?.querySelector('h2')),
        beforeTab: describe(window.tourBeforeTab),
        tape: describe(deck?.querySelector('[data-role=quota-tape]')),
        back: describe(guide?.querySelector('[data-tour=back]')), next: describe(next), label: next?.textContent,
        matchesRule: next?.matches('#cockpit.te-deck[data-kbd-nav] .te-tour-controls button:focus'),
        focusInk: next && getComputedStyle(next).getPropertyValue('--te-focus-light'),
        events: window.tourCaptureEvents
    });
})()
"""

extension G1SettingsJourneys {
    private func reportTourFailure(_ stage: String, _ error: Error, _ web: WKWebView, _ window: NSWindow,
                                   _ deck: CockpitWindowController, _ rendered: Bool, _ suffix: String) async {
        let host = web.window
        let responder = host?.firstResponder as? NSView
        let native = host?.contentView?.subviews.compactMap { $0 as? NativeDeckMount }.first
        let state = (try? await web.evaluateJavaScript(tourCaptureState)) as? String
        XCTFail("""
            Tour \(suffix) at \(stage): \(error)
            app active \(NSApp.isActive), original visible \(window.isVisible), original key \(window.isKeyWindow),
            host \(String(describing: host?.windowNumber)), key \(host?.isKeyWindow == true), visible \(host?.isVisible == true),
            on screen \(host?.occlusionState.contains(.visible) == true), alpha \(host?.alphaValue ?? 0),
            responder \(String(describing: host?.firstResponder)), on glass \(responder?.isDescendant(of: web) == true),
            WebKit hidden \(web.isHiddenOrHasHiddenAncestor), loading \(web.isLoading), rendered \(rendered),
            engine busy \(deck.engineBusy), native step \(String(describing: native?.lastFrame?.tour?.step)),
            DOM \(state ?? "unavailable")
            """)
    }

    func testHostedDesignCapture4422TourStep4() async throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let saved = app.appearance
        defer { app.appearance = saved }
        var firstFailure: Error?
        for (finish, dark) in [("silver", false), ("black", true)] {
            app.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            for locale in ["en-US", "zh-CN"] {
                let suffix = "\(finish)-\(locale)"
                do {
                    _ = try await edgeDeck(capture, area: "deck", suffix: suffix, locale: locale, dark: dark,
                                           tour: true, onFailure: { stage, error, web, window, deck, rendered in
                        await self.reportTourFailure(stage, error, web, window, deck, rendered, suffix)
                    }) { page in
                        let web = page.web, mount = page.mount, window = page.window, waitDOM = page.waitDOM
                        var images: [[String: Any]] = []
                        func tourPicture(_ name: String, in host: NSWindow? = nil) async throws {
                            do {
                                // A paused finite animation must fail with its state rather than leave a promise pending.
                                try await waitDOM("""
                                    document.fonts.status === 'loaded' && document.getAnimations().every(a =>
                                        !Number.isFinite(a.effect?.getComputedTiming().endTime) || a.playState === 'finished' || a.playState === 'idle')
                                    """)
                                images.append(try await page.windowImage(name, host))
                            } catch {
                                // Includes native lamp settling, WindowServer visibility and ScreenCaptureKit.
                                await page.reportFailure(name, error)
                                throw error
                            }
                        }
                        // As in the Models scenes, send trusted keys to the WebKit view on the glass.
                        func glassKey(_ code: UInt16, _ characters: String) throws {
                            let host = try XCTUnwrap(web.window)
                            for type in [NSEvent.EventType.keyDown, .keyUp] {
                                let event = try XCTUnwrap(NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [],
                                    timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: host.windowNumber, context: nil,
                                    characters: characters, charactersIgnoringModifiers: characters,
                                    isARepeat: false, keyCode: code))
                                if type == .keyDown { web.keyDown(with: event) } else { web.keyUp(with: event) }
                            }
                        }

                        let guide = "document.querySelector('.te-tour')"
                        XCTAssertTrue(window.makeFirstResponder(web))
                        try await waitDOM("\(guide)?.dataset.step === '1'")
                        _ = try await web.evaluateJavaScript("""
                            (() => {
                                const events = window.tourCaptureEvents = [];
                                const record = reason => {
                                    const el = document.activeElement;
                                    events.push([reason, document.querySelector('.te-tour')?.dataset.step,
                                        el?.dataset.tour ?? el?.dataset.role ?? el?.tagName, document.hasFocus()]);
                                    if (events.length > 24) events.shift();
                                };
                                for (const type of ['focus', 'blur', 'focusin', 'focusout', 'visibilitychange']) {
                                    window.addEventListener(type, () => record(type), true);
                                }
                                const screen = document.querySelector('.te-screen');
                                new MutationObserver(changes => {
                                    if (changes.some(c => c.target.matches('.te-screen, .te-tour'))) record('tour replaced');
                                }).observe(screen, { childList: true, subtree: true });
                                record('step 1');
                            })()
                            """)
                        /// From a tour that stands at step 1.
                        func walkToStep4() async throws {
                            for step in 2...4 {
                                try glassKey(124, "\u{F703}")
                                try await waitDOM("\(guide)?.dataset.step === '\(step)'")
                            }
                            try await page.waitForDeck("native Deck tour step 4", 5) { mount.lastFrame?.tour?.step == 4 }
                        }
                        try await walkToStep4()
                        let language = locale == "en-US" ? "en" : "zh-CN"
                        try await waitDOM("document.documentElement.lang === '\(language)'")
                        // The native tour shade deliberately dims the hull, including its lamps.
                        try await tourPicture("tour-step4-2x")

                        if locale == "zh-CN" {
                            // The bridge's key flag alone cannot make WebKit match :focus. Keep the original Deck
                            // visible to the bridge and host its intact view hierarchy in a key window for this picture.
                            let content = try XCTUnwrap(window.contentView)
                            let keyWindow = TourCaptureWindow(contentRect: window.frame, styleMask: .borderless,
                                                              backing: .buffered, defer: false)
                            keyWindow.isReleasedWhenClosed = false
                            keyWindow.appearance = window.appearance
                            keyWindow.isOpaque = false
                            keyWindow.backgroundColor = .clear
                            keyWindow.hasShadow = false
                            keyWindow.level = window.level
                            window.makeFirstResponder(nil)
                            window.contentView = nil
                            defer {
                                keyWindow.makeFirstResponder(nil)
                                keyWindow.contentView = nil
                                window.contentView = content
                                keyWindow.close()
                            }
                            // Outside a window the page is hidden, and a hidden Deck closes its tour. See that close
                            // before the move, so that it cannot arrive late and take a step or the focus back.
                            try await waitDOM("document.visibilityState === 'hidden' && !\(guide)")
                            keyWindow.contentView = content
                            keyWindow.orderFrontRegardless()
                            XCTAssertTrue(keyWindow.makeFirstResponder(web))
                            XCTAssertTrue(web.window === keyWindow)
                            try await page.waitForDeck("tour glass in the key window", 20) {
                                keyWindow.occlusionState.contains(.visible) && !web.isHiddenOrHasHiddenAncestor &&
                                    (keyWindow.firstResponder as? NSView)?.isDescendant(of: web) == true
                            }
                            // Shown again, the tour opens at its first step. Walk it to the fourth in this window.
                            try await waitDOM("""
                                document.visibilityState === 'visible' && document.hasFocus() &&
                                document.querySelector('.te-deck')?.dataset.active === 'true' && \(guide)?.dataset.step === '1'
                                """)
                            try await page.waitForDeck("native Deck tour reopened", 5) { mount.lastFrame?.tour?.step == 1 }
                            try await walkToStep4()
                            try await waitDOM("""
                                document.hasFocus() && document.querySelector('.te-deck')?.dataset.active === 'true' &&
                                \(guide)?.dataset.step === '4' && \(guide).querySelector('[data-tour=next]')?.getClientRects().length > 0
                                """)
                            let next = "document.querySelector('.te-tour [data-tour=next]')"
                            // Follow the tour's own Tab order from the live focus. The tape can have extra stops.
                            // Wait for each move before sending another key, within one deadline for the whole walk.
                            let send = try XCTUnwrap(mount.onInput)
                            var tabs = 0
                            try await page.waitForDeck("tour Tab order to Chinese Next", 20) {
                                guard let frame = mount.lastFrame, frame.tour?.step == 4 else { return false }
                                let action = (try? await web.evaluateJavaScript("""
                                    (() => {
                                        const deck = document.querySelector('.te-deck');
                                        const active = document.activeElement;
                                        if (!document.hasFocus() || deck?.dataset.active !== 'true' || \(guide)?.dataset.step !== '4') return 'wait';
                                        if (active && active === \(next) && deck.hasAttribute('data-kbd-nav')) return 'next';
                                        if (active === window.tourBeforeTab) return 'wait';
                                        window.tourBeforeTab = active;
                                        window.tourCaptureEvents.push(['hardware Tab', active?.dataset.tour ?? active?.dataset.role ?? active?.tagName]);
                                        return 'tab';
                                    })()
                                    """)) as? String
                                if action == "next" { return true }
                                if action == "tab", tabs < 20 {
                                    tabs += 1
                                    send(.init(context: frame.context, viewRevision: frame.viewRevision,
                                               event: .key(.init(key: "Tab", code: "Tab", modifiers: [], isRepeat: false))))
                                }
                                return false
                            }
                            try await waitDOM("""
                                document.activeElement === \(next) &&
                                document.querySelector('.te-deck').hasAttribute('data-kbd-nav') &&
                                \(next).textContent.includes('下一步') &&
                                getComputedStyle(\(next)).outlineStyle === 'solid' &&
                                parseFloat(getComputedStyle(\(next)).outlineWidth) > 0
                                """)
                            try await tourPicture("tour-step4-next-focus-2x", in: keyWindow)
                        }
                        return images
                    }
                } catch {
                    // Keep the other finish's evidence, then propagate the first failure.
                    if Task.isCancelled { throw error }
                    XCTFail("Tour step 4 \(suffix): \(error)")
                    if firstFailure == nil { firstFailure = error }
                }
            }
        }
        if let firstFailure { throw firstFailure }
    }
}
