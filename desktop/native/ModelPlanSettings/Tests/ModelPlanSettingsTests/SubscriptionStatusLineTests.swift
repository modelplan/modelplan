// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@testable import ModelPlanSettings

/// #2989: at the smallest Settings window the reason a subscription cannot be read shows completely, in both languages,
/// and its links move below it when there is no room beside it. Fails on the layout before #2989, where the reason shared
/// the narrow name column with the links and was cut off.
@MainActor final class SubscriptionStatusLineTests: XCTestCase {
    private let tools = [("codex", "Codex"), ("claude", "Claude Code"), ("cursor", "Cursor"), ("copilot", "GitHub Copilot"),
                         ("kiro", "Kiro"), ("zai", "ZCode / GLM"), ("opencodego", "OpenCode Go"), ("antigravity", "Antigravity"),
                         ("gemini", "Gemini CLI"), ("grok", "Grok Build")]
    /// Every cause that has a sentence or a button.
    private let codes = ["not_found", "runtime_missing", "timeout", "rpc_error", "schema_changed", "parse_error", "update_required",
                         "unknown_store_format", "http_401", "http_403", "http_429", "http_5xx", "network", "closed", "other",
                         "file_missing", "file_unreadable", "unsupported_login", "team_unsupported", "codex_custom_provider",
                         "unsupported_client", "option_rejected", "not_signed_in", "login_expired", "keychain_unset",
                         "keychain_unavailable", "keychain_not_found", "keychain_denied", "keychain_temporarily_unavailable",
                         "key_missing", "region_refused", "no_plan", "usage_not_reported", "consent_required", "consent_denied", "never_read"]

    /// The window's smallest pane, with a scroll bar that takes room ("Show scroll bars: Always").
    private var narrowest: CGFloat {
        SettingsWindowController.minimumPaneWidth - NSScroller.scrollerWidth(for: .regular, scrollerStyle: .legacy)
    }

    private func all(_ view: NSView) -> [NSView] { [view] + view.subviews.flatMap(all) }
    private func aligned(_ view: NSView, in root: NSView) -> NSRect {
        root.convert(view.alignmentRect(forFrame: view.frame), from: view.superview)
    }

    /// The engine's words; a code that it never sends for this tool stands in with another of its sentences.
    private func words(_ code: String, tool: String, lastCause: String?) -> ReaderCause {
        let known = CauseWords.of(tool)
        if code == "never_read" { return .words(code, tool: tool, lastCause: lastCause.flatMap { last in known.contains { $0.code == last } ? last : nil }) }
        guard !known.contains(where: { $0.code == code }), let other = known.first else { return .words(code, tool: tool) }
        return .init(code: code, reason: other.text.text, nextStep: other.nextStep.text)
    }

    /// One added row per distinct reason line and link the table can produce.
    private func tableRows() -> [SubscriptionRow] {
        var seen: Set<String> = [], rows: [SubscriptionRow] = []
        for (tool, name) in tools {
            for code in codes {
                for source in [SubscriptionSourceState.unavailable, .stale] {
                    // #3001: a paused row's line and its extra link follow the cause the last read ended with.
                    let lastCauses: [String?] = code == "never_read" && source == .unavailable ? [nil] + codes.filter { $0 != "never_read" } : [nil]
                    for (keyEntry, lastCause) in [false, true].flatMap({ entry in lastCauses.map { (entry, $0) } }) {
                        let id = "r\(rows.count)"
                        let model = SubscriptionRowModel.build(
                            subscriptions: [SettingsSubscription(id: id, name: .init(name, name), vendor: tool, source: source, cause: words(code, tool: tool, lastCause: lastCause))],
                            orderedIDs: [id], hiddenIDs: [], tools: [], facts: [:], isReading: { _ in false },
                            keyEntryAvailable: keyEntry, name: { .init($0, $0) })
                        guard let row = model.added.first, let line = row.capability?.line else { continue }
                        let fix = row.withCapabilityFix.fix
                        let key = [line.english, line.chinese, fix?.action.english ?? "", fix?.action.chinese ?? "", row.causeFix?.action.english ?? "",
                                   String(fix?.alternateKey == true)].joined(separator: "|")
                        if seen.insert(key).inserted { rows.append(row) }
                    }
                }
            }
        }
        return rows
    }

    private func render(_ rows: [SubscriptionRow], language: SettingsLanguage) -> SubscriptionRowsView {
        let view = SubscriptionRowsView(.init(
            model: .init(added: rows, detected: [], notInstalled: []), language: language, mark: { _ in NSView() },
            toolName: { _ in .init("", "") }, lockedReason: { _ in nil }, canMutate: true, canSave: true, canResetOrder: false,
            fixAvailable: { _ in true }, notInstalledExpanded: false, notices: [:], handlers: .init(), highlightedID: nil))
        view.frame = NSRect(x: 0, y: 0, width: narrowest, height: CGFloat(rows.count) * 200 + 200)
        // The status line's height follows the width the first pass gives it.
        view.layoutSubtreeIfNeeded(); view.layoutSubtreeIfNeeded()
        return view
    }

    /// The reason is complete and readable, and nothing in its line is cut off, covered or outside the row.
    private func check(_ row: SubscriptionRow, in view: SubscriptionRowsView, language: SettingsLanguage,
                       file: StaticString = #filePath, line: UInt = #line) throws {
        let elements = all(view)
        func find(_ id: String) -> NSView? { elements.first { $0.accessibilityIdentifier() == id } }
        let expected = try XCTUnwrap(row.capability?.line?.value(language), file: file, line: line)
        let reason = try XCTUnwrap(find("subscriptions.status." + row.id) as? NSTextField, expected, file: file, line: line)
        let cell = try XCTUnwrap(reason.cell, file: file, line: line)
        XCTAssertEqual(reason.stringValue, expected, file: file, line: line)
        let needed = cell.cellSize(forBounds: NSRect(x: 0, y: 0, width: reason.bounds.width, height: 10_000))
        XCTAssertLessThanOrEqual(needed.height, reason.bounds.height + 1, "cut off: \(expected)", file: file, line: line)
        let single = cell.cellSize(forBounds: NSRect(x: 0, y: 0, width: 10_000, height: 10_000)).width
        XCTAssertGreaterThanOrEqual(reason.bounds.width, min(single, 160) - 1, "squeezed: \(expected)", file: file, line: line)

        let rowView = try XCTUnwrap(find("subscriptions.row." + row.id), file: file, line: line)
        let bounds = aligned(rowView, in: view).insetBy(dx: -0.5, dy: -0.5)
        let visibility = try XCTUnwrap(find("subscriptions.visible." + row.id), file: file, line: line)
        let toggle = aligned(visibility, in: view)
        let links = ["subscriptions.causeFix.", "subscriptions.fix.", "subscriptions.switchOff.", "subscriptions.fix.key.", "subscriptions.details."].compactMap { find($0 + row.id) as? NSButton }
        var boxes = [aligned(reason, in: view)]
        for link in links {
            XCTAssertLessThanOrEqual(link.intrinsicContentSize.width, link.bounds.width + 1, "truncated link: \(link.title)", file: file, line: line)
            boxes.append(aligned(link, in: view))
        }
        for (index, box) in boxes.enumerated() {
            XCTAssertTrue(bounds.contains(box), "outside the row: \(expected) \(box) \(bounds)", file: file, line: line)
            XCTAssertFalse(box.intersects(toggle), "under the switch: \(expected)", file: file, line: line)
            for other in boxes[(index + 1)...] {
                let overlap = box.intersection(other)
                XCTAssertFalse(overlap.width > 1 && overlap.height > 1, "overlap: \(expected)", file: file, line: line)
            }
        }
    }

    func testEveryReasonInTheTableShowsCompletelyAtTheSmallestWindow() throws {
        let rows = tableRows()
        XCTAssertGreaterThan(rows.count, codes.count, "the table's causes produce rows")
        for language in [SettingsLanguage.chinese, .english] {
            for start in stride(from: 0, to: rows.count, by: 20) {
                let batch = Array(rows[start..<min(start + 20, rows.count)])
                let view = render(batch, language: language)
                for row in batch { try check(row, in: view, language: language) }
            }
        }
    }

    /// #3001: beside its link while the sentence takes at most two lines there, else under it.
    func testASentenceOfMoreThanTwoLinesHasItsLinkUnderIt() {
        for (sentence, under) in [("Not signed in.", false),
                                  (String(repeating: "The reading could not reach the provider. ", count: 6), true)] {
            let reason = NSTextField(wrappingLabelWithString: sentence)
            reason.font = .systemFont(ofSize: SettingsGrid.statusFont)
            let link = NSButton(title: "Try again", target: nil, action: nil)
            let line = SubscriptionStatusLine(reason: reason, links: [link])
            line.frame = NSRect(x: 0, y: 0, width: 360, height: 200)
            line.layout()
            if under {
                XCTAssertGreaterThanOrEqual(link.frame.minY, reason.frame.maxY, sentence)
                XCTAssertEqual(link.frame.minX, 0, accuracy: 0.5)
            } else {
                XCTAssertGreaterThanOrEqual(link.frame.minX, reason.frame.maxX, sentence)
            }
        }
    }

    /// The lowest drawn row of the letters in `columns`, in pixels from the top. A link's underline spans the whole
    /// word and is not a letter, so a row that is inked almost all the way across is skipped.
    private func baseline(of bitmap: NSBitmapImageRep, columns: Range<Int>) throws -> Int {
        let inked = (0..<bitmap.pixelsHigh).map { y in
            columns.filter { x in (bitmap.colorAt(x: x, y: y)?.alphaComponent ?? 0) > 0.5 }
        }
        let left = try XCTUnwrap(inked.compactMap(\.first).min()), right = try XCTUnwrap(inked.compactMap(\.last).max())
        return try XCTUnwrap(inked.lastIndex { !$0.isEmpty && Double($0.count) < 0.85 * Double(right - left + 1) })
    }

    /// #3404: in the new window a link's words and the sentence beside it stand on one baseline.
    func testALinkSharesTheBaselineOfTheSentenceBesideIt() throws {
        let look = PlainHostedLook()
        // Flat-bottomed letters only, so the lowest inked row is the baseline.
        let reason = NSTextField(wrappingLabelWithString: "HIHIHI")
        look.dress(reason, .note)
        let link = SettingsDressableButton(frame: .zero)
        link.title = "HIHIHI"
        link.dress = .init(look: look, face: .link)
        let line = SubscriptionStatusLine(reason: reason, links: [link])
        line.frame = NSRect(x: 0, y: 0, width: 360, height: 40)
        line.layout()
        XCTAssertGreaterThanOrEqual(link.frame.minX, reason.frame.maxX, "beside the sentence")
        let bitmap = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 720, pixelsHigh: 80,
            bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
            bytesPerRow: 0, bitsPerPixel: 0))
        bitmap.size = line.bounds.size
        line.cacheDisplay(in: line.bounds, to: bitmap)
        func columns(_ view: NSView) -> Range<Int> { max(0, Int(view.frame.minX * 2))..<Int(view.frame.maxX * 2) }
        let sentence = try baseline(of: bitmap, columns: columns(reason))
        let words = try baseline(of: bitmap, columns: columns(link))
        XCTAssertLessThanOrEqual(abs(sentence - words), 1, "half a point at 2x: sentence \(sentence), link \(words)")
    }

    func testTheLongestReasonBesideTheLongestLinkMovesTheLinksBelow() throws {
        let rows = tableRows()
        for language in [SettingsLanguage.chinese, .english] {
            func width(_ text: SettingsText) -> CGFloat {
                NSAttributedString(string: text.value(language), attributes: [.font: NSFont.systemFont(ofSize: SettingsGrid.statusFont)]).size().width
            }
            let reason = try XCTUnwrap(rows.compactMap { $0.capability?.line }.max { width($0) < width($1) })
            let action = try XCTUnwrap(rows.compactMap { $0.withCapabilityFix.fix?.action }.max { width($0) < width($1) })
            var row = try XCTUnwrap(rows.first)
            let cells = try XCTUnwrap(row.capability).cells
            row.capability = CapabilityStatus(cells: cells, line: reason,
                                              fix: RowFixEntry(action: action, target: .explain), diagnosis: "synthetic")
            let view = render([row], language: language)
            try check(row, in: view, language: language)
            let status = try XCTUnwrap(all(view).first { $0.accessibilityIdentifier() == "subscriptions.status." + row.id })
            let fix = try XCTUnwrap(all(view).first { $0.accessibilityIdentifier() == "subscriptions.fix." + row.id })
            XCTAssertEqual(aligned(fix, in: view).minX, aligned(status, in: view).minX, accuracy: 4,
                           "no room beside the reason: the link starts under it")
        }
    }
}
