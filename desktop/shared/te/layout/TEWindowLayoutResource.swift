// SPDX-License-Identifier: MIT
import Foundation

public enum TEWindowLayoutResource {
    static let bundleName = "ModelPlanTEWindowLayout_ModelPlanTEWindowLayout.bundle"
    static let fileName = "windows.layout.json"

    /// Inside an .app the resource bundle is read from the app's own resource directory; `Bundle.module` looks only at
    /// the app root and the build folder of the build machine, so it is used outside an app bundle only (tests, swift run).
    /// Same pattern as `CommunityMenuBarResources.packagedBundleURL`.
    static func packagedURL(main: Bundle = .main) -> URL? {
        guard main.bundleURL.pathExtension == "app" else { return nil }
        let resources = main.resourceURL ?? main.bundleURL.appendingPathComponent("Contents/Resources", isDirectory: true)
        return resources.appendingPathComponent(bundleName, isDirectory: true).appendingPathComponent(fileName)
    }

    public static var url: URL? {
        if Bundle.main.bundleURL.pathExtension == "app" {
            guard let packaged = packagedURL(), FileManager.default.fileExists(atPath: packaged.path) else { return nil }
            return packaged
        }
        return Bundle.module.url(forResource: "windows.layout", withExtension: "json")
    }
}
