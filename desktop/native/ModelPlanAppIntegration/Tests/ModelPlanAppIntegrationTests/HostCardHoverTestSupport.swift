// SPDX-License-Identifier: MIT
import AppKit
import XCTest
import ModelPlanDock
@testable import ModelPlanAppIntegration

@MainActor private final class SyntheticCardScheduler: DockEdgeScheduling {
    func arm(at deadline: TimeInterval, _ action: @escaping @MainActor () -> Void) {}
    func cancel() {}
}

@MainActor func dockTileFrame(_ host: StaticDockPreviewHost, id: String) throws -> CGRect {
    let view = host.dockView
    let placement = try XCTUnwrap(host.edgePresentation?.placement)
    let anchor = try XCTUnwrap(view.interactionAnchor(id), "The normal-entry TE widget must show this tile")
    XCTAssertEqual(view.ringUnitID(atLocal: CGPoint(x: anchor.midX, y: anchor.midY)), id)
    return try XCTUnwrap(StaticDockPreviewHost.interactionGlobal(anchor, view: view, frame: placement.frame, expanded: true))
}

@MainActor func dockCardText(_ name: String, in view: NSView) -> String? {
    if let field = view as? NSTextField, field.accessibilityIdentifier() == "dock.card.text." + name { return field.stringValue }
    return view.subviews.lazy.compactMap { dockCardText(name, in: $0) }.first
}

/// Feed a synthetic hover into the real controller and host presentation callback.
/// These card-content checks do not claim real pointer/window acceptance.
@MainActor func presentSyntheticHostCard(_ host: StaticDockPreviewHost, id: String, expectedVisible: Bool = true,
                                         file: StaticString = #filePath, line: UInt = #line) throws {
    let content = try XCTUnwrap(host.cardContent(for: id), file: file, line: line)
    var clock: TimeInterval = 0
    let controller = DockInteractionController(clock: { clock }, scheduler: SyntheticCardScheduler()) {
        .init(catalogue: [id], preferences: .init(), targets: [], hoveredID: id,
              insideShared: true, parentExpanded: true, active: true, contents: [id: content])
    }
    host.installInteraction(controller)
    controller.start()
    clock = 0.01
    controller.refresh()
    XCTAssertEqual(!host.card.isHidden, expectedVisible, "Visibility of the hovered card", file: file, line: line)
}
