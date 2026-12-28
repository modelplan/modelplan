// SPDX-License-Identifier: MIT
// Package wireschema generates the schema from production wire types. It is
// build/test tooling and is not imported by the running app-server.
package wireschema

import (
	"encoding/json"
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/modelplan/modelplan/cli/internal/appserver/wire"
	"github.com/modelplan/modelplan/cli/internal/quota"
)

type object = map[string]any

type builder struct {
	defs  object
	enums map[string][]string
}

// Generate uses the checkout's typed constants as the enum source. root is the
// repository root, supplied explicitly so the generator never searches HOME.
func Generate(root string) ([]byte, error) {
	b := builder{defs: object{}, enums: map[string][]string{}}
	for _, pkg := range []string{"appserver/wire", "rows"} {
		path := filepath.Join(root, "cli/internal", pkg, "enums.go")
		f, err := parser.ParseFile(token.NewFileSet(), path, nil, 0)
		if err != nil {
			return nil, err
		}
		for _, d := range f.Decls {
			g, ok := d.(*ast.GenDecl)
			if !ok || g.Tok != token.CONST {
				continue
			}
			var lastType string
			for _, spec := range g.Specs {
				v := spec.(*ast.ValueSpec)
				if id, ok := v.Type.(*ast.Ident); ok {
					lastType = id.Name
				} else if len(v.Values) > 0 {
					lastType = ""
				}
				if lastType == "" {
					continue
				}
				for _, value := range v.Values {
					lit, ok := value.(*ast.BasicLit)
					if !ok || lit.Kind != token.STRING {
						continue
					}
					s, err := strconv.Unquote(lit.Value)
					if err != nil {
						return nil, err
					}
					b.enums[f.Name.Name+"."+lastType] = append(b.enums[f.Name.Name+"."+lastType], s)
				}
			}
		}
	}
	// The providers that take a pasted key come from the provider descriptor, not from the constants alone.
	b.enums["wire.ReaderKeyProvider"] = quota.ManualKeyProviders()
	// Named schema roots keep generated consumers independent of reflection's
	// spelling of generic instantiations.
	roots := map[string]reflect.Type{
		"PluginInstallParams":      reflect.TypeFor[wire.PluginInstallParams](),
		"ReaderKeyParams":          reflect.TypeFor[wire.ReaderKeyParams](),
		"ReaderKeyResult":          reflect.TypeFor[wire.ReaderKeyResult](),
		"ReaderKeyHandoff":         reflect.TypeFor[wire.ReaderKeyHandoff](),
		"HistoryImportStartParams": reflect.TypeFor[wire.HistoryImportStartParams](),
		"HistoryImportStatus":      reflect.TypeFor[wire.HistoryImportStatus](),
		"PublicationResult":        reflect.TypeFor[wire.PublicationResult](),
		"PluginInstallResult":      reflect.TypeFor[wire.PluginInstallResult](),
		"InitializeParams":         reflect.TypeFor[wire.InitializeParams](),
		"InitializeResult":         reflect.TypeFor[wire.InitializeResult](),
		"RowsSnapshot":             reflect.TypeFor[wire.RowsSnapshot](),
		"ConsentFacts":             reflect.TypeFor[wire.ConsentFacts](),
		"ConsentGrantParams":       reflect.TypeFor[wire.ConsentGrantParams](),
		"ConsentReceipt":           reflect.TypeFor[wire.ConsentReceipt](),
		"CredentialRequest":        reflect.TypeFor[wire.CredentialRequest](),
		"CredentialResult":         reflect.TypeFor[wire.CredentialResult](),
		"Diagnostics":              reflect.TypeFor[wire.Diagnostics](),
		"Health":                   reflect.TypeFor[wire.Health](),
		"HistoryQueryParams":       reflect.TypeFor[wire.HistoryQueryParams](),
		"HistoryPage":              reflect.TypeFor[wire.HistoryPage](),
		"CockpitData":              reflect.TypeFor[wire.CockpitData](),
		"CockpitQueryParams":       reflect.TypeFor[wire.CockpitQueryParams](),
		"RefreshMember":            reflect.TypeFor[wire.RefreshMember](),
		"MemberRefreshResult":      reflect.TypeFor[wire.MemberRefreshResult](),
		"RefreshRequestParams":     reflect.TypeFor[wire.RefreshRequestParams](),
		"RefreshScheduled":         reflect.TypeFor[wire.RefreshScheduled](),
		"CancelParams":             reflect.TypeFor[wire.CancelParams](),
		"DesktopNoticeSettings":    reflect.TypeFor[wire.DesktopNoticeSettings](),
		"UnreadAcknowledgeParams":  reflect.TypeFor[wire.UnreadAcknowledgeParams](),
		"SurfacesQueryParams":      reflect.TypeFor[wire.SurfacesQueryParams](),
		"Surfaces":                 reflect.TypeFor[wire.Surfaces](),
		"Error":                    reflect.TypeFor[wire.Failure](),
	}
	for name, t := range roots {
		b.defs[name] = b.schema(t, false)
	}
	// Promote the reviewed v1 shape to the real rows schema. The web generator
	// does not support conditional keywords; confirmation linkage is checked by the producer.
	overlayBytes, err := os.ReadFile(filepath.Join(root, "schema/app-cli/proposals/announced-reset-events.schema.json"))
	if err != nil {
		return nil, err
	}
	var overlay struct {
		Properties map[string]any `json:"properties"`
		Defs       map[string]any `json:"$defs"`
	}
	if err := json.Unmarshal(overlayBytes, &overlay); err != nil {
		return nil, err
	}
	proposed := overlay.Defs["ProposedResetEvent"].(map[string]any)
	delete(proposed, "allOf")
	proposed["properties"].(map[string]any)["version"] = object{"type": "integer", "enum": []int{1}}
	proposed["properties"].(map[string]any)["status"].(map[string]any)["type"] = "string"
	// G3-96: the proposal leaves its later string enums untyped (kind, confirmedAtBasis). The cockpit page's bounded
	// validator refuses a node without a type, so every display carrying a reset event was rejected as data.schema.
	for _, property := range proposed["properties"].(map[string]any) {
		if node, ok := property.(map[string]any); ok && node["enum"] != nil && node["type"] == nil {
			node["type"] = "string"
		}
	}
	schedule := overlay.Defs["ProposedResetSchedule"].(map[string]any)
	schedule["properties"].(map[string]any)["precision"].(map[string]any)["type"] = "string"
	source := overlay.Defs["ProposedResetSource"].(map[string]any)
	source["properties"].(map[string]any)["kind"] = object{"type": "string", "enum": []string{"publication", "aihot-fallback"}}
	source["properties"].(map[string]any)["links"].(map[string]any)["description"] = "Present only when the client declares resetEventLinksV1; admitted links come from verified publication URL fields."
	// The proposal predates the negotiated local evidence. Take its shape
	// from the Go DTO alongside the public event overlay.
	arrivals := b.defs["ResetEvent"].(object)["properties"].(object)["arrivals"]
	proposed["properties"].(object)["arrivals"] = arrivals
	b.defs["ResetArrival"].(object)["properties"].(object)["state"] = object{"type": "string", "enum": []string{"arrived", "not_arrived", "cannot_tell"}}
	b.defs["ResetEvent"] = proposed
	link := overlay.Defs["ProposedResetLink"].(map[string]any)
	link["properties"].(map[string]any)["type"].(map[string]any)["type"] = "string"
	b.defs["ProposedResetLink"] = link
	b.defs["ProposedResetSchedule"] = overlay.Defs["ProposedResetSchedule"]
	b.defs["ProposedResetSource"] = overlay.Defs["ProposedResetSource"]
	b.defs["RowsProjection"].(object)["properties"].(object)["resetEvents"] = object{"type": "array", "maxItems": 64, "uniqueItems": true, "items": object{"$ref": "#/$defs/ResetEvent"}}
	// Model scope is present only for a non-empty set of reviewed public IDs.
	b.defs["Window"].(object)["properties"].(object)["modelScope"] = object{"$ref": "#/$defs/ModelScope"}
	scope := b.defs["ModelScope"].(object)
	scope["properties"].(object)["models"] = object{"type": "array", "minItems": 1, "maxItems": 32, "uniqueItems": true, "items": object{"type": "string", "enum": []string{"gemini-2.5-flash", "gemini-2.5-pro", "fable", "opus", "sonnet", "unknown"}}}
	b.defs["CockpitQueryParams"].(object)["properties"].(object)["redBelow"] = object{"type": "integer", "enum": []int{10, 15, 20, 25, 30, 40}}
	// The optional session reference is null or a validated opaque reference.
	b.defs["CockpitSession"].(object)["properties"].(object)["subscriptionRef"] = object{"anyOf": []any{object{"type": "string", "pattern": "^[a-f0-9]{16}$", "maxLength": 16}, object{"type": "null"}}}
	// The member variant is mutually exclusive with scope selection. Optional
	// identity and outcome fields reject explicit null at the protocol boundary.
	refreshParams := b.defs["RefreshRequestParams"].(object)
	refreshParams["not"] = object{"required": []string{"member", "scopes"}}
	refreshParams["properties"].(object)["member"] = object{"$ref": "#/$defs/RefreshMember"}
	memberResult := b.defs["MemberRefreshResult"].(object)
	memberResult["properties"].(object)["notBefore"] = object{"type": "string", "format": "date-time"}
	memberResult["properties"].(object)["reason"] = b.schema(reflect.TypeFor[wire.MemberRefreshReason](), true)
	memberResult["allOf"] = []any{
		object{"if": object{"properties": object{"outcome": object{"const": "started"}}}, "then": object{"not": object{"anyOf": []any{object{"required": []string{"reason"}}, object{"required": []string{"notBefore"}}}}}},
		object{"if": object{"properties": object{"outcome": object{"const": "deferred"}}}, "then": object{"required": []string{"reason"}}},
	}
	// Conditional token placement and the grant choice are semantic constraints
	// beyond field shape. A denied/canceled result cannot carry a token.
	cred := b.defs["CredentialResult"].(object)
	cred["if"] = object{"properties": object{"outcome": object{"const": "ok"}}}
	cred["then"] = object{"required": []string{"accessToken"}, "properties": object{"accessToken": object{"type": "string", "minLength": 1}}}
	cred["else"] = object{"not": object{"anyOf": []any{object{"required": []string{"accessToken"}}, object{"required": []string{"expiresAt"}}}}}
	grant := b.defs["ConsentGrantParams"].(object)
	grant["properties"].(object)["keychain"] = object{"type": "object", "additionalProperties": object{"type": "string", "enum": []string{"allow", "deny"}}}
	b.defs["RequestID"] = object{"anyOf": []any{object{"type": "string"}, object{"type": "integer"}}}
	b.defs["CancelParams"].(object)["properties"].(object)["id"] = object{"$ref": "#/$defs/RequestID"}
	for _, name := range []string{"CockpitQueryParams", "CockpitEffortComparisons"} {
		b.defs[name].(object)["properties"].(object)["hiddenSubscriptions"].(object)["items"] = object{"type": "string", "pattern": "^[a-f0-9]{16}$", "maxLength": 16}
	}
	b.defs["UnreadAcknowledgeParams"].(object)["properties"].(object)["ids"].(object)["items"] = object{"type": "string", "pattern": "^[a-f0-9]{32}$", "maxLength": 32}
	b.defs["DesktopNoticeSettings"].(object)["properties"].(object)["hiddenSubscriptions"].(object)["items"] = object{"type": "string", "pattern": "^[a-f0-9]{16}$", "maxLength": 16}
	errorProps := b.defs["Error"].(object)["properties"].(object)
	errorProps["jsonrpc"] = object{"const": wire.JSONRPC}
	errorProps["id"] = object{"anyOf": []any{object{"$ref": "#/$defs/RequestID"}, object{"type": "null"}}}

	incoming := []any{}
	requestMethods := map[string]string{"initialize": "InitializeParams", "shutdown": "", "rows/subscribe": "", "consent/get": "", "consent/grant": "ConsentGrantParams", "credentials/result": "CredentialResult", "diagnostics/get": "", "$/cancel": "CancelParams", "history/query": "HistoryQueryParams", "cockpit/query": "CockpitQueryParams", "publication/get": "", "refresh/request": "RefreshRequestParams", "plugin/install": "PluginInstallParams", "readerkey/set": "ReaderKeyParams", "readerkey/test": "ReaderKeyParams", "readerkey/remove": "ReaderKeyParams", "readerkey/status": "ReaderKeyParams", "readerkey/handoff": "ReaderKeyParams", "readerkey/moved": "ReaderKeyParams", "readerkey/kept": "ReaderKeyParams", "history/import_start": "HistoryImportStartParams", "history/import_status": "", "history/import_cancel": "", "history/import_remove": ""}
	requestMethods["desktopNotices/configure"] = "DesktopNoticeSettings"
	requestMethods["unread/acknowledge"] = "UnreadAcknowledgeParams"
	requestMethods["surfaces/query"] = "SurfacesQueryParams"
	requestMethods["system/signal"] = "SystemSignal"
	requestMethods["reads/exclude"] = "ReadExclusions"
	for _, method := range sortedKeys(requestMethods) {
		param := requestMethods[method]
		props := object{"jsonrpc": object{"const": wire.JSONRPC}, "method": object{"const": method}, "id": object{"$ref": "#/$defs/RequestID"}}
		required := []string{"jsonrpc", "method"}
		if method != "$/cancel" {
			required = append(required, "id")
		}
		if param != "" {
			props["params"] = object{"$ref": "#/$defs/" + param}
			if method != "cockpit/query" {
				required = append(required, "params")
			}
		} else {
			props["params"] = object{"type": "object", "maxProperties": 0}
		}
		incoming = append(incoming, object{"type": "object", "properties": props, "required": required, "additionalProperties": false})
	}
	b.defs["Request"] = object{"oneOf": incoming}
	envelopes := []any{}
	for _, name := range []string{"InitializeResult", "RowsSnapshot", "ConsentFacts", "ConsentReceipt", "Diagnostics", "Health", "HistoryPage", "CockpitData", "PluginInstallResult", "PublicationResult", "MemberRefreshResult", "ReaderKeyResult", "ReaderKeyHandoff", "HistoryImportStatus", "Surfaces"} {
		env := b.schema(reflect.TypeFor[wire.Envelope[wire.Empty]](), false).(object)
		env["properties"].(object)["data"] = object{"$ref": "#/$defs/" + name}
		b.defs[name+"Envelope"] = env
		envelopes = append(envelopes, object{"$ref": "#/$defs/" + name + "Envelope"})
	}
	refresh := b.schema(reflect.TypeFor[wire.Envelope[[]wire.RefreshScheduled]](), false)
	b.defs["RefreshResultEnvelope"] = refresh
	envelopes = append(envelopes, object{"$ref": "#/$defs/RefreshResultEnvelope"})
	empty := b.schema(reflect.TypeFor[wire.Envelope[wire.Empty]](), false)
	envelopes = append(envelopes, empty)
	b.defs["Response"] = object{"anyOf": []any{object{"$ref": "#/$defs/Error"}, object{"type": "object", "properties": object{"jsonrpc": object{"const": wire.JSONRPC}, "id": object{"$ref": "#/$defs/RequestID"}, "result": object{"anyOf": envelopes}}, "required": []string{"jsonrpc", "id", "result"}, "additionalProperties": false}}}
	notifications := []any{}
	notificationMethods := map[string]string{"rows/changed": "RowsSnapshot", "consent/changed": "ConsentFacts", "credentials/request": "CredentialRequest", "engine/health": "Health"}
	for _, method := range sortedKeys(notificationMethods) {
		name := notificationMethods[method]
		env := b.schema(reflect.TypeFor[wire.Envelope[wire.Empty]](), false).(object)
		env["properties"].(object)["data"] = object{"$ref": "#/$defs/" + name}
		notifications = append(notifications, object{"type": "object", "properties": object{"jsonrpc": object{"const": wire.JSONRPC}, "method": object{"const": method}, "params": env}, "required": []string{"jsonrpc", "method", "params"}, "additionalProperties": false})
	}
	b.defs["Notification"] = object{"oneOf": notifications}
	doc := object{"$schema": "https://json-schema.org/draft/2020-12/schema", "$id": "https://modelplan.ai/schema/app-cli/app-server.json", "$comment": "SPDX-License-Identifier: MIT. Generated from appserver/wire and rows; run go run ./internal/appserver/wire/cmd/schema.", "$defs": b.defs, "anyOf": []any{object{"$ref": "#/$defs/Request"}, object{"$ref": "#/$defs/Response"}, object{"$ref": "#/$defs/Notification"}}, "x-limits": object{"frameBytes": wire.MaxFrameBytes, "requests": wire.MaxRequests, "queries": wire.MaxQueries, "credentialsPerProvider": wire.MaxCredentialsPerProvider, "dataMessages": wire.MaxDataMessages, "controlMessages": wire.MaxControlMessages, "controlBytes": wire.MaxControlBytes, "writeTimeoutSeconds": wire.WriteTimeout.Seconds()}}
	data, err := json.MarshalIndent(doc, "", "  ")
	return append(data, '\n'), err
}

func (b *builder) schema(t reflect.Type, ref bool) any {
	if t == reflect.TypeFor[json.RawMessage]() {
		return object{}
	}
	if t == reflect.TypeFor[time.Time]() {
		return object{"type": "string", "format": "date-time"}
	}
	if t.Kind() == reflect.Pointer {
		return object{"anyOf": []any{b.schema(t.Elem(), true), object{"type": "null"}}}
	}
	if values := b.enums[t.String()]; len(values) > 0 {
		return object{"type": "string", "enum": values}
	}
	switch t.Kind() {
	case reflect.String:
		return object{"type": "string"}
	case reflect.Bool:
		return object{"type": "boolean"}
	case reflect.Int, reflect.Int64:
		return object{"type": "integer"}
	case reflect.Uint64:
		return object{"type": "integer", "minimum": 0}
	case reflect.Float64:
		return object{"type": "number"}
	case reflect.Slice:
		return object{"type": "array", "items": b.schema(t.Elem(), true)}
	case reflect.Map:
		return object{"type": "object", "additionalProperties": b.schema(t.Elem(), true)}
	case reflect.Struct:
		name := t.Name()
		if ref && name != "" {
			if _, ok := b.defs[name]; !ok {
				b.defs[name] = object{}
				b.defs[name] = b.schema(t, false)
			}
			return object{"$ref": "#/$defs/" + name}
		}
		props := object{}
		required := []string{}
		for i := 0; i < t.NumField(); i++ {
			field := t.Field(i)
			tag := strings.Split(field.Tag.Get("json"), ",")
			name := tag[0]
			if name == "-" || !field.IsExported() {
				continue
			}
			if name == "" {
				name = field.Name
			}
			props[name] = b.schema(field.Type, true)
			// null:"forbidden" means explicit null is invalid: the optional pointer is absent or a value, so the web
			// reader and the Swift decoder refuse the same documents.
			if field.Type.Kind() == reflect.Pointer && field.Tag.Get("null") == string(wire.NullForbidden) {
				props[name] = b.schema(field.Type.Elem(), true)
			}
			for _, constraint := range strings.Split(field.Tag.Get("schema"), ",") {
				key, value, ok := strings.Cut(constraint, "=")
				if !ok {
					continue
				}
				property := props[name].(object)
				switch key {
				case "minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems":
					number, err := strconv.Atoi(value)
					if err != nil {
						panic("invalid numeric wire constraint")
					}
					property[key] = number
				case "pattern":
					property[key] = value
				case "uniqueItems":
					flag, err := strconv.ParseBool(value)
					if err != nil {
						panic("invalid boolean wire constraint")
					}
					property[key] = flag
				default:
					panic("unknown wire constraint")
				}
			}

			optional := false
			for _, option := range tag[1:] {
				optional = optional || option == "omitempty"
			}
			if !optional {
				required = append(required, name)
			}
		}
		return object{"type": "object", "properties": props, "required": required, "additionalProperties": false}
	default:
		panic(fmt.Sprintf("unsupported wire type %v", t))
	}
}

func sortedKeys(m map[string]string) []string {
	keys := make([]string, 0, len(m))
	for key := range m {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return keys
}
