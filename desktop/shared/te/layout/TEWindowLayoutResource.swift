// SPDX-License-Identifier: MIT
import Foundation

/// The one way to find a file of a TE resource bundle (layout, shell scenes, ring marks).
///
/// Inside an .app the bundle is read from the app's own resource directory, and a missing one is nil. `Bundle.module`
/// looks only at the app root and the build folder of the build machine and ends the process when it finds nothing, so
/// it is used outside an app bundle only (tests, swift run). Same pattern as `CommunityMenuBarResources.packagedBundleURL`.
public enum TEPackagedResource {
    public static func url(_ file: String, in bundleName: String, main: Bundle = .main,
                           outsideApp: @autoclosure () -> Bundle) -> URL? {
        let root: URL
        if main.bundleURL.pathExtension == "app" {
            let resources = main.resourceURL ?? main.bundleURL.appendingPathComponent("Contents/Resources", isDirectory: true)
            root = resources.appendingPathComponent(bundleName, isDirectory: true)
        } else {
            root = outsideApp().bundleURL
        }
        // SwiftPM writes a flat directory or, with newer toolchains, a nested Contents layout.
        return ["", "Contents/Resources/"].lazy.map { root.appendingPathComponent($0 + file) }
            .first { FileManager.default.fileExists(atPath: $0.path) }
    }
}

public enum TEWindowLayoutResource {
    static let bundleName = "ModelPlanTEWindowLayout_ModelPlanTEWindowLayout.bundle"

    public static var deckURL: URL? { deckURL(main: .main) }
    public static var url: URL? { url(main: .main) }
    public static func deckURL(main: Bundle) -> URL? { file("deck.layout.json", main) }
    public static func url(main: Bundle) -> URL? { file("windows.layout.json", main) }

    private static func file(_ name: String, _ main: Bundle) -> URL? {
        TEPackagedResource.url(name, in: bundleName, main: main, outsideApp: .module)
    }
}
