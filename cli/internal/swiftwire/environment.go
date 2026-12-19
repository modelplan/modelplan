// SPDX-License-Identifier: MIT
package swiftwire

import (
	"bytes"
	"encoding/json"
	"fmt"

	"github.com/modelplan/modelplan/cli/internal/appserver"
)

// ChildEnvironmentContract publishes supervision's key names, never values.
// The same source generates the Swift set used by ProcessEngineClient.
func ChildEnvironmentContract() ([]byte, error) {
	value := struct {
		Comment          string              `json:"$comment"`
		Version          int                 `json:"version"`
		AllowedKeys      []string            `json:"allowedKeys"`
		RestrictedValues map[string][]string `json:"restrictedValues"`
	}{"SPDX-License-Identifier: MIT. Generated from appserver.ChildEnvironmentKeys; run go run ./internal/swiftwire/cmd --write from cli/.", 1, appserver.ChildEnvironmentKeys(), appserver.ChildEnvironmentRestrictedValues()}
	data, err := json.MarshalIndent(value, "", "  ")
	return append(data, '\n'), err
}

func writeChildEnvironmentSwift(out *bytes.Buffer) {
	fmt.Fprintln(out, "// Generated from Go supervision; key names only, never environment values.")
	fmt.Fprintln(out, "public enum WireChildEnvironment {")
	fmt.Fprint(out, "    public static let allowedKeys: Set<String> = [")
	for i, key := range appserver.ChildEnvironmentKeys() {
		if i > 0 {
			fmt.Fprint(out, ", ")
		}
		fmt.Fprintf(out, "%q", key)
	}
	fmt.Fprint(out, "]\n")
	fmt.Fprintln(out, "    public static let restrictedValues: [String: Set<String>] = [")
	restrictedValues := appserver.ChildEnvironmentRestrictedValues()
	for _, key := range appserver.ChildEnvironmentKeys() {
		if values, ok := restrictedValues[key]; ok {
			fmt.Fprintf(out, "        %q: [", key)
			for i, value := range values {
				if i > 0 {
					fmt.Fprint(out, ", ")
				}
				fmt.Fprintf(out, "%q", value)
			}
			fmt.Fprintln(out, "],")
		}
	}
	fmt.Fprintln(out, "    ]")
	fmt.Fprintln(out, "    public static func allows(key: String, value: String) -> Bool {")
	fmt.Fprintln(out, "        let checkedValue = key == \"MODELPLAN_CODEXBAR\" ? value.lowercased() : value")
	fmt.Fprintln(out, "        return allowedKeys.contains(key) && (restrictedValues[key]?.contains(checkedValue) ?? true)")
	fmt.Fprint(out, "    }\n}\n\n")
}
