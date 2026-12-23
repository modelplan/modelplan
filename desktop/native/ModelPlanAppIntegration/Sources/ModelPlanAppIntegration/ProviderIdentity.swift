// SPDX-License-Identifier: MIT
import ModelPlanWire

/// Identity lookups in the generated provider table (`cli/internal/providerdesc`), so no surface keeps its own copy.
public enum ProviderIdentity {
    private static let harnessTools: [String: String] = {
        var tools: [String: String] = [:]
        for provider in GeneratedProviders.catalogue.providers {
            for source in provider.historySources { tools[source] = provider.id }
        }
        return tools
    }()
    /// The tool row a harness id reports for: the harness that writes a tool's local history names that tool. Exact, and any
    /// other id is returned as it is; a vendor alias such as GLM is not a harness, so it does not become a tool here.
    public static func tool(harness id: String) -> String { harnessTools[id] ?? id }

    /// The developer of the models a tool runs (src/session-binding.ts toolDevelopers); aggregators have none.
    static let toolDevelopers: [String: String] = {
        var developers: [String: String] = [:]
        for provider in GeneratedProviders.catalogue.providers {
            for maker in provider.defaultMakers { developers[provider.id] = maker }
        }
        return developers
    }()
}
