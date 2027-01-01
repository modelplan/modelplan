// SPDX-License-Identifier: MIT
import Foundation

// Both test targets are five directories below the checkout root.
enum SurfaceScenes {
    static func data(source: String = #filePath) throws -> Data {
        var root = URL(fileURLWithPath: source)
        for _ in 0..<6 { root.deleteLastPathComponent() }
        let directory = root.appendingPathComponent("schema/app-cli/surfaces/scenes")
        let shared = ["glanceExpiry", "glanceExpiryPictures", "hoverCards", "noticeScenes", "now", "timeZone", "version", "walletExpiry"]
        var fixture: [String: Any] = [:]
        var scenes: [Any] = []
        for file in try FileManager.default.contentsOfDirectory(atPath: directory.path).sorted() {
            let url = directory.appendingPathComponent(file)
            let value = try JSONSerialization.jsonObject(with: Data(contentsOf: url), options: .fragmentsAllowed)
            let name = url.deletingPathExtension().lastPathComponent
            if shared.contains(name) {
                fixture[name] = value
            } else {
                guard (value as? [String: Any])?["name"] as? String == name else {
                    throw NSError(domain: file, code: 1)
                }
                scenes.append(value)
            }
        }
        fixture["scenes"] = scenes
        return try JSONSerialization.data(withJSONObject: fixture)
    }
}
