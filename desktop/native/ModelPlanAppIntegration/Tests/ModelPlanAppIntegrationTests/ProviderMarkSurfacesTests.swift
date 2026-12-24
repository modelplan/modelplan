// SPDX-License-Identifier: MIT
import AppKit
import XCTest
@_spi(DockResourceChecks) import ModelPlanDock
import ModelPlanDockResources
import ModelPlanOfficialDock
import ModelPlanWire
@testable import ModelPlanAppIntegration

/// #2987: every provider the app knows, under every name a row may carry, has its mark on the widget ring and card, in
/// Settings and in first run; the letters are for an unknown provider only. The cockpit's surfaces (Deck keys, Glance
/// rows and time strip) are walked by provider-marks.test.mjs.
@MainActor final class ProviderMarkSurfacesTests: XCTestCase {
    private var names: [String] {
        Set(GeneratedProviders.catalogue.providers.flatMap { [$0.id, $0.brandKey] + $0.aliases }.filter { !$0.isEmpty }).sorted()
    }

    func testEveryProviderHasItsMarkOnTheWidgetRingAndCard() throws {
        let geometry = try T2Geometry.make(subscriptions: [.init(id: "member-a")],
            input: .init(coordinates: .init(edge: .right, width: 1470, height: 956, menuBarExclusion: 26), diameter: 44))
        for zai in [false, true] {
            let skin = try T2DockSkin.make(geometry: geometry, rows: [], showsPercentages: true, zaiMarkEnabled: zai)
            let glyphs = try XCTUnwrap(skin.stations.first).glyphs
            let manifest = try JSONDecoder().decode(DockResourceManifest.self, from: DockThirdPartyResources.manifestData(zaiMarkEnabled: zai))
            for name in names {
                let resource = try XCTUnwrap(glyphs[name], "\(name): the ring would draw letters")
                XCTAssertNotNil(manifest.files[resource], "\(name): \(resource) is not a checked mark")
                XCTAssertNotNil(StaticDockPreviewHost.teVendorMark(name, zaiMarkEnabled: zai), "\(name): the card would draw letters")
                XCTAssertNotNil(ProviderMarks.vendorKey(name).flatMap { glyphs[$0] }, "\(name): an unbound row would draw letters")
            }
            XCTAssertNil(glyphs["acme"])
        }
    }

    func testEveryProviderHasItsMarkInSettingsAndFirstRun() throws {
        for name in names {
            let mark = try XCTUnwrap(ScopeConsentMarks.image(for: name), "\(name): Settings and first run would show letters")
            guard mark.isTemplate else { continue }
            // A template is drawn from its coverage alone, so it must not be a filled block.
            let cg = try XCTUnwrap(mark.cgImage(forProposedRect: nil, context: nil, hints: nil), name)
            let bitmap = NSBitmapImageRep(cgImage: cg)
            var clear = 0
            for y in 0..<bitmap.pixelsHigh { for x in 0..<bitmap.pixelsWide where (bitmap.colorAt(x: x, y: y)?.alphaComponent ?? 0) < 0.1 { clear += 1 } }
            XCTAssertGreaterThan(Double(clear) / Double(bitmap.pixelsWide * bitmap.pixelsHigh), 0.1, "\(name) is a blank block")
        }
        XCTAssertNil(ScopeConsentMarks.image(for: "acme"))
    }
}
