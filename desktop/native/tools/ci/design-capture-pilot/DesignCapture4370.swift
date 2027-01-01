// SPDX-License-Identifier: MIT
// #4370: the same synthetic engine readings on both Deck pages and the native hover card, in the Deck list the balance
// after it expired, and of a wallet with a starting balance the hover card, widget tile, tucked strip and menu-bar item.
import AppKit
import ModelPlanSettings
import ScreenCaptureKit
import XCTest

extension G1SettingsJourneys {
    func testHostedDesignCapture4370() async throws {
        let wallets = try SurfaceFiguresTests.walletSnapshots()
        let cards = SurfaceFiguresTests(selector: NSSelectorFromString("testTheNativeSurfacesPrintTheFiguresOfEveryCase"))
        let states = try wallets.states + SurfaceFiguresTests.expiredWalletSnapshots()
        try await edgeCaptures("wallet") { capture, suffix, locale, dark in
            let theme: SettingsTheme = dark ? .night : .day
            let language: SettingsLanguage = locale == "en-US" ? .english : .chinese
            let save: @MainActor (String, NSView) throws -> Void = { name, view in
                let file = capture.output.appendingPathComponent("card-\(name)-\(suffix).png")
                try DesignCapture3051.writePNG(DesignCapture3051.cardImage(view), to: file)
            }
            try await cards.drawWalletCards(theme: theme, language: language, save: save)
            try await cards.drawBaselineWalletCard(theme: theme, language: language, save: save)
            try await cards.drawBaselineWalletCard(theme: theme, language: language,
                                                   baseline: SurfaceFiguresTests.lowStartingBalance,
                                                   name: "wallet-cny-baseline-low", save: save)
            func file(_ name: String) -> URL { capture.output.appendingPathComponent(name) }
            for (name, baseline) in [("wallet-cny-baseline", SurfaceFiguresTests.startingBalance),
                                     ("wallet-cny-baseline-low", SurfaceFiguresTests.lowStartingBalance)] {
                try await cards.drawBaselineWalletTile(theme: theme, language: language, baseline: baseline) { view in
                    try DesignCapture3051.writePNG(self.walletImage(view), to: file("widget-\(name)-\(suffix).png"))
                }
            }
            try await cards.drawBaselineWalletStrip(theme: theme, language: language) { view in
                try DesignCapture3051.writePNG(self.walletImage(view),
                                               to: file("widget-wallet-cny-baseline-low-strip-\(suffix).png"))
            }
            var images: [[String: Any]] = []
            for state in states {
                images += try await edgeDeck(capture, area: state.area, suffix: suffix, locale: locale, dark: dark,
                                             given: state.rows, fixedNow: wallets.now) { page in
                    try await self.walletPictures(state.area, page: page)
                }
            }
            return images
        }
        try await walletStatusItemPictures(cards)
    }

    /// The menu bar has no finish: once for each language, on the light bar. These come after the other pictures, which
    /// need no place in the menu bar.
    private func walletStatusItemPictures(_ cards: SurfaceFiguresTests) async throws {
        let output = try XCTUnwrap(try HostedDesignCapture()).output
        func file(_ name: String) -> URL { output.appendingPathComponent(name) }
        let application = NSApplication.shared
        let saved = application.appearance
        defer { application.appearance = saved }
        application.appearance = NSAppearance(named: .aqua)
        // #3053, as U6StatusItemFrameTests does: finish launching, then deliver the queued events (walletDeliverEvents).
        application.finishLaunching()
        for (locale, language) in [("en-US", SettingsLanguage.english), ("zh-CN", SettingsLanguage.chinese)] {
            try await cards.withBaselineWalletStatusItem(language: language, basis: .remaining) { button in
                try DesignCapture3051.writePNG(self.walletMenuBarImage(button),
                                               to: file("menubar-wallet-cny-baseline-\(locale).png"))
                let tooltip = try await self.walletTooltipImage(button)
                try DesignCapture3051.writePNG(tooltip, to: file("menubar-wallet-cny-baseline-tooltip-\(locale).png"))
            }
            try await cards.withBaselineWalletStatusItem(language: language, basis: .used) { button in
                let tooltip = try await self.walletTooltipImage(button)
                try DesignCapture3051.writePNG(tooltip, to: file("menubar-wallet-cny-baseline-used-tooltip-\(locale).png"))
            }
        }
    }

    /// xctest does not run the application's event loop. The menu bar's placement of a status item's window and the
    /// pointer's entry that opens a tooltip both arrive as AppKit events, so deliver those that are queued.
    private func walletDeliverEvents() {
        let application = NSApplication.shared
        while let event = application.nextEvent(matching: .any, until: .distantPast, inMode: .default, dequeue: true) {
            application.sendEvent(event)
        }
    }

    private func walletMovePointer(to point: CGPoint) throws {
        try XCTUnwrap(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point,
                              mouseButton: .left)).post(tap: .cgSessionEventTap)
    }

    /// A 2x sRGB context of this many points.
    private func walletContext(_ size: CGSize) throws -> CGContext {
        XCTAssertGreaterThan(size.width, 1, "The view was not laid out")
        XCTAssertGreaterThan(size.height, 1, "The view was not laid out")
        return try XCTUnwrap(CGContext(data: nil, width: Int(size.width * 2), height: Int(size.height * 2),
            bitsPerComponent: 8, bytesPerRow: 0, space: try XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
    }

    /// The widget's or the strip's own drawing, as the widget captures take it.
    private func walletImage(_ view: NSView) throws -> CGImage {
        let context = try walletContext(view.bounds.size)
        context.translateBy(x: 0, y: view.bounds.height * 2)
        context.scaleBy(x: 2, y: -2)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        view.draw(view.bounds)
        return try XCTUnwrap(context.makeImage())
    }

    /// The status button's own drawing of its icon and title, on the flat light menu-bar colour of the 2417 pictures.
    private func walletMenuBarImage(_ button: NSStatusBarButton) throws -> CGImage {
        button.appearance = NSAppearance(named: .aqua)
        button.layoutSubtreeIfNeeded()
        let size = button.bounds.size
        let drawn = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * 2),
            pixelsHigh: Int(size.height * 2), bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
            colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        drawn.size = size
        button.cacheDisplay(in: button.bounds, to: drawn)
        let context = try walletContext(CGSize(width: size.width + 16, height: size.height))
        context.setFillColor(NSColor(white: 0.93, alpha: 1).cgColor)
        context.fill(CGRect(x: 0, y: 0, width: context.width, height: context.height))
        context.draw(try XCTUnwrap(drawn.cgImage), in: CGRect(x: 16, y: 0, width: size.width * 2, height: size.height * 2))
        return try XCTUnwrap(context.makeImage())
    }

    /// AppKit owns the tooltip: hover the item once the menu bar has placed it, and capture the tooltip's window alone.
    private func walletTooltipImage(_ button: NSStatusBarButton) async throws -> CGImage {
        NSApplication.shared.activate(ignoringOtherApps: true)
        let window = try XCTUnwrap(button.window)
        let screen = try XCTUnwrap(NSScreen.screens.first)
        // Until placed, the window stays below the display. Hover only where it has stayed in the menu bar for a while.
        var frame = CGRect.null
        var since = ContinuousClock.now
        do {
            try await g1Wait("the status item placed in the menu bar") {
                self.walletDeliverEvents()
                let now = window.convertToScreen(button.convert(button.bounds, to: nil))
                if now != frame { frame = now; since = .now }
                let inBar = screen.frame.contains(CGPoint(x: now.midX, y: now.midY)) &&
                    now.midY >= screen.frame.maxY - NSStatusBar.system.thickness
                return window.isVisible && inBar && ContinuousClock.now - since >= .milliseconds(500)
            }
        } catch {
            XCTFail("Status item window \(window.frame), visible \(window.isVisible), screens \(NSScreen.screens.map(\.frame))")
            throw error
        }
        let point = CGPoint(x: frame.midX, y: screen.frame.maxY - frame.midY)
        let previous = try XCTUnwrap(CGEvent(source: nil)).location
        // A moved event, not only a warp, so the next hover starts with this item's tooltip closed.
        defer { try? walletMovePointer(to: previous) }
        let before = try await SCShareableContent.current
        let existing = Set(before.windows.filter(\.isOnScreen).map(\.windowID))
        try walletMovePointer(to: point)
        let deadline = ContinuousClock.now + .seconds(10)
        while ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(100))
            walletDeliverEvents()
            let content = try await SCShareableContent.current
            guard let tip = content.windows.first(where: {
                $0.owningApplication?.processID == ProcessInfo.processInfo.processIdentifier &&
                $0.isOnScreen && !existing.contains($0.windowID) &&
                $0.frame.insetBy(dx: -32, dy: -48).contains(point) && $0.frame.width > button.bounds.width
            }) else { continue }
            let filter = SCContentFilter(desktopIndependentWindow: tip)
            let config = SCStreamConfiguration()
            config.width = Int(filter.contentRect.width * CGFloat(filter.pointPixelScale))
            config.height = Int(filter.contentRect.height * CGFloat(filter.pointPixelScale))
            config.showsCursor = false
            config.ignoreShadowsSingleWindow = true
            return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
        }
        return try XCTUnwrap(nil as CGImage?, "The status item's tooltip did not appear")
    }

    private func walletPictures(_ area: String, page: EdgeDeckPage) async throws -> [[String: Any]] {
        let waitDOM = page.waitDOM, image = page.image
        switch area {
        case "wallet-usd", "wallet-cny":
            let amount = area == "wallet-usd" ? "$12.34" : "¥1234.50"
            try await waitDOM("document.querySelector('.te-quota-home-row .te-payg-value b')?.textContent === '\(amount)'")
            let list = try await image("deck-\(area)-list")
            try await page.press("key-sub-1")
            try await waitDOM("document.querySelector('[data-role=quota-home-balance] .te-payg-value b')?.textContent === '\(amount)'")
            return [list, try await image("deck-\(area)-opened")]
        case "wallet-expired", "wallet-expired-signin":
            // The wallet cell holds the empty mark, or "?" when the user must act, and never the raw $12.34.
            let mark = area == "wallet-expired" ? ".te-missing" : "[data-role=never-read]"
            try await waitDOM("!!document.querySelector('.te-quota-home-row .te-home-quota-cell > \(mark)')"
                + " && !document.querySelector('.te-quota-home-row').textContent.includes('12.34')")
            return [try await image("deck-\(area)-list")]
        default:
            XCTFail("Unknown wallet state: \(area)")
            return []
        }
    }
}
