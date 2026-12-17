// SPDX-License-Identifier: MIT
import Foundation

/// SwiftPM's generated accessor traps on a missing bundle. Never evaluate it inside an app,
/// even if the original build directory still exists on the machine that packaged the app.
public enum ResourceLookup {
    public static func file(_ name: String, path: String, appURL: URL = Bundle.main.bundleURL,
                            module: @autoclosure () -> Bundle) -> URL? {
        let root: URL
        if appURL.pathExtension.lowercased() == "app" {
            root = appURL.appendingPathComponent("Contents/Resources/\(name)_\(name).bundle")
        } else {
            root = module().bundleURL
        }
        for directory in [root, root.appendingPathComponent("Contents/Resources")] {
            let file = directory.appendingPathComponent(path)
            if (try? file.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true { return file }
        }
        return nil
    }
}
