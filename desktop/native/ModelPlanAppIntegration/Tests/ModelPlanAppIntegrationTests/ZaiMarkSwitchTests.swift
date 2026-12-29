// SPDX-License-Identifier: MIT
import AppKit
import Foundation
import ModelPlanSettings
@_spi(DockResourceChecks) import ModelPlanDock
@_spi(DockResourceChecks) @testable import ModelPlanAppIntegration
import XCTest

@MainActor final class ZaiMarkSwitchTests: XCTestCase {
    func testProductionFactoryHonoursBetaAndDisabledSwitch() async throws {
        _ = NSApplication.shared
        let now = Date(timeIntervalSince1970: 1_792_506_300)
        let display = DockDisplayArea(id: "synthetic", frame: .init(x: 0, y: 0, width: 1470, height: 956), visibleFrame: .init(x: 0, y: 0, width: 1470, height: 930))
        let environment = DockEdgeEnvironment(displays: [display], layouts: [], primaryDisplayID: "synthetic")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("zai-switch-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        for enabled in [false, true] {
            let host = ProductionDockFactory.community(createsNativePanels: false, nativeEnvironment: { environment }, currentDate: { now })
            defer { host.close() }
            host.dockView.zaiMarkEnabled = enabled
            host.setDockContentProvider(MarkFixture())
            let store = try SettingsStore(url: root.appendingPathComponent(enabled ? "beta.json" : "off.json"))
            let coordinator = SettingsApplicationCoordinator(store: store) { host.apply($0) }
            await coordinator.reload()
            XCTAssertNil(host.lastAppearanceError)
            XCTAssertEqual(host.dockView.presentedReadingsForChecks["zhipu"]?.vendorResourceKey, "zhipu")
            try assertTEWidgetMark(enabled ? "logo-zai-white" : "logo-zhipu", for: "zhipu", in: host.dockView)
        }
    }
}

@MainActor private final class MarkFixture: DockContentProvider {
    func makeContent(_ context: DockContentContext) -> DockContent {
        let id = "zhipu"
        var input = DockInstrumentInput(id: id, name: "GLM", windows: [
            DockQuotaWindowInput(id: "window-0", period: .fiveHour, label: "5h", remainingPercent: 72,
                resetsAt: context.now.addingTimeInterval(2880), durationSeconds: 18000)
        ])
        input.vendorResourceKey = id
        input.dataState = .fresh
        var signal = DockSubscriptionSignal(id: id)
        signal.dataState = .fresh
        return .init(snapshot: .init(inputs: [input]), signals: [signal])
    }
}
