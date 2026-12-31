// SPDX-License-Identifier: MIT
// The Deck and the hover card share the engine's MCP readings, including the original observation times.
import AppKit
import ModelPlanWire
import XCTest

extension G1SettingsJourneys {
    func testHostedDesignCapture4164MCPCount() async throws {
        let capture = try XCTUnwrap(try HostedDesignCapture())
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        let saved = app.appearance
        defer { app.appearance = saved }
        var images: [[String: Any]] = []
        for (finish, dark) in [("silver", false), ("black", true)] {
            app.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            for locale in ["en-US", "zh-CN"] {
                let suffix = "\(finish)-\(locale)"
                for (source, picture) in [
                    ("count-only", "alone-overview"),
                    ("count-only-old", "old-beside-available"),
                    ("count-only-beside-used-up", "beside-used-up"),
                    ("count-only-failed", "failed")
                ] {
                    let data = try countData(source)
                    images += try await edgeDeck(capture, area: source, suffix: suffix, locale: locale, dark: dark,
                                                 data: data) { press, wait, image in
                        let prefix = "deck-count-only-"
                        let selected = """
                            [...document.querySelectorAll('.te-window-row [role=rowheader]')].some(el => el.textContent.includes('MCP') && el.textContent.includes('3'))
                            """
                        let row = try XCTUnwrap(data.projection.rows.first { $0.id == "zai" })
                        let notice = try XCTUnwrap(row.accounts.first?.quotaDisplay?.first?.availabilityNotice)
                        let title = locale == "en-US" ? notice.heading.en : notice.heading.zh
                        let whole = "document.querySelector('.te-quota-conclusion')"
                        let shown = "\(whole)?.textContent.includes('\(title)') && \(whole).scrollWidth <= \(whole).clientWidth"
                        if picture == "failed" {
                            try await press("key-sub-1")
                            try await wait("document.querySelector('.te-lower')?.textContent.includes('\(title)') && !!document.querySelector('.te-cause-text') && !!document.querySelector('.te-lower [data-primary]') && " + selected)
                            return [try await image(prefix + picture)]
                        }
                        try await wait("document.querySelectorAll('.te-reading').length === \(data.projection.rows.count)")
                        if picture == "old-beside-available" {
                            // The overview names the expired subscription in the heading.
                            try await wait("!!document.querySelector('.te-notice-conclusion') && !!document.querySelector('.te-reading.stale')")
                        } else {
                            try await wait(shown)
                        }
                        let overview = try await image(prefix + picture)
                        if picture != "alone-overview" { return [overview] }
                        try await press("key-sub-1")
                        try await wait(selected + " && " + shown)
                        return [overview, try await image(prefix + "alone-selected")]
                    }
                }
            }
        }
        try capture.writeManifest([
            "subjectPR": try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_PR"].flatMap(Int.init)),
            "headSHA": capture.headSHA,
            "harnessSHA": try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_HARNESS_SHA"]),
            "runAttempt": capture.attempt, "area": "mcp-count", "captures": images
        ])
    }

    private func countData(_ scene: String) throws -> WireCockpitData {
        let (snapshot, _) = try WidgetTableRow.live(scene)
        let projection = snapshot.projection
        XCTAssertEqual(projection.invalidRowCount, 0)
        let subscriptions = try projection.rows.flatMap { row in
            try row.accounts.map { account in
                let member = try WireCockpitAccount(tool: row.id, account: account)
                return try WireCockpitSubscription(subscriptionRef: XCTUnwrap(account.subscriptionRef), accounts: [member])
            }
        }
        return try WireCockpitData(projection: projection, subscriptions: subscriptions)
    }
}
