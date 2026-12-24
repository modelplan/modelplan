// SPDX-License-Identifier: MIT
import Foundation

/// "Clear app cache": only the app's own derived cache. Preferences, consent and the CLI's
/// cache (a sibling `modelplan` folder under Caches) are never touched.
enum EngineAppCache {
    @discardableResult static func clear(cachesRoot: URL, bundleIdentifier: String, fileManager: FileManager = .default) -> Bool {
        guard !bundleIdentifier.isEmpty, !bundleIdentifier.contains("/"), bundleIdentifier != "modelplan" else { return false }
        let folder = cachesRoot.appendingPathComponent(bundleIdentifier, isDirectory: true)
        guard let items = try? fileManager.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) else { return true }
        var cleared = true
        for item in items where (try? fileManager.removeItem(at: item)) == nil { cleared = false }
        return cleared
    }
    /// The bytes under the app's own cache folder, or nil when it cannot be read. Walks the folder, so call it off the main thread.
    static func size(cachesRoot: URL, bundleIdentifier: String, fileManager: FileManager = .default) -> Int64? {
        guard !bundleIdentifier.isEmpty, !bundleIdentifier.contains("/"), bundleIdentifier != "modelplan" else { return nil }
        let folder = cachesRoot.appendingPathComponent(bundleIdentifier, isDirectory: true)
        guard fileManager.fileExists(atPath: folder.path) else { return 0 }
        guard let walker = fileManager.enumerator(at: folder, includingPropertiesForKeys: [.totalFileAllocatedSizeKey, .isRegularFileKey]) else { return nil }
        var total: Int64 = 0
        for case let url as URL in walker {
            guard let values = try? url.resourceValues(forKeys: [.totalFileAllocatedSizeKey, .isRegularFileKey]), values.isRegularFile == true else { continue }
            total += Int64(values.totalFileAllocatedSize ?? 0)
        }
        return total
    }
    static func currentAppSize() -> Int64? {
        guard let id = Bundle.main.bundleIdentifier else { return nil }
        return size(cachesRoot: ProfileRoot.current.caches, bundleIdentifier: id)
    }
    static func clearCurrentApp() {
        URLCache.shared.removeAllCachedResponses()
        guard let id = Bundle.main.bundleIdentifier else { return }
        clear(cachesRoot: ProfileRoot.current.caches, bundleIdentifier: id)
    }
}
