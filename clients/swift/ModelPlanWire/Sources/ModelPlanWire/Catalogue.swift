// SPDX-License-Identifier: MIT
import Foundation

public enum WireCatalogue {
    private static let messages: [String: [String: String]] = {
        let main = Bundle.main
        let root: URL
        if main.bundleURL.pathExtension == "app" {
            let resources = main.resourceURL ?? main.bundleURL.appendingPathComponent("Contents/Resources")
            root = resources.appendingPathComponent("ModelPlanWire_ModelPlanWire.bundle")
        } else {
            root = Bundle.module.bundleURL
        }
        return try! loadMessages(in: root)
    }()

    // SwiftPM can put the copied directory at the bundle root or inside Contents/Resources.
    // A directory enumerator can be empty even when its starting directory does not exist.
    enum CatalogueError: Error {
        case missingCatalogue(URL)
        case invalidMessage(URL)
    }

    static func loadMessages(in root: URL) throws -> [String: [String: String]] {
        let manager = FileManager.default
        for path in ["Contents/Resources/messages", "messages"] {
            let directory = root.appendingPathComponent(path, isDirectory: true)
            guard let files = try? manager.subpathsOfDirectory(atPath: directory.path) else { continue }
            var result: [String: [String: String]] = [:]
            for relative in files.sorted() {
                let file = directory.appendingPathComponent(relative)
                guard file.pathExtension == "json" else { continue }
                let table = try JSONDecoder().decode([String: String].self, from: Data(contentsOf: file))
                let key = file.deletingPathExtension().lastPathComponent
                guard result[key] == nil, table["en"] != nil, table["zh-CN"] != nil,
                      table.values.allSatisfy({ $0.contains { !$0.isWhitespace } }) else {
                    throw CatalogueError.invalidMessage(file)
                }
                result[key] = table
            }
            if !result.isEmpty { return result }
        }
        throw CatalogueError.missingCatalogue(root)
    }

    #if DEBUG && MODELPLAN_E2E_JOURNEY
    /// The signed test app reports the exact bytes decoded by the production lookup.
    public static func packagedMessages() throws -> Data {
        try JSONEncoder().encode(messages)
    }
    #endif

    /// Use the requested locale, its base language or English. The caller supplies
    /// delivered text for unknown keys, missing parameters and non-text formats.
    public static func sentence(_ key: String, locale: String, params: [String: String] = [:]) -> String? {
        guard let table = messages[key] else { return nil }
        let tag = locale.lowercased()
        let base = String(tag.prefix { $0 != "-" })
        for candidate in [tag, base, "en"] {
            if let value = table.first(where: { $0.key.lowercased() == candidate })?.value {
                return format(value, params: params)
            }
        }
        return nil
    }

    private static func format(_ value: String, params: [String: String]) -> String? {
        var rest = value[...]
        var text = ""
        while let open = rest.firstIndex(of: "{") {
            text += rest[..<open]
            rest = rest[rest.index(after: open)...]
            guard let close = rest.firstIndex(of: "}") else { return nil }
            let name = rest[..<close].trimmingCharacters(in: .whitespacesAndNewlines)
            guard !name.contains(","), let argument = params[name] else { return nil }
            text += argument
            rest = rest[rest.index(after: close)...]
        }
        text += rest
        return text.contains { !$0.isWhitespace } ? text : nil
    }
}
