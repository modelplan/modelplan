// SPDX-License-Identifier: MIT
import AppKit
import ModelPlanDock
import ModelPlanDockResources
import ModelPlanWire

/// G3-45: the first-run tool list and Settings show each provider's mark, from the same table (ProviderMarks) and the
/// same checked third-party marks the Quota Gauges uses (nominative use, see the vendor notice). Only a tool the table
/// does not declare returns nil, and the page shows two letters. Marks that are a filled tile (Droid, Kiro, ZCode's
/// Zhipu mark) read as a plain block when drawn in one colour, so they keep their own colours; the rest follow the label colour.
@MainActor enum ScopeConsentMarks {
    /// Marks that are a filled tile: drawn as the file is, not as a one-colour template.
    private static let tiles: Set<String> = ["logo-droid", "logo-kiro", "logo-zhipu"]
    private static var store: DockArtworkStore?
    private static var cache: [String: NSImage] = [:]
    static func image(for tool: String) -> NSImage? {
        if let cached = cache[tool] { return cached }
        guard let id = ProviderMarks.resource(tool, zaiMarkEnabled: false) else { return nil }
        do {
            if store == nil {
                let manifest = try JSONDecoder().decode(DockResourceManifest.self, from: DockThirdPartyResources.manifestData(zaiMarkEnabled: false))
                store = try DockArtworkStore(root: DockThirdPartyResources.rootURL(), manifest: manifest)
            }
            guard let store else { return nil }
            let glyph = try store.fittedGlyph(id, targetPixelSize: 40)
            let image = NSImage(cgImage: glyph, size: NSSize(width: 20, height: 20))
            image.isTemplate = !tiles.contains(id)
            cache[tool] = image
            return image
        } catch { return nil }
    }
}
