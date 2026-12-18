// SPDX-License-Identifier: MIT
package swiftwire

import (
	"bytes"
	"encoding/json"
	"fmt"

	"github.com/modelplan/modelplan/cli/internal/provider"
)

// ProviderDescriptors serializes the engine's descriptor inventory.
func ProviderDescriptors() ([]byte, error) {
	data, err := json.MarshalIndent(provider.Descriptors(), "", "  ")
	return append(data, '\n'), err
}

func writeProvidersSwift(b *bytes.Buffer) error {
	data, err := ProviderDescriptors()
	if err != nil {
		return err
	}
	fmt.Fprint(b, `public struct ProviderDescriptor: Decodable, Sendable {
    public let id, en, zh, developer, vendor, logo, abbreviation, readerName, consentName: String
    public let aliases, historySources, localHistorySources, consentScopes, configSources: [String]
    public let bindingPolicy, credentialKind, loginPath, compactLoginPath, loginLabel, historyPath: String
    public let timeRules, establishedPlaceholder, manualKey, autoRuntime, updateRuntime, firstRunKeychain: Bool
    public let loginSourceEN, loginSourceZH: String
    public let resetCardSource, runtimeLabelEN, runtimeLabelZH: String
    public let quota, usage, sessions, projects, speed, title: Bool
    public let scopeTitle, appName, installURL, helpURL, readDescriptionEN, readDescriptionZH: String
    public let runtimeCLI, loginFailure, replacement, balanceOnlyLabel: String
    public let regionKeyRepair, requiresPlan: Bool
    public let windowNames: [String: String]

    public static let all: [Self] = {
        let json = #"""
`)
	b.Write(data)
	fmt.Fprint(b, `"""#
        return try! JSONDecoder().decode([Self].self, from: Data(json.utf8))
    }()

    public static func canonical(_ source: String) -> String {
        let id = source.hasPrefix("native:") ? String(source.dropFirst(7)) :
            source.hasPrefix("codexbar:") ? String(source.dropFirst(9)) : source
        return all.first { $0.id == id || $0.aliases.contains(id) }?.id ?? id
    }

    public static func lookup(_ source: String?) -> Self? {
        guard let source else { return nil }
        let id = canonical(source)
        return all.first { $0.id == id }
    }
}
`)
	return nil
}
