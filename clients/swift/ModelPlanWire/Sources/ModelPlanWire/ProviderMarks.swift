// SPDX-License-Identifier: MIT

/// Every provider mark comes from one table (#2987): the generated provider descriptor's `logoKey`. Swift surfaces ask
/// here by whatever name a row carries (tool id, alias or vendor key); only a name no provider declares has no mark.
public enum ProviderMarks {
    private static let providers: [String: StaticProviderDescriptor] = {
        var named: [String: StaticProviderDescriptor] = [:]
        for provider in GeneratedProviders.catalogue.providers {
            for name in [provider.id, provider.brandKey] + provider.aliases where !name.isEmpty { named[name] = provider }
        }
        // Zhipu's maker spelling, which rows named before the engine settled on `glm`.
        named["zhipu"] = named["zai"]
        return named
    }()

    /// The checked third-party resource that draws this name's mark, in the Dock's resource manifest.
    public static func resource(_ name: String, zaiMarkEnabled: Bool) -> String? {
        guard let logo = providers[name]?.logoKey else { return nil }
        switch logo {
        case "zai-white" where !zaiMarkEnabled: return "logo-zhipu" // the white Z is beta-only; else Zhipu's own mark (D43)
        case "opencode": return "logo-opencode-outline" // D525: the outline keeps a transparent centre
        default: return "logo-" + logo
        }
    }

    /// Every name the table answers to, with its resource.
    public static func resources(zaiMarkEnabled: Bool) -> [String: String] {
        Dictionary(uniqueKeysWithValues: providers.keys.compactMap { name in
            resource(name, zaiMarkEnabled: zaiMarkEnabled).map { (name, $0) }
        })
    }

    /// The vendor key a row of this provider carries: its brand key, or its tool id when it has none.
    public static func vendorKey(_ name: String) -> String? {
        providers[name].map { $0.brandKey.isEmpty ? $0.id : $0.brandKey }
    }
}
