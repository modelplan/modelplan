// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanDock
import ModelPlanWire

extension StaticDockPreviewHost {
    private static var teMarks: [String: NSImage] = [:]

    static func teOpticalMark(_ vendor: String, zaiMarkEnabled: Bool) -> NSImage? {
        let resource = ProviderMarks.resource(vendor, zaiMarkEnabled: zaiMarkEnabled) ?? "logo-\(vendor)"
        guard let store = cardResourceStore(zaiMarkEnabled: zaiMarkEnabled) else { return nil }
        // A checked glyph carries the same transparent drawing as the Deck. Taking the
        // light pixels of a filled icon would select the background of a dark drawing.
        let glyph = resource + "-glyph"
        let artwork = store.isVectorResource(glyph) == nil ? resource : glyph
        if let image = teMarks[artwork] { return image }
        guard let raw = try? store.fittedGlyph(artwork, targetPixelSize: 256),
              let white = DockWhiteMark.whitened(raw),
              let image = TEProviderMark.prepare(white) else { return nil }
        teMarks[artwork] = image
        return image
    }
}
