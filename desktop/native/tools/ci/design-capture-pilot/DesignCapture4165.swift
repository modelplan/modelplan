// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanSettings
import ModelPlanTEShell
import ModelPlanWire
@testable import ModelPlanAppIntegration

@MainActor extension DesignCapture4042 {
    func testSubscriptionsAddHistory() async throws {
        let out = try XCTUnwrap(ProcessInfo.processInfo.environment["MODELPLAN_DESIGN_CAPTURE_OUT"])
        let app = NSApplication.shared
        let previous = app.appearance
        defer { app.appearance = previous }
        for dark in [false, true] {
            app.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
            for language in SettingsLanguage.allCases {
                let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                defer { try? FileManager.default.removeItem(at: directory) }
                let (page, _, entry, client) = try await TEManagedSubscriptionsTests.historyPage(
                    language, state: .unset, dark: dark, directory: directory)
                defer { page.close() }
                let frame = try XCTUnwrap(page.window.contentView as? TEWindowFrame)
                frame.maximumContentHeight = page.window.contentRect(forFrameRect: NSRect(x: 0, y: 0, width: 640, height: 580)).height
                let scope = "opencodego.local_history"
                @MainActor func picture(_ state: String, controls: [String]) async throws {
                    for _ in 0..<10 { await Task.yield(); frame.layoutSubtreeIfNeeded() }
                    XCTAssertEqual(page.window.frame.size, NSSize(width: 640, height: 580))
                    let clip = try XCTUnwrap(frame.bodyView.superview as? NSClipView)
                    for id in controls {
                        let control = try XCTUnwrap(page.find("subscriptions." + id), id)
                        XCTAssertFalse(control.bounds.isEmpty, id)
                        XCTAssertTrue(clip.bounds.contains(clip.convert(control.bounds, from: control)), id)
                        XCTAssertTrue(control.visibleRect.contains(control.bounds), id)
                    }
                    try save(frame, prefix: "subscriptions-add-history-" + state, language: language, dark: dark, out: out)
                }
                try page.press("connect")
                XCTAssertTrue(try page.button("add.opencodego").isEnabled)
                XCTAssertFalse(try page.button("add.kiro").isEnabled)
                try await picture("closed", controls: ["add.opencodego", "fix.opencodego", "add.kiro"])
                try page.press("add.opencodego")
                guard case .confirmation(let prompt) = entry.controller.phase else { return XCTFail("Missing history question") }
                XCTAssertEqual(prompt.intent.allowIDs, [scope])
                let before = await client.grantRequests
                XCTAssertTrue(before.isEmpty)
                try await picture("confirm", controls: ["confirm.opencodego", "cancel.opencodego"])
                XCTAssertTrue(page.window.isKeyWindow)
                try page.press("confirm.opencodego")
                try await page.wait { if case .waitingForFacts = entry.controller.phase { return true }; return false }
                let grants = await client.grantRequests
                XCTAssertEqual(grants.map(\.allow), [[scope]])
                entry.acceptedFacts(try TEManagedSubscriptionsTests.historyFacts(.allowed))
                let toggle = try XCTUnwrap(page.find("subscriptions.visible.opencodego") as? NSSwitch)
                XCTAssertEqual(toggle.state, .on)
                XCTAssertTrue(toggle.isEnabled)
                try await picture("added", controls: ["visible.opencodego", "status.opencodego"])
                toggle.performClick(nil)
                let confirm = try XCTUnwrap(page.find("scope.confirm") as? NSButton)
                confirm.performClick(nil)
                try await page.wait { if case .waitingForFacts = entry.controller.phase { return true }; return false }
                let stopped = await client.grantRequests
                XCTAssertEqual(stopped.last?.deny, [scope])
                entry.acceptedFacts(try TEManagedSubscriptionsTests.historyFacts(.denied))
                XCTAssertFalse(entry.controller.isReading(scope))
                XCTAssertTrue(try page.button("add.opencodego").isEnabled)
                try await picture("stopped", controls: ["add.opencodego", "fix.opencodego"])
                try page.press("add.opencodego")
                try page.press("confirm.opencodego")
                try await page.wait { if case .waitingForFacts = entry.controller.phase { return true }; return false }
                entry.acceptedFacts(try TEManagedSubscriptionsTests.historyFacts(.allowed))
                try await TEManagedSubscriptionsTests.removeHistory(page, entry: entry, client: client)
                XCTAssertTrue(try page.button("add.opencodego").isEnabled)
                try await picture("removed", controls: ["add.opencodego"])
            }
        }
        let files = try FileManager.default.contentsOfDirectory(atPath: out).filter { $0.hasSuffix(".png") }.sorted()
        XCTAssertEqual(files.count, 20)
        let manifest = try JSONSerialization.data(withJSONObject: ["outputs": files])
        try manifest.write(to: URL(fileURLWithPath: out).appendingPathComponent("manifest.json"))
    }
}
