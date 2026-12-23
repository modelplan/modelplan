// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanShellInterface
import WebKit
import XCTest
@testable import ModelPlanAppIntegration

/// The accessibility tree of a hosted Deck window, read from its content view down rather than view by view.
@MainActor final class NativeDeckAccessibilityTreeTests: XCTestCase {
    private struct Control: Equatable {
        let id: String
        let role: NSAccessibility.Role?
        let label: String
    }

    /// Every native control of the frame below, in the layout's order. Disabled and blank keys stay listed.
    private static let expected: [Control] = [
        .init(id: "key-close", role: .button, label: "Collapse"),
        .init(id: "key-all", role: .button, label: "All"),
        .init(id: "key-sub-1", role: .button, label: "1 mark-a"),
        .init(id: "key-sub-2", role: .button, label: "2 B"),
        .init(id: "key-sub-3", role: .button, label: "3"),
        .init(id: "key-sub-4", role: .button, label: "4"),
        .init(id: "key-next", role: .button, label: "Next"),
        .init(id: "key-alert", role: .button, label: "Alerts"),
        .init(id: "key-page-quota", role: .button, label: "Quota"),
        .init(id: "key-page-usage", role: .button, label: "Usage"),
        .init(id: "key-page-where", role: .button, label: "Projects"),
        .init(id: "key-page-models", role: .button, label: "Models"),
        .init(id: "key-model-1", role: .button, label: "Alpha 2.1 M"),
        .init(id: "key-model-2", role: .button, label: "Beta-Mini H"),
        .init(id: "key-model-3", role: .button, label: "Models 3"),
        .init(id: "key-model-more", role: .button, label: "More models"),
        .init(id: "knob", role: .incrementor, label: "Tier knob"),
        .init(id: "range-lever", role: .slider, label: "Time range"),
    ]

    /// An element with one of these roles is a control, whether or not the Deck meant to put it there.
    private static let operable: Set<NSAccessibility.Role> = [
        .button, .checkBox, .comboBox, .incrementor, .link, .menuButton, .popUpButton, .radioButton, .slider,
        .textArea, .textField,
    ]

    private func withHostedDeck(_ run: (NativeDeckMount, NSWindow) throws -> Void) throws {
        _ = NSApplication.shared
        let deck = try NativeDeckMount(appearance: .init(theme: .day, locale: .en, profile: .full, skin: .teSilver))
        let window = NSWindow(contentRect: deck.surfaceBounds, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        deck.install(WKWebView(), in: try XCTUnwrap(window.contentView))
        deck.place(in: deck.surfaceBounds, scale: 1)
        let disabled = ["key-sub-3", "key-sub-4", "key-next", "key-model-3", "key-model-more"]
        deck.apply(.init(context: "tree", viewRevision: 1, lamps: [],
            disabled: disabled.map { .init(partId: $0, reason: "Unavailable") },
            legends: [
                .init(partId: "key-close", text: "Collapse", icon: "close"),
                .init(partId: "key-range-today", text: "Today"),
                .init(partId: "key-range-7d", text: "7d"),
                .init(partId: "key-range-30d", text: "30d"),
                .init(partId: "key-all", text: "All"),
                .init(partId: "key-sub-1", text: "1", icon: "mark-a"),
                .init(partId: "key-sub-2", text: "2", detail: "B"),
                .init(partId: "key-sub-3", text: "3"),
                .init(partId: "key-sub-4", text: "4"),
                .init(partId: "key-next", text: "Next", icon: "next"),
                .init(partId: "key-alert", text: "Alerts", icon: "alert"),
                .init(partId: "key-page-quota", text: "Quota", icon: "quota"),
                .init(partId: "key-page-usage", text: "Usage", icon: "usage"),
                .init(partId: "key-page-where", text: "Projects", icon: "where"),
                .init(partId: "key-page-models", text: "Models", icon: "models"),
                .init(partId: "key-model-1", text: "Alpha\n2.1", detail: "M"),
                .init(partId: "key-model-2", text: "Beta-\nMini", detail: "H"),
            ],
            currentTier: .h, sliderPosition: 1, a11ySummary: "Summary"))
        try run(deck, window)
    }

    /// The controls in the order the tree lists them.
    private func controls(in window: NSWindow) throws -> [Control] {
        var found: [Control] = []
        collect(try XCTUnwrap(window.contentView), into: &found)
        return found
    }

    private func collect(_ node: Any, into found: inout [Control]) {
        // The page inside the web view is WebKit's own tree, not one of the Deck's controls.
        guard !(node is WKWebView), let element = node as? NSAccessibilityProtocol else { return }
        let part = node as? DeckPartView
        let role: NSAccessibility.Role? = element.accessibilityRole()
        if element.isAccessibilityElement(), part != nil || role.map({ Self.operable.contains($0) }) == true {
            let label: String? = element.accessibilityLabel()
            found.append(.init(id: part?.id ?? String(describing: type(of: node)), role: role, label: label ?? ""))
        }
        for child in element.accessibilityChildren() ?? [] { collect(child, into: &found) }
    }

    func testHostedTreeListsEveryControlOnceWithRoleAndLabelInLayoutOrder() throws {
        try withHostedDeck { deck, window in
            // The list above covers every focus stop of the layout except the LCD, which is the web page.
            let stops = deck.surface.parts.filter { $0.focusIndex != nil && $0.kind != .lcd }
                .sorted { ($0.focusIndex ?? 0) < ($1.focusIndex ?? 0) }
            XCTAssertEqual(Self.expected.map(\.id), stops.map(\.id))
            XCTAssertEqual(try controls(in: window), Self.expected)
        }
    }

    /// Each break gets a freshly hosted Deck. The reading must change in exactly that way, so the assertion above
    /// is known to fail for it.
    func testBrokenTreesAreReadAsBroken() throws {
        let expected = Self.expected
        let all = expected[1]
        XCTAssertEqual(all.id, "key-all")

        try withHostedDeck { deck, window in
            try XCTUnwrap(deck.input.parts[all.id]).setAccessibilityElement(false)
            XCTAssertEqual(try controls(in: window), expected.filter { $0.id != all.id }, "a missing control")
        }
        try withHostedDeck { deck, window in
            let original = try XCTUnwrap(deck.input.parts[all.id])
            let copy = DeckPartView(original.part, input: deck.input)
            copy.setAccessibilityLabel(all.label)
            deck.controls.addSubview(copy)
            XCTAssertEqual(try controls(in: window), expected + [all], "a control listed twice")
        }
        try withHostedDeck { deck, window in
            try XCTUnwrap(deck.input.parts[all.id]).setAccessibilityRole(.group)
            var broken = expected
            broken[1] = .init(id: all.id, role: .group, label: all.label)
            XCTAssertEqual(try controls(in: window), broken, "a wrong role")
        }
        try withHostedDeck { deck, window in
            try XCTUnwrap(deck.input.parts[all.id]).setAccessibilityLabel("")
            var broken = expected
            broken[1] = .init(id: all.id, role: all.role, label: "")
            XCTAssertEqual(try controls(in: window), broken, "a lost label")
        }
        try withHostedDeck { deck, window in
            let close = try XCTUnwrap(deck.input.parts["key-close"])
            close.removeFromSuperview()
            deck.controls.addSubview(close)
            XCTAssertEqual(try controls(in: window), Array(expected.dropFirst()) + [expected[0]], "a control out of order")
        }
    }
}
