// SPDX-License-Identifier: MIT
import Foundation
import ModelPlanResourceLookup

/// Resource locations and metadata only. Canonical DockArtworkStore performs
/// path, byte-count and SHA checks before any image/font decode.
public enum DockThirdPartyResources {
    public enum Failure: Error { case missingManifest, invalidManifest }
    public static func rootURL() throws -> URL {
        guard let manifest = ResourceLookup.file("ModelPlanDockResources", path: "Resources/manifest.json", module: .module)
                ?? ResourceLookup.file("ModelPlanDockResources", path: "manifest.json", module: .module) else {
            throw Failure.missingManifest
        }
        return manifest.deletingLastPathComponent().standardizedFileURL.resolvingSymlinksInPath()
    }
    /// Resolve both supported SwiftPM resource layouts without changing the files.
    public static func rootURL(in bundle: Bundle) throws -> URL {
        guard let manifest = bundle.url(forResource: "manifest", withExtension: "json", subdirectory: "Resources")
                ?? bundle.url(forResource: "manifest", withExtension: "json") else { throw Failure.missingManifest }
        return manifest.deletingLastPathComponent()
    }
    /// Beta-only marks are excluded unless the distribution consumer explicitly
    /// opts into the approved beta policy. No runtime downloader is involved.
    public static func manifestData(zaiMarkEnabled: Bool) throws -> Data {
        let data = try Data(contentsOf: rootURL().appendingPathComponent("manifest.json"))
        guard var value = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              value["schemaVersion"] as? Int == 1,
              let files = value["files"] as? [String: [String: Any]], files.count <= 128 else { throw Failure.invalidManifest }
        value["files"] = files.filter { zaiMarkEnabled || ($0.value["betaOnly"] as? Bool != true) }
        return try JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
    }
}
