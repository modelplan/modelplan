// SPDX-License-Identifier: MIT
package gen

import (
	"bytes"
	"fmt"
	"reflect"
	"strings"
)

// Swift renders the same normalized JSON as the Go and Web catalogues.
// The typed Swift declarations are emitted from the generator's schema.
func Swift(data []byte) ([]byte, error) {
	if strings.Contains(string(data), `"""#`) {
		return nil, fmt.Errorf("provider JSON contains Swift raw string delimiter")
	}
	var b bytes.Buffer
	b.WriteString("// SPDX-License-Identifier: MIT\n// Generated from provider-descriptors.json. DO NOT EDIT.\nimport Foundation\n\n")
	b.WriteString("public enum ProviderCapabilityStatus: String, Codable, Equatable, Sendable {\n")
	for _, status := range []CapabilityStatus{Supported, Partial, Unsupported} {
		fmt.Fprintf(&b, "    case %s\n", status)
	}
	b.WriteString("}\n\n")
	for _, value := range []any{Capability{}, Message{}, ProviderDescriptor{}, RouteSpec{}, ScopeSpec{}, HistorySourceSpec{}, ProviderCatalogue{}} {
		t := reflect.TypeOf(value)
		fmt.Fprintf(&b, "public struct %s: Codable, Equatable, Sendable {\n", swiftName(t))
		for i := 0; i < t.NumField(); i++ {
			f := t.Field(i)
			fmt.Fprintf(&b, "    public let %s: %s\n", "`"+f.Tag.Get("json")+"`", swiftType(f.Type))
		}
		if t == reflect.TypeOf(ProviderCatalogue{}) {
			b.WriteString("\n    public static let generated: Self = {\n        let json = #\"\"\"\n")
			b.Write(data)
			b.WriteString("\"\"\"#\n        return try! JSONDecoder().decode(Self.self, from: Data(json.utf8))\n    }()\n")
		}
		b.WriteString("}\n\n")
	}
	return append(bytes.TrimRight(b.Bytes(), "\n"), '\n'), nil
}

func swiftType(t reflect.Type) string {
	if t == reflect.TypeOf(CapabilityStatus("")) {
		return "ProviderCapabilityStatus"
	}
	switch t.Kind() {
	case reflect.String:
		return "String"
	case reflect.Bool:
		return "Bool"
	case reflect.Int:
		return "Int"
	case reflect.Slice:
		return "[" + swiftType(t.Elem()) + "]"
	case reflect.Map:
		return "[" + swiftType(t.Key()) + ": " + swiftType(t.Elem()) + "]"
	case reflect.Struct:
		return swiftName(t)
	default:
		panic("unmodeled provider schema type: " + t.String())
	}
}

func swiftName(t reflect.Type) string {
	switch t.Name() {
	case "ProviderDescriptor", "ProviderCatalogue":
		return t.Name()
	default:
		return "Provider" + t.Name()
	}
}
